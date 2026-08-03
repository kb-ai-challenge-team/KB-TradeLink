/**
 * 판정 검증 3단.
 *
 * 이 저장소는 에이전트 점수에 가드밴드(규칙값과의 편차 임계)를 걸지 않기로 했다
 * (design/14 §0). 그래서 "왜 92점인가"에 답하는 책임이 전부 여기로 온다.
 *
 *   1. 근거 대조   — 사실 팩에 없던 ID 를 든 요인은 버린다
 *   2. 빈 근거     — 남은 요인이 0개면 점수를 버리고 보류한다
 *   3. 표현 검사   — 금칙 표현은 치환하고 그 사실을 노트에 남긴다
 *
 * 2번이 핵심이다. 근거 없는 점수는 저장되지 않는다.
 */
import { sanitize } from "@/lib/llm/guard";
import type { RiskAxis } from "@/lib/models/deal-twin";
import type { AxisFactPack, AxisVerdict, VerdictFactor } from "./types";

/** 모델이 뱉은 날것 — 스키마를 통과했어도 값은 아직 못 믿는다 */
interface RawVerdict {
  score?: number | null;
  level?: string;
  abstained?: boolean;
  abstainReason?: string | null;
  factors?: {
    name?: string;
    contribution?: number;
    direction?: string;
    /** 사실 팩의 key. 근거 ID 는 서버가 여기서 유도한다 */
    factKeys?: string[];
  }[];
  confidence?: number;
  assessment?: string;
  dataQualityNotes?: string[];
}

const NO_EVIDENCE =
  "제시한 근거가 사실 팩에 없어 판정을 보류했습니다. 근거 없는 점수는 저장하지 않습니다.";

function clamp(n: number, lo: number, hi: number): number {
  if (!Number.isFinite(n)) return lo;
  return Math.max(lo, Math.min(hi, n));
}

function levelOf(score: number): "low" | "medium" | "high" {
  if (score < 35) return "low";
  if (score < 65) return "medium";
  return "high";
}

function abstained(axis: RiskAxis, reason: string, notes: string[]): AxisVerdict {
  return {
    axis,
    score: null,
    level: "unknown",
    abstained: true,
    abstainReason: reason,
    factors: [],
    confidence: 0,
    assessment: "",
    dataQualityNotes: notes,
  };
}

/**
 * 모델이 쓴 문자열은 전부 이 문을 지난다.
 *
 * assessment 만 검사하면 나머지 세 통로(dataQualityNotes·abstainReason·factor 이름)로
 * 단정 표현이 그대로 화면까지 간다. 셋 다 화면에 렌더링되는 값이다.
 */
function clean(text: string, hitCount: { n: number }): string {
  const { text: safe, hits } = sanitize(text ?? "");
  hitCount.n += hits.length;
  return safe.trim();
}

export function validateVerdict(
  axis: RiskAxis,
  raw: RawVerdict,
  pack: AxisFactPack,
): AxisVerdict {
  const hitCount = { n: 0 };
  const notes = (raw.dataQualityNotes ?? []).map((n) => clean(n, hitCount)).filter(Boolean);

  // 모델이 스스로 보류했으면 점수는 보지 않는다 — 보류에 점수가 붙으면 화면이 둘 다 쓴다
  if (raw.abstained) {
    const reason = clean(raw.abstainReason ?? "", hitCount) || "판정 근거가 부족합니다.";
    if (hitCount.n > 0) notes.push(`단정 표현 ${hitCount.n}건을 규정 문구로 치환했습니다.`);
    return abstained(axis, reason, notes);
  }

  /*
   * 1단 — 근거 대조.
   *
   * 모델은 **사실의 key** 를 인용하고, 근거 ID 는 서버가 그 key 에서 유도한다.
   * 모델에게 근거 ID 를 직접 쓰게 하면 두 가지가 어긋난다.
   *  · 실측: 모델이 입력에서 가장 눈에 띄는 토큰(대괄호 안의 key)을 근거 ID 자리에
   *    넣어 모든 요인이 폐기되고 축 전체가 보류됐다.
   *  · 감사: 근거 ID 를 모델이 고르면 "이 사실"이 아니라 "팩 어딘가"를 가리키게 된다.
   *    key 로 묶으면 각 요인이 어느 사실에 붙었는지가 1:1 로 남는다.
   *
   * lib/analysis/rationale.ts 가 factKeys 로 근거를 물려받는 것과 같은 방식이다.
   */
  const byKey = new Map(pack.facts.map((f) => [f.key, f]));
  const factors: VerdictFactor[] = [];
  let dropped = 0;

  for (const f of raw.factors ?? []) {
    const keys = (f.factKeys ?? []).filter((k) => byKey.has(k));
    if (keys.length === 0 || !f.name?.trim()) {
      dropped += 1;
      continue;
    }
    factors.push({
      name: clean(f.name, hitCount),
      contribution: clamp(f.contribution ?? 0, 0, 1),
      direction: f.direction === "decrease" ? "decrease" : "increase",
      evidenceIds: [...new Set(keys.flatMap((k) => byKey.get(k)?.evidenceIds ?? []))],
    });
  }

  if (dropped > 0) {
    notes.push(`근거가 확인되지 않은 요인 ${dropped}건을 제외했습니다.`);
  }

  // 2단 — 빈 근거는 판정 없음과 같다
  if (factors.length === 0) {
    return abstained(axis, NO_EVIDENCE, notes);
  }

  /*
   * 숫자가 아닌 점수는 보류다. 0 이 아니다.
   *
   * clamp 는 비수치를 하한(0)으로 떨어뜨리는데, 이 축에서 0 은 "위험 없음"이다.
   * 파싱 실패가 조용히 "안전"으로 바뀌는 것이 여기서 가능한 최악의 기본값이다.
   */
  if (typeof raw.score !== "number" || !Number.isFinite(raw.score)) {
    return abstained(axis, "점수가 반환되지 않았습니다.", notes);
  }

  const score = Math.round(clamp(raw.score, 0, 100) * 10) / 10;

  // 3단 — 표현 검사. 프롬프트만 믿지 않는다.
  const assessment = clean(raw.assessment ?? "", hitCount);
  if (hitCount.n > 0) {
    notes.push(`단정 표현 ${hitCount.n}건을 규정 문구로 치환했습니다.`);
  }

  return {
    axis,
    score,
    // 모델이 준 level 이 점수와 어긋나면 점수를 믿는다 — 화면 색과 숫자가 따로 놀면 안 된다
    level: levelOf(score),
    abstained: false,
    abstainReason: null,
    // 상위 3개 — RiskAxisResult.topFactors 의 계약이다 (deal-twin.ts)
    factors: factors.slice(0, 3),
    confidence: clamp(raw.confidence ?? 0.5, 0, 1),
    assessment: assessment.trim(),
    dataQualityNotes: notes,
  };
}
