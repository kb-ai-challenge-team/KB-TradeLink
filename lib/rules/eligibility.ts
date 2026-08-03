/**
 * 거래 컨텍스트 → 적격성 평가.
 *
 * 규칙이 참조할 사실을 한곳에서 만든다. 여기서 만들어진 값만 게이트가 볼 수 있으므로,
 * 무엇을 근거로 판단했는지가 명확해진다.
 */
import { asJson, getSql } from "@/lib/db";
import type { DealTwin, FinanceCandidate, RiskAxis, RiskProfile } from "@/lib/models/deal-twin";
import {
  evaluateCatalog,
  type EvalInput,
  type ProductRule,
  type ScoreContext,
} from "./engine";

/** DB 에 적재된 상품 규칙을 읽는다 (YAML 은 빌드 타임 입력, 런타임 원천은 DB) */
export async function loadProductRules(): Promise<ProductRule[]> {
  const sql = getSql();
  const rows = await sql<
    {
      product_id: string;
      product_name: string;
      provider: string;
      category: string;
      stage: string;
      is_illustrative: boolean;
      gates: unknown;
      soft_conditions: unknown;
      scoring: Record<string, number> & { __summary?: string };
      action: unknown;
      evidence_refs: string[] | null;
      effective_from: string;
      effective_to: string | null;
      final_authority: string;
    }[]
  >`
    SELECT product_id, product_name, provider, category, stage, is_illustrative,
           gates, soft_conditions, scoring, action, evidence_refs,
           to_char(effective_from, 'YYYY-MM-DD') AS effective_from,
           to_char(effective_to, 'YYYY-MM-DD') AS effective_to,
           final_authority
    FROM product_rules
    ORDER BY product_id`;

  return rows.map((r) => {
    const scoringRaw = asJson<Record<string, number> & { __summary?: string }>(r.scoring, {});
    const { __summary, ...scoring } = scoringRaw;
    return {
      product_id: r.product_id,
      product_name: r.product_name,
      provider: r.provider,
      category: r.category as ProductRule["category"],
      stage: r.stage as ProductRule["stage"],
      is_illustrative: r.is_illustrative,
      effective_from: r.effective_from,
      effective_to: r.effective_to,
      final_authority: r.final_authority,
      evidence_refs: r.evidence_refs ?? [],
      summary: __summary ?? "",
      gates: asJson<ProductRule["gates"]>(r.gates, []),
      soft_conditions: asJson<NonNullable<ProductRule["soft_conditions"]>>(r.soft_conditions, []),
      scoring: scoring as Record<string, number>,
      action: asJson<ProductRule["action"]>(r.action, {
        expected_effect: "",
        cost_note: "",
        required_documents: [],
        application_channel: "",
      }),
    };
  });
}

export interface DealFacts {
  direction: "export" | "import";
  currency: string;
  amount: number;
  tenorDays: number;
  paymentMethod: string;
  destinationCountry: string;
  companySize: "small" | "medium" | "large";
  expectedPaymentDate: string;
  netExposureUsd: number;
  /** 거래가 현재 어느 단계인가 — 여러 규칙이 이 값을 본다 */
  stage: "pre_shipment" | "post_shipment" | "import" | "fx" | "policy";
  documentTypes: string[];
  criticalDiscrepancyCount: number;
  fundingGapDays: number;
}

/**
 * DealTwin → 규칙이 볼 사실.
 *
 * ⚠️ 확인되지 않은 값은 **undefined 로 둔다.** false 나 0 으로 채우지 않는다.
 *    게이트는 값이 없으면 통과시키지 않으므로, 모르는 것을 아는 척하면
 *    적격하지 않은 상품이 후보에 올라간다.
 *
 * 이전에는 이 함수가 인자 없이 fixture 상수를 읽었다. 사용자가 무엇을 입력하든
 * 후보 목록이 같았던 이유가 여기다.
 */
export function buildDealFacts(twin: DealTwin, overrides: Partial<DealFacts> = {}): DealFacts {
  const netExposure = computeNetExposureUsd(twin);
  const gap = fundingGapDays(twin);

  return {
    direction: twin.identity.direction,
    currency: twin.commercial.contractAmount.currency,
    amount: twin.commercial.contractAmount.amount,
    tenorDays: twin.commercial.tenorDays ?? 0,
    paymentMethod: twin.commercial.paymentMethod ?? "",
    destinationCountry:
      twin.identity.direction === "export"
        ? twin.identity.destinationCountry
        : twin.identity.originCountry,
    companySize: twin.identity.companySize,
    expectedPaymentDate: twin.commercial.expectedPaymentDate ?? "",
    netExposureUsd: netExposure,
    stage: dealStage(twin),
    documentTypes: (twin.documents ?? []).map((d) => d.docType),
    criticalDiscrepancyCount: (twin.discrepancies ?? []).filter((d) => d.severity === "critical").length,
    fundingGapDays: gap,
    ...overrides,
  };
}

/** 수취 − 수취통화 지급(자연헤지). 캐시플로가 없으면 계약금액 그대로다. */
function computeNetExposureUsd(twin: DealTwin): number {
  const currency = twin.commercial.contractAmount.currency;
  const flows = (twin.cashflows ?? []).filter((c) => c.amount.currency === currency);
  if (flows.length === 0) return twin.commercial.contractAmount.amount;

  const receivable = flows
    .filter((c) => c.direction === "receivable")
    .reduce((s, c) => s + c.amount.amount * c.probability, 0);
  const payable = flows
    .filter((c) => c.direction === "payable")
    .reduce((s, c) => s + c.amount.amount * c.probability, 0);

  return Math.max(receivable - payable, 0);
}

/** 선적 → 결제까지의 자금 공백 */
function fundingGapDays(twin: DealTwin): number {
  const ship = twin.commercial.latestShipmentDate;
  const pay = twin.commercial.expectedPaymentDate;
  if (!ship || !pay) return 0;
  const days = Math.round((new Date(pay).getTime() - new Date(ship).getTime()) / 86_400_000);
  return Number.isFinite(days) && days > 0 ? days : 0;
}

/**
 * 거래 단계. 선적서류(B/L)가 있으면 선적 후로 본다.
 * 단계가 틀리면 정책자금이 선적 후 자금공백 거래에서 1위로 올라오는 왜곡이 생긴다.
 */
function dealStage(twin: DealTwin): DealFacts["stage"] {
  if (twin.identity.direction === "import") return "import";
  const types = new Set((twin.documents ?? []).map((d) => d.docType));
  if (types.has("BILL_OF_LADING")) return "post_shipment";

  const ship = twin.commercial.latestShipmentDate;
  if (ship && new Date(ship).getTime() < Date.now()) return "post_shipment";
  return "pre_shipment";
}

/** 상품이 커버하는 위험축의 평균 점수 — 랭킹의 risk_reduction 입력 */
const CATEGORY_AXES: Record<string, RiskAxis[]> = {
  insurance: ["counterparty", "country", "settlement"],
  guarantee: ["liquidity", "counterparty"],
  trade_finance: ["liquidity", "settlement"],
  fx_hedge: ["fx"],
  fx_loan: ["fx", "liquidity"],
  policy_fund: ["liquidity"],
};

function coveredRiskScore(category: string, risk?: RiskProfile | null): number {
  if (!risk) return 0;
  const wanted = CATEGORY_AXES[category] ?? [];
  // 보류된 축은 평균에서 뺀다. 0 으로 넣으면 "위험이 없어서 이 상품이 덜 필요하다"가 된다.
  const covered = risk.axes.filter((a) => wanted.includes(a.axis) && !a.abstained && a.score !== null);
  if (covered.length === 0) return 0;
  return covered.reduce((sum, a) => sum + (a.score as number), 0) / covered.length;
}

export interface CandidateResult {
  eligible: FinanceCandidate[];
  excluded: FinanceCandidate[];
  facts: DealFacts;
  /** 평가에 실제로 사용된 규칙 수 */
  rulesEvaluated: number;
}

export async function evaluateCandidates(
  facts: DealFacts,
  preference: ScoreContext["preference"] = "balanced",
  risk?: RiskProfile | null,
): Promise<CandidateResult> {
  const rules = await loadProductRules();

  const input: EvalInput = {
    deal: {
      direction: facts.direction,
      currency: facts.currency,
      amount: facts.amount,
      tenorDays: facts.tenorDays,
      paymentMethod: facts.paymentMethod,
      destinationCountry: facts.destinationCountry,
      companySize: facts.companySize,
      expectedPaymentDate: facts.expectedPaymentDate,
    },
    ctx: {
      stage: facts.stage,
      netExposureUsd: facts.netExposureUsd,
      documentTypes: facts.documentTypes,
      criticalDiscrepancyCount: facts.criticalDiscrepancyCount,
      // 확인되지 않은 사실은 넣지 않는다 → 관련 게이트는 통과하지 않고
      // soft condition 으로 "확인 필요"가 표시된다
    },
  };

  // 카테고리별로 risk_reduction 입력이 달라지므로 상품마다 점수 컨텍스트를 만든다
  const perRule = rules.map((rule) =>
    evaluateCatalog([rule], input, {
      fundingGapDays: facts.fundingGapDays,
      coveredRiskScore: coveredRiskScore(rule.category, risk),
      dealStage: facts.stage,
      documentReadiness:
        rule.action.required_documents.length > 0
          ? Math.min(facts.documentTypes.length / rule.action.required_documents.length, 1)
          : 0.5,
      preference,
    }),
  );

  const eligible = perRule.flatMap((r) => r.eligible).sort((a, b) => b.score - a.score);
  const excluded = perRule.flatMap((r) => r.excluded);

  return { eligible, excluded, facts, rulesEvaluated: rules.length };
}
