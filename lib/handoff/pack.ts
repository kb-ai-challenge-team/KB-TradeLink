/**
 * RM 인계팩 — 상담 창구에서 고객과 담당자가 같은 화면을 보게 만드는 1장.
 *
 * design/01 §2: 거래요약 · 위험 상위요인 · 선택 헤지안 · 후보/배제 · 문서이슈 · 필요서류/기한
 *
 * 렌더링(PDF)과 완전히 분리된 순수 데이터 조립이다.
 * 여기서 만들어진 값은 화면·챗과 같은 함수에서 나온다 — 인계 문서만 다른 숫자를
 * 말하면 상담 자리에서 신뢰가 무너진다.
 */
import { DISCLAIMER } from "@/lib/models/deal-twin";
import type { DealTwin, Discrepancy } from "@/lib/models/deal-twin";
import { buildDealFacts, evaluateCandidates } from "@/lib/rules/eligibility";
import { buildExposure } from "@/lib/quant/exposure";
import { isoToKorean } from "@/lib/reference/country-names";
import { toKst } from "@/lib/evidence/registry";
import { analyzeHedge, type ScenarioView } from "@/lib/hedge/analysis";
import { assembleTimeline } from "@/lib/timeline/assemble";
import type { TimelineEntry } from "@/lib/timeline/build";

export interface HandoffField {
  label: string;
  value: string;
}

export interface HandoffIssue {
  severity: string;
  title: string;
  detail: string;
  fix: string;
  refs: string[];
}

export interface HandoffCandidate {
  name: string;
  provider: string;
  note: string;
  requiredDocuments: string[];
}

export interface HandoffExcluded {
  name: string;
  reason: string;
  gateId: string;
}

export interface HandoffPack {
  dealId: string;
  title: string;
  companyName: string;
  generatedAtKst: string;

  deal: HandoffField[];
  risk: { top: HandoffField[]; note: string };
  hedge: { rows: HandoffField[]; assumptions: string[] } | null;
  hedgeUnavailableReason?: string;
  candidates: HandoffCandidate[];
  excluded: HandoffExcluded[];
  issues: HandoffIssue[];
  timeline: TimelineEntry[];
  timelineAssumptions: string[];
  /** 상담 전 준비할 서류 — 후보들의 요구서류 합집합 */
  preparation: string[];
  disclaimer: string;
}

export interface HandoffOptions {
  twin: DealTwin;
  updatedAt?: string;
  /** 고객이 화면에서 고른 헤지안 */
  scenarioId?: ScenarioView["id"];
  now?: Date;
}

const KRW = (n: number) => `${Math.round(n).toLocaleString("ko-KR")}원`;
const USD = (n: number, ccy = "USD") =>
  `${ccy} ${Math.round(n).toLocaleString("en-US")}`;

function toIssues(
  discrepancies: Discrepancy[] | undefined,
): { issues: HandoffIssue[]; fromLiveCheck: boolean } {
  if (!discrepancies || discrepancies.length === 0) {
    // 점검 결과가 없으면 없다고 쓴다. 데모 문서의 이슈를 대신 넣으면
    // 상담 자리에서 존재하지 않는 불일치를 설명하게 된다.
    return { issues: [], fromLiveCheck: false };
  }

  return {
    fromLiveCheck: true,
    issues: discrepancies
      .slice()
      .sort((a, b) => severityRank(a.severity) - severityRank(b.severity))
      .map((d) => ({
        severity: d.severity.toUpperCase(),
        title: d.title,
        detail: d.detail,
        fix: d.suggestedFix,
        refs: d.regulationRefs,
      })),
  };
}

function severityRank(s: Discrepancy["severity"]): number {
  return { critical: 0, high: 1, medium: 2, low: 3 }[s];
}

export async function buildHandoffPack(options: HandoffOptions): Promise<HandoffPack> {
  const now = options.now ?? new Date();
  const twin = options.twin;
  const currency = twin.commercial.contractAmount.currency;
  const exposure =
    (twin.cashflows ?? []).length > 0 ? buildExposure(twin.cashflows, currency, { now }) : null;

  const [hedge, candidateResult] = await Promise.all([
    analyzeHedge({ twin, updatedAt: options.updatedAt, now }).catch(() => null),
    evaluateCandidates(buildDealFacts(twin), "balanced", twin.risk).catch(() => null),
  ]);

  const timeline = assembleTimeline({
    twin,
    netExposure: exposure ? { amount: exposure.netExposure, currency: exposure.currency } : null,
    now,
  });

  const { issues, fromLiveCheck } = toIssues(twin.discrepancies);

  // ── 거래 요약 ────────────────────────────────────────────────────────────
  const counterIso =
    twin.identity.direction === "export"
      ? twin.identity.destinationCountry
      : twin.identity.originCountry;

  // 미입력 항목은 "미입력"으로 쓴다. 빈칸으로 두면 상담자가 놓친다.
  const deal: HandoffField[] = [
    { label: "거래", value: `${twin.identity.companyName} (${twin.identity.dealId})` },
    {
      label: twin.identity.direction === "export" ? "수출국·통화" : "수입국·통화",
      value: `${counterIso ? `${isoToKorean(counterIso)}(${counterIso})` : "미입력"} · ${currency}`,
    },
    { label: "계약금액", value: USD(twin.commercial.contractAmount.amount, currency) },
    { label: "거래처", value: twin.identity.counterpartyName ?? "미입력" },
    { label: "결제조건", value: twin.commercial.paymentMethod ?? "미입력" },
    { label: "최종 선적일", value: twin.commercial.latestShipmentDate ?? "미입력" },
    { label: "결제 예정일", value: twin.commercial.expectedPaymentDate ?? "미입력" },
  ];

  if (hedge?.exposure) {
    deal.push(
      {
        label: "자연헤지 상계",
        value: USD(hedge.exposure.naturalHedge, hedge.exposure.currency),
      },
      {
        label: "순노출",
        value:
          `${USD(hedge.exposure.netExposure, hedge.exposure.currency)}` +
          (hedge.exposure.maturityMismatchDays > 0
            ? ` (만기차 ${hedge.exposure.maturityMismatchDays}일)`
            : ""),
      },
    );
  }

  // ── 위험 상위요인 ────────────────────────────────────────────────────────
  const AXIS_LABEL: Record<string, string> = {
    fx: "환율", country: "국가", counterparty: "거래처", settlement: "결제",
    document: "문서", liquidity: "유동성", compliance: "준법",
  };

  // 판정된 축만 상위요인이 된다. 보류 축은 별도로 알린다 —
  // 보류를 0점으로 정렬하면 "위험 없음"처럼 보인다.
  const assessed = (twin.risk?.axes ?? []).filter((a) => !a.abstained && a.score !== null);
  const top: HandoffField[] = assessed
    .slice()
    .sort((a, b) => (b.score as number) - (a.score as number))
    .slice(0, 3)
    .map((a) => ({
      label: `${AXIS_LABEL[a.axis] ?? a.axis} ${a.score} (${a.level})`,
      value: a.topFactors[0]?.name ?? "-",
    }));

  const abstained = (twin.risk?.axes ?? []).filter((a) => a.abstained);
  for (const a of abstained.slice(0, 2)) {
    top.push({
      label: `${AXIS_LABEL[a.axis] ?? a.axis} 판정 보류`,
      value: a.abstainReason ?? "근거 데이터 없음",
    });
  }

  // ── 선택 헤지안 ──────────────────────────────────────────────────────────
  const chosenId = options.scenarioId ?? "base";
  const chosen = hedge?.scenarios.find((s) => s.id === chosenId);

  const hedgeSection =
    hedge?.available && chosen
      ? {
          rows: [
            { label: "선택안", value: `${chosen.label} · 헤지비율 ${(chosen.hedgeRatio * 100).toFixed(0)}%` },
            { label: "선택 기준", value: chosen.basis },
            { label: "헤지 금액", value: USD(chosen.hedgedNotional, hedge.exposure.currency) },
            {
              label: "원화 수취 범위(90%)",
              value: `${KRW(chosen.krwP05)} ~ ${KRW(chosen.krwP95)} (중앙값 ${KRW(chosen.krwP50)})`,
            },
            {
              label: "미헤지 대비 CVaR",
              value:
                chosen.cvarImprovement >= 0
                  ? `${KRW(chosen.cvarImprovement)} 개선 (${chosen.cvarImprovementPct.toFixed(1)}%)`
                  : `${KRW(Math.abs(chosen.cvarImprovement))} 악화`,
            },
            { label: "예상 비용", value: KRW(chosen.costKrw) },
            { label: "적합한 상황", value: chosen.suitedFor },
          ],
          assumptions: hedge.assumptions,
        }
      : null;

  // ── 후보 / 배제 ──────────────────────────────────────────────────────────
  const eligible = (candidateResult?.eligible ?? []).slice(0, 4);
  const candidates: HandoffCandidate[] = eligible.map((c) => ({
    name: c.productName,
    provider: c.provider,
    note: c.unmetConditions.length
      ? `${c.expectedEffect} · 확인 필요: ${c.unmetConditions.join(", ")}`
      : c.expectedEffect,
    requiredDocuments: c.requiredDocuments,
  }));

  const excluded: HandoffExcluded[] = (candidateResult?.excluded ?? [])
    .slice(0, 4)
    .map((c) => ({
      name: `${c.productName} (${c.provider})`,
      reason: c.exclusionReason ?? "배제 사유가 기록되지 않았습니다.",
      gateId: c.gates.find((g) => !g.passed)?.gateId ?? "-",
    }));

  const preparation = [...new Set(eligible.flatMap((c) => c.requiredDocuments))];

  return {
    dealId: twin.identity.dealId,
    title: "KB TradeLink · 상담 인계 패키지",
    companyName: twin.identity.companyName,
    generatedAtKst: toKst(now.toISOString()),

    deal,
    risk: {
      top,
      note:
        `7축 중 ${twin.risk?.assessedAxes ?? 0}축 판정 · ${twin.risk?.abstainedAxes ?? 7}축 보류. ` +
        "위험 점수는 축별 규칙 평가 결과이며 승인 가능성을 뜻하지 않습니다." +
        (fromLiveCheck ? "" : " 서류 교차검증은 아직 실행되지 않았습니다."),
    },
    hedge: hedgeSection,
    hedgeUnavailableReason: hedge?.available === false ? hedge.reason : undefined,
    candidates,
    excluded,
    issues,
    timeline: timeline.items,
    timelineAssumptions: timeline.assumptions,
    preparation,
    disclaimer: DISCLAIMER,
  };
}
