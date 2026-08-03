/**
 * ProductRecommendation → FinanceCandidate 어댑터.
 *
 * `twin.candidates` 는 규칙 엔진 시절의 형태(FinanceCandidate, 2진 eligible/excluded)로
 * 남아 있고, 챗(lib/llm/tools.ts)과 인계 PDF(lib/handoff/pack.ts)가 지금도 이 필드를
 * 읽는다. 재계산이 에이전트 판정(3진 eligible/excluded/abstained)으로 바뀌어도 그
 * 소비자들을 건드리지 않기로 했으므로, 여기서 3진을 2진 모양에 욱여넣는다.
 *
 * `abstained` 는 배제(excluded) 뒤에 붙이되, exclusionReason 을 "판정 보류: ..." 로
 * 시작해 진짜 배제(규칙 미충족)와 구분할 수 있게 한다.
 */
import type { FinanceCandidate, GateResult } from "@/lib/models/deal-twin";
import type { ProductRecommendation, RecommendationResult } from "./types";

function toGateResults(rec: ProductRecommendation): GateResult[] {
  return rec.constraints.map((c, i) => ({
    gateId: c.citeKey || `${rec.productId}-constraint-${i}`,
    description: c.requirement,
    passed: c.met,
    actual: c.dealValue,
    required: c.requirement,
    evidenceIds: [],
  }));
}

/**
 * 화면의 적합도 막대는 상대 점수만 있으면 된다. 리드가 기여도를 매겼으면
 * 그 합을, 못 매겼으면 순위의 역순을 쓴다 — 절대값에 의미를 두지 않는다.
 */
function scoreOf(rec: ProductRecommendation, index: number, total: number): number {
  if (rec.contributions.length > 0) {
    return Math.round(rec.contributions.reduce((s, c) => s + c.weight, 0) * 1000) / 100;
  }
  if (rec.rank !== null) return Math.max(total - rec.rank + 1, 1);
  return Math.max(total - index, 1);
}

function effectNote(rec: ProductRecommendation): string {
  if (rec.sim && !rec.sim.unavailable && rec.sim.netBenefit !== null) {
    const unit = rec.sim.unit ?? "";
    return `순효익 약 ${Math.round(rec.sim.netBenefit).toLocaleString("en-US")}${unit}`;
  }
  return rec.recommendation || "-";
}

function costNote(rec: ProductRecommendation): string {
  if (rec.sim && !rec.sim.unavailable && rec.sim.costEstimate !== null) {
    const unit = rec.sim.unit ?? "";
    return `비용 약 ${Math.round(rec.sim.costEstimate).toLocaleString("en-US")}${unit}`;
  }
  if (rec.sim?.unavailableReason) return rec.sim.unavailableReason;
  return "-";
}

export function toFinanceCandidate(
  rec: ProductRecommendation,
  index: number,
  total: number,
): FinanceCandidate {
  const unmet = rec.constraints.filter((c) => !c.met).map((c) => c.requirement);
  const isAbstained = rec.verdict === "abstain";

  return {
    candidateId: rec.productId,
    productId: rec.productId,
    productName: rec.productName,
    category: rec.category as FinanceCandidate["category"],
    provider: rec.provider,
    stage: rec.stage as FinanceCandidate["stage"],
    eligible: rec.verdict === "eligible",
    gates: toGateResults(rec),
    unmetConditions: unmet,
    exclusionReason: isAbstained
      ? `판정 보류: ${rec.abstainReason ?? "판정 근거가 부족합니다."}`
      : rec.exclusionReason,
    score: scoreOf(rec, index, total),
    scoreBreakdown: Object.fromEntries(rec.contributions.map((c) => [c.axis, c.weight])),
    rationale: rec.recommendation || rec.notes.join(" ") || "판정 근거는 상품 원문입니다.",
    expectedEffect: effectNote(rec),
    costNote: costNote(rec),
    // action_meta(필요서류·신청채널)는 ProductRecommendation 이 들고 다니지 않는다 —
    // 스크리닝은 원문 적격성만 판정하고, 신청 절차는 아직 이 경로로 흘러오지 않는다.
    requiredDocuments: [],
    applicationChannel: "-",
    finalAuthority: rec.finalAuthority,
    evidenceIds: [],
  };
}

export interface AdaptedCandidates {
  eligible: FinanceCandidate[];
  excluded: FinanceCandidate[];
}

/** abstained 를 excluded 뒤에 붙여 2진 형태(twin.candidates)에 맞춘다 (위 파일 설명 참고). */
export function toFinanceCandidates(result: RecommendationResult): AdaptedCandidates {
  const eligible = result.eligible.map((r, i) => toFinanceCandidate(r, i, result.eligible.length));
  const excluded = result.excluded.map((r, i) => toFinanceCandidate(r, i, result.excluded.length));
  const abstained = result.abstained.map((r, i) =>
    toFinanceCandidate(r, i, result.abstained.length),
  );
  return { eligible, excluded: [...excluded, ...abstained] };
}
