/**
 * 상품 적격성 규칙 엔진.
 * design/05-rules-and-knowledge.md
 *
 * 핵심 주장: **생성형 AI 가 상품을 고르지 않는다.**
 * 규칙이 적격성을 결정하고, 모델은 우선순위 설명 문장만 보조한다.
 *
 * 게이트를 표현식 문자열이 아니라 {field, op, value} 구조로 둔 이유:
 *  · 파서·eval 이 필요 없다 (은행 환경에서 임의 코드 실행은 그 자체로 리스크다)
 *  · 실패한 게이트가 그대로 배제 사유가 되어 사용자에게 설명된다
 *  · 규칙 변경이 데이터 변경이므로 감사와 버전관리가 쉽다
 */
import type { FinanceCandidate, GateResult } from "@/lib/models/deal-twin";

export type GateOp =
  | "eq"
  | "ne"
  | "in"
  | "not_in"
  | "lt"
  | "lte"
  | "gt"
  | "gte"
  | "exists"
  | "contains";

export interface GateSpec {
  gate_id: string;
  description: string;
  field: string;
  op: GateOp;
  value?: unknown;
  required?: string;
}

export interface SoftConditionSpec extends Omit<GateSpec, "gate_id" | "required"> {
  condition_id: string;
  unmet_message: string;
}

export interface ProductRule {
  product_id: string;
  product_name: string;
  provider: string;
  category: FinanceCandidate["category"];
  stage: FinanceCandidate["stage"];
  is_illustrative: boolean;
  effective_from: string;
  effective_to?: string | null;
  final_authority: string;
  evidence_refs?: string[];
  summary: string;
  gates: GateSpec[];
  soft_conditions?: SoftConditionSpec[];
  scoring: Record<string, number>;
  action: {
    expected_effect: string;
    cost_note: string;
    required_documents: string[];
    application_channel: string;
    deadline_rule?: string;
    expected_steps?: string[];
  };
}

/** 게이트가 참조하는 값의 원천. deal.* 과 ctx.* 로 네임스페이스를 나눈다. */
export interface EvalInput {
  deal: Record<string, unknown>;
  ctx: Record<string, unknown>;
}

/** "deal.tenorDays" → 값. 존재하지 않으면 undefined. */
function resolve(path: string, input: EvalInput): unknown {
  const [ns, ...rest] = path.split(".");
  const root = ns === "deal" ? input.deal : ns === "ctx" ? input.ctx : undefined;
  return rest.reduce<unknown>(
    (acc, key) => (acc && typeof acc === "object" ? (acc as Record<string, unknown>)[key] : undefined),
    root,
  );
}

function describe(value: unknown): string {
  if (value === undefined || value === null) return "미확인";
  if (Array.isArray(value)) return value.join(" · ");
  if (typeof value === "boolean") return value ? "예" : "아니오";
  return String(value);
}

/**
 * 단일 조건 평가.
 *
 * ⚠️ 값이 없으면(undefined) 통과시키지 않는다.
 *    "정보가 없어서 통과"는 금융에서 가장 위험한 기본값이다.
 *    exists 를 제외한 모든 연산자는 값이 없으면 false 를 반환한다.
 */
export function evaluateCondition(
  spec: { field: string; op: GateOp; value?: unknown },
  input: EvalInput,
): { passed: boolean; actual: unknown } {
  const actual = resolve(spec.field, input);

  if (spec.op === "exists") {
    return { passed: actual !== undefined && actual !== null && actual !== "", actual };
  }
  if (actual === undefined || actual === null) return { passed: false, actual };

  switch (spec.op) {
    case "eq":
      return { passed: actual === spec.value, actual };
    case "ne":
      return { passed: actual !== spec.value, actual };
    case "in":
      return { passed: Array.isArray(spec.value) && spec.value.includes(actual), actual };
    case "not_in":
      return { passed: Array.isArray(spec.value) && !spec.value.includes(actual), actual };
    case "lt":
      return { passed: Number(actual) < Number(spec.value), actual };
    case "lte":
      return { passed: Number(actual) <= Number(spec.value), actual };
    case "gt":
      return { passed: Number(actual) > Number(spec.value), actual };
    case "gte":
      return { passed: Number(actual) >= Number(spec.value), actual };
    case "contains":
      return {
        passed: Array.isArray(actual)
          ? actual.includes(spec.value)
          : String(actual).includes(String(spec.value)),
        actual,
      };
    default:
      return { passed: false, actual };
  }
}

/** 상품 자체의 유효기간 — 만료된 상품은 후보에 올리지 않는다 */
export function isEffective(rule: ProductRule, today = new Date()): boolean {
  const day = today.toISOString().slice(0, 10);
  if (rule.effective_from > day) return false;
  if (rule.effective_to && rule.effective_to < day) return false;
  return true;
}

export interface ScoreContext {
  /** 자금 공백 일수 */
  fundingGapDays?: number;
  /** 상품이 커버하는 위험축의 **평균** 점수 (0~100) */
  coveredRiskScore?: number;
  /** 보유 서류 수 / 필요 서류 수 */
  documentReadiness?: number;
  /** 거래의 현재 단계 — 단계 적합도 계산에 쓴다 */
  dealStage?: FinanceCandidate["stage"];
  /** 사용자 선호 — 가중치 재조정 */
  preference?: "cost" | "speed" | "stability" | "balanced";
}

/**
 * 단계 적합도.
 *
 * 가중합만으로는 랭킹이 왜곡된다 — 비용 가중치가 큰 정책자금이
 * 선적 후 자금 공백 거래에서 1위로 올라오는 문제가 있었다.
 * "지금 이 거래 단계에서 얼마나 관련 있는가"를 곱해 보정한다.
 */
export function stageFit(
  productStage: FinanceCandidate["stage"],
  dealStage?: FinanceCandidate["stage"],
): number {
  if (!dealStage) return 1;
  if (productStage === dealStage) return 1;
  // 환위험은 어느 단계에서나 관리 대상이다
  if (productStage === "fx") return 0.9;
  // 정책자금은 거래와 병행되는 별도 트랙이라 직접 비교 대상이 아니다
  if (productStage === "policy") return 0.55;
  return 0.35;
}

const PREFERENCE_BOOST: Record<string, Partial<Record<string, number>>> = {
  cost: { cost_efficiency: 1.6 },
  speed: { processing_speed: 1.8 },
  stability: { risk_reduction: 1.5 },
  balanced: {},
};

/**
 * 랭킹 점수. 가중치는 상품 YAML 에 있고 사용자 선호로 재조정된다.
 * score_breakdown 을 그대로 UI 에 노출한다 — 랭킹도 설명 가능해야 한다.
 */
export function scoreProduct(
  rule: ProductRule,
  input: EvalInput,
  ctx: ScoreContext = {},
): { score: number; breakdown: Record<string, number> } {
  const metrics: Record<string, number> = {
    // 자금 공백이 클수록 조달성 상품의 가치가 커진다
    funding_gap_reduction: clamp((ctx.fundingGapDays ?? 0) / 90),
    // 커버하는 위험축의 평균 점수 (합계/700 로 나누면 축을 적게 커버하는 상품이 부당하게 불리하다)
    risk_reduction: clamp((ctx.coveredRiskScore ?? 0) / 100),
    // 비용·속도는 상품 자체 특성이므로 가중치에 이미 반영돼 있다 (중립값)
    cost_efficiency: 0.6,
    processing_speed: 0.6,
    document_readiness: clamp(ctx.documentReadiness ?? 0.5),
  };

  const boost = PREFERENCE_BOOST[ctx.preference ?? "balanced"] ?? {};

  const breakdown: Record<string, number> = {};
  let total = 0;
  let weightSum = 0;

  for (const [key, weight] of Object.entries(rule.scoring)) {
    const adjusted = weight * (boost[key] ?? 1);
    const contribution = adjusted * (metrics[key] ?? 0.5);
    breakdown[key] = round(contribution);
    total += contribution;
    weightSum += adjusted;
  }

  const base = weightSum ? (total / weightSum) * 100 : 0;
  const fit = stageFit(rule.stage, ctx.dealStage);
  breakdown.stage_fit = round(fit);

  return { score: round(base * fit), breakdown };
}

function clamp(n: number): number {
  return Math.min(Math.max(Number.isFinite(n) ? n : 0, 0), 1);
}

function round(n: number): number {
  return Math.round(n * 1000) / 1000;
}

/** 규칙 하나를 후보로 평가한다 */
export function evaluateProduct(
  rule: ProductRule,
  input: EvalInput,
  scoreCtx: ScoreContext = {},
  today = new Date(),
): FinanceCandidate {
  const gates: GateResult[] = rule.gates.map((spec) => {
    const { passed, actual } = evaluateCondition(spec, input);
    return {
      gateId: spec.gate_id,
      description: spec.description,
      passed,
      actual: describe(actual),
      required: spec.required ?? describe(spec.value),
      evidenceIds: rule.evidence_refs ?? [],
    };
  });

  // 유효기간이 지난 상품은 게이트와 무관하게 배제한다
  const effective = isEffective(rule, today);
  if (!effective) {
    gates.push({
      gateId: "ELIG.COMMON.EFFECTIVE_PERIOD",
      description: "상품 유효기간",
      passed: false,
      actual: `${rule.effective_from} ~ ${rule.effective_to ?? "무기한"}`,
      required: today.toISOString().slice(0, 10),
      evidenceIds: rule.evidence_refs ?? [],
    });
  }

  const eligible = gates.every((g) => g.passed);
  const firstFailed = gates.find((g) => !g.passed);

  const unmetConditions = (rule.soft_conditions ?? [])
    .filter((c) => !evaluateCondition(c, input).passed)
    .map((c) => c.unmet_message);

  const { score, breakdown } = eligible
    ? scoreProduct(rule, input, scoreCtx)
    : { score: 0, breakdown: {} };

  return {
    /**
     * ★ 상품 ID 에서 파생한다.
     *   전역 카운터를 쓰면 `evaluateCatalog` 이 카운터를 0 으로 되돌리므로,
     *   규칙을 하나씩 평가할 때(카테고리별 점수 컨텍스트가 달라 실제로 그렇게 한다)
     *   모든 후보가 `CAND-001` 이 된다. React key 중복으로 화면에서 후보가 누락됐다.
     */
    candidateId: `CAND-${rule.product_id}`,
    productId: rule.product_id,
    productName: rule.product_name,
    category: rule.category,
    provider: rule.provider,
    stage: rule.stage,
    eligible,
    gates,
    unmetConditions,
    // 불변조건 I2: eligible=false 이면 배제 사유가 반드시 있다
    exclusionReason: eligible
      ? null
      : `${firstFailed?.description ?? "조건 미충족"} — 필요: ${firstFailed?.required}, 현재: ${firstFailed?.actual}`,
    score,
    scoreBreakdown: breakdown,
    // 문장은 나중에 LLM 이 다듬을 수 있지만, 기본값은 규칙에서 나온 결정적 텍스트다
    rationale: rule.summary,
    expectedEffect: rule.action.expected_effect,
    costNote: rule.action.cost_note,
    requiredDocuments: rule.action.required_documents,
    applicationChannel: rule.action.application_channel,
    deadline: null,
    finalAuthority: rule.final_authority,
    evidenceIds: rule.evidence_refs ?? [],
  };
}

export interface EvaluationResult {
  eligible: FinanceCandidate[];
  excluded: FinanceCandidate[];
}

/** 전체 카탈로그 평가 후 적격/배제로 나누고 점수순 정렬 */
export function evaluateCatalog(
  rules: ProductRule[],
  input: EvalInput,
  scoreCtx: ScoreContext = {},
  today = new Date(),
): EvaluationResult {
  const all = rules.map((r) => evaluateProduct(r, input, scoreCtx, today));

  return {
    eligible: all.filter((c) => c.eligible).sort((a, b) => b.score - a.score),
    // 배제 후보도 보여준다 — "왜 이건 안 되는가"가 추천만큼 중요하다
    excluded: all.filter((c) => !c.eligible),
  };
}
