/**
 * 에이전트 팀 진입점.
 *
 * 흐름 (design/14 §3):
 *   ① 규칙 엔진 1회 — 하드블록·레퍼런스 점수·사실 팩의 원천
 *   ② 애널리스트 7명 병렬 (allSettled — 한 축이 죽어도 나머지는 산다)
 *   ③ 리드 종합 (실패하면 규칙 엔진의 가중평균)
 *
 * 하드블록은 ①의 것만 쓴다. 에이전트 출력에 무엇이 들어 있든 무시한다.
 */
import { openaiConfigured } from "@/lib/env";
import type { DealTwin, RiskAxisResult, RiskProfile } from "@/lib/models/deal-twin";
import { aggregateOverall, computeRiskProfile, type RiskContext } from "@/lib/risk/engine";
import { runAxisAnalyst, type ModelCaller } from "./analyst";
import { buildFactPacks } from "./facts";
import { runLead } from "./lead";
import type { AxisVerdict, LeadVerdict } from "./types";

function levelOf(score: number): "low" | "medium" | "high" {
  if (score < 35) return "low";
  if (score < 65) return "medium";
  return "high";
}

/**
 * 규칙 노트 + 에이전트 노트.
 *
 * 사실 팩이 규칙 노트를 모델에게 사실로 넘기므로(facts.ts) 모델이 그대로 되돌려주는
 * 일이 잦다. 그냥 이으면 같은 문장이 화면에 두 번 뜬다.
 */
function mergeNotes(ruleNotes: string[], agentNotes: string[]): string[] {
  return [...new Set([...ruleNotes, ...agentNotes].map((n) => n.trim()).filter(Boolean))];
}

/**
 * 규칙 프로필 + 판정 + 리드 → 최종 RiskProfile.
 *
 * 순수 함수다. LLM 을 부르지 않으므로 하드블록 불변조건을 단위 테스트로 고정할 수 있다.
 */
export function assembleProfile(
  reference: RiskProfile,
  verdicts: AxisVerdict[],
  lead: LeadVerdict | null,
): RiskProfile {
  const byAxis = new Map(verdicts.map((v) => [v.axis, v]));

  const axes: RiskAxisResult[] = reference.axes.map((ref) => {
    const v = byAxis.get(ref.axis);

    // 판정이 없거나 실패한 축은 규칙 점수를 그대로 쓴다
    if (!v) {
      return { ...ref, referenceScore: ref.score, decidedBy: "rule" as const };
    }

    if (v.abstained) {
      return {
        ...ref,
        score: null,
        level: "unknown" as const,
        abstained: true,
        abstainReason: v.abstainReason,
        confidence: 0,
        // 보류인데 규칙 엔진의 요인이 남아 있으면 "판정 보류" 밑에 기여도가 그려진다
        topFactors: [],
        assessment: v.assessment || undefined,
        dataQualityNotes: mergeNotes(ref.dataQualityNotes, v.dataQualityNotes),
        referenceScore: ref.score,
        decidedBy: "agent" as const,
      };
    }

    return {
      ...ref,
      score: v.score,
      level: v.score === null ? ("unknown" as const) : levelOf(v.score),
      abstained: false,
      abstainReason: null,
      // 에이전트가 근거를 붙인 요인으로 교체한다. provenance 는 규칙 엔진 것을 유지한다.
      topFactors: v.factors,
      confidence: v.confidence,
      assessment: v.assessment,
      dataQualityNotes: mergeNotes(ref.dataQualityNotes, v.dataQualityNotes),
      referenceScore: ref.score,
      decidedBy: "agent" as const,
    };
  });

  const aggregated = aggregateOverall(axes);

  /*
   * 판정된 축이 하나도 없으면 리드 점수도 받지 않는다.
   *
   * 축 단위로는 "근거 없는 점수는 저장하지 않는다"를 지키면서 (validate.ts) 종합점만
   * 모델이 준 숫자를 받으면 그 규칙이 꼭대기에서 새어나간다. 7축이 전부 보류인데
   * 종합 35점이 찍히면 화면은 모든 축이 "보류"인 채 헤드라인 숫자만 말하게 된다.
   */
  const overallScore =
    aggregated.overallScore === null ? null : (lead?.overallScore ?? aggregated.overallScore);

  return {
    axes,
    overallScore,
    overallLevel: overallScore === null ? "unknown" : levelOf(overallScore),
    assessedAxes: aggregated.assessedAxes,
    abstainedAxes: aggregated.abstainedAxes,
    // ★ 하드블록은 규칙 엔진 것만 쓴다. 에이전트는 만들지도 해제하지도 못한다.
    //   복사해서 넘긴다 — 아래에서 누가 push 해도 규칙 프로필이 오염되지 않는다.
    hardBlocks: [...reference.hardBlocks],
    computedAt: new Date().toISOString(),
    leadSummary: lead?.leadSummary || undefined,
    crossAxisNotes: lead?.crossAxisNotes?.length ? lead.crossAxisNotes : undefined,
  };
}

export interface TeamOptions extends RiskContext {
  /** 축 하나가 끝날 때마다 부른다 — SSE 진행 표시용 */
  onAxisDone?: (axis: string, ok: boolean) => void;
  onLeadStart?: () => void;
  /** 테스트 주입용 */
  call?: ModelCaller;
}

export async function computeRiskProfileByTeam(
  twin: DealTwin,
  options: TeamOptions = {},
): Promise<RiskProfile> {
  const { onAxisDone, onLeadStart, call, ...ctx } = options;

  const reference = await computeRiskProfile(twin, ctx);

  // 키가 없으면 현행 동작 그대로다. 이게 CI 가 그린인 이유다.
  if (!openaiConfigured()) return reference;

  const packs = buildFactPacks(reference, twin);

  const settled = await Promise.allSettled(
    packs.map(async (pack) => {
      const verdict = await runAxisAnalyst(pack, call);
      onAxisDone?.(pack.axis, true);
      return verdict;
    }),
  );

  const verdicts: AxisVerdict[] = [];
  settled.forEach((r, i) => {
    if (r.status === "fulfilled") {
      // null = 사실이 없어 모델을 부르지 않은 축. 규칙 결과를 그대로 둔다.
      if (r.value) verdicts.push(r.value);
    } else {
      // 이 축만 규칙 점수로 떨어진다. 나머지 6축은 그대로 산다.
      onAxisDone?.(packs[i].axis, false);
    }
  });

  /*
   * 판정된 축이 하나도 없으면 리드를 부르지 않는다.
   *
   * 빈 목록을 넘기면 리드는 "축별 판정:" 한 줄만 보고도 숫자를 만들어낸다.
   * 그 숫자에는 근거가 없고, 그런데도 종합점 자리를 차지한다.
   */
  const scored = verdicts.filter((v) => !v.abstained);
  let lead: LeadVerdict | null = null;

  if (scored.length > 0) {
    onLeadStart?.();
    try {
      lead = await runLead(verdicts, reference.hardBlocks, call);
    } catch {
      // 리드가 죽으면 규칙 엔진의 가중평균으로 종합한다 — 분석 전체를 버리지 않는다
      lead = null;
    }
  }

  return assembleProfile(reference, verdicts, lead);
}
