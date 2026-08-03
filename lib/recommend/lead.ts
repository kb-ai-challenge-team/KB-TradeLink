/**
 * 리드 심사역 — 적격 후보의 순위를 매긴다.
 *
 * 스크리너는 적격성(3진)을 원문 근거로 판정한다. 리드는 적격 판정을 바꾸지
 * 않는다 — 순위와 기여도만 만든다. lib/risk/agents/lead.ts·team.ts 를 그대로
 * 본뜬 패턴이다: 축 점수를 다시 만들지 않듯, 여기서는 적격성을 다시 만들지 않는다.
 */
import { effortFor } from "@/lib/llm/client";
import { sanitize } from "@/lib/llm/guard";
import { openaiCaller, type ModelCaller } from "@/lib/screening/screener";
import {
  CONTRIBUTION_AXES,
  LEAD_SCHEMA,
  type Contribution,
  type ContributionAxis,
  type LeadCandidate,
  type LeadInput,
  type LeadRanking,
  type LeadVerdict,
} from "./types";

const PREFERENCE_LABEL: Record<LeadInput["preference"], string> = {
  cost: "비용 최소화",
  speed: "실행 속도",
  stability: "위험 안정성",
  balanced: "균형",
};

const AXIS_SET = new Set<string>(CONTRIBUTION_AXES);

function clamp(n: number, lo: number, hi: number): number {
  if (!Number.isFinite(n)) return lo;
  return Math.max(lo, Math.min(hi, n));
}

export const LEAD_INSTRUCTIONS = `당신은 KB국민은행 무역금융 상품 추천 리드 심사역이다.
스크리너가 이미 적격으로 판정한 후보들의 순위를 매기고, 순위에 반영한 근거를 밝힌다.

규칙:
- 적격 여부를 다시 판단하지 않는다. 입력된 후보는 전부 이미 적격 판정을 받았다.
- 순위(rank)는 1이 가장 추천도가 높다. 후보마다 하나의 정수 순위를 준다.
- 기여(contributions)의 axis 는 주어진 6개 중에서만 고른다:
  risk_reduction(위험 감소) · funding_gap(자금공백 해소) · cost(비용) · speed(실행 속도) ·
  document_readiness(서류 준비도) · stage_fit(거래 단계 적합도).
- 기여마다 citeKey 로 어느 후보의 근거인지 밝힌다. citeKey 는 입력에 주어진 후보 key 를
  그대로 쓴다.
- **단위가 다른 금액을 숫자로 직접 비교하지 마라.** 후보마다 sim.unit 이 다를 수 있다
  (예: KRW vs 계약통화). unit 이 다르면 크기를 직접 견주지 말고 각 상품의 효익 성격
  (위험 감소인지, 비용 절감인지, 자금공백 해소인지)으로 판단한다.
- sim.cvarBasis 가 "deterministic_cap" 인 값은 분위수 기반 부트스트랩이 아니라 근사다.
  "bootstrap" 값과 같은 정밀도로 다루지 마라 — 확신도를 낮춰 표현한다.
- sim.unavailable 이 true 인 후보는 "효익 없음"이 아니라 "계산 불가"다. 그것을 이유로
  순위를 낮추지 마라. 다른 근거(스크리닝 적합도 메모 등)로 판단한다.
- 근거를 댈 수 없는 후보는 억지로 기여를 만들지 않는다. 그 후보는 contributions 를
  빈 배열로 두어도 된다 — 다만 그러면 이 후보는 순위 판단에서 신뢰도가 낮다는 뜻이다.
- 단정 표현을 쓰지 않는다 ("최고입니다", "반드시 이득입니다" 등).
- recommendation 은 담당자가 읽을 1~3문장이다.`;

function fmtAmount(n: number | null, unit: string | null): string {
  if (n === null) return "미계산";
  const u = unit ?? "";
  return `${u} ${n.toLocaleString("en-US")}`.trim();
}

function candidateBlock(c: LeadCandidate): string {
  const lines = [
    `[${c.key}] ${c.productName} (${c.category} · ${c.stage})`,
    `  스크리닝 근거: ${c.screeningSummary}`,
  ];
  if (c.fitNotes.length > 0) lines.push(`  적합성 메모: ${c.fitNotes.join(" / ")}`);

  if (!c.sim) {
    lines.push("  시뮬레이션: 이 카테고리는 시뮬레이션 방식이 정의되지 않았습니다.");
  } else if (c.sim.unavailable) {
    lines.push(`  시뮬레이션: 계산 불가 — ${c.sim.unavailableReason ?? "사유 미상"}`);
  } else {
    lines.push(
      `  시뮬레이션: 위험감소(ΔCVaR) ${fmtAmount(c.sim.deltaCVaR, c.sim.unit)} · ` +
        `순효익 ${fmtAmount(c.sim.netBenefit, c.sim.unit)} · 비용추정 ${fmtAmount(c.sim.costEstimate, c.sim.unit)}`,
    );
    lines.push(
      `  단위: ${c.sim.unit ?? "미상"} · CVaR 근거: ${
        c.sim.cvarBasis === "bootstrap"
          ? "부트스트랩 분위수"
          : c.sim.cvarBasis === "deterministic_cap"
            ? "결정적 근사(분위수 아님)"
            : "해당 없음"
      }`,
    );
    if (c.sim.assumptions.length > 0) lines.push(`  가정: ${c.sim.assumptions.join(" / ")}`);
  }

  return lines.join("\n");
}

export function leadInput(input: LeadInput): string {
  return [
    `거래 조건: ${input.dealContext}`,
    `이 심사에서 우선하는 선호: ${PREFERENCE_LABEL[input.preference]}`,
    "",
    "적격 후보 목록:",
    ...input.candidates.map(candidateBlock),
  ].join("\n\n");
}

// ---------------------------------------------------------------------------
// 검증 — lib/risk/agents/validate.ts · lib/screening/validate.ts 와 같은 원칙.
//   1. key 대조     — 입력 후보에 없는 key 를 든 판정·기여는 버린다
//   2. axis 대조    — 고정 어휘 밖의 axis 는 버린다
//   3. 빈 근거      — 남은 contribution 이 0개면 그 후보를 순위에서 뺀다
//   4. 표현 검사    — 금칙 표현은 치환한다
// ---------------------------------------------------------------------------

interface RawContribution {
  axis?: string;
  weight?: number;
  why?: string;
  citeKey?: string;
}

interface RawRanking {
  key?: string;
  rank?: number;
  recommendation?: string;
  contributions?: RawContribution[];
}

interface RawLead {
  rankings?: RawRanking[];
  crossNotes?: string[];
}

function isRawLead(v: unknown): v is RawLead {
  return typeof v === "object" && v !== null;
}

function clean(text: string, hitCount: { n: number }): string {
  const { text: safe, hits } = sanitize(text ?? "");
  hitCount.n += hits.length;
  return safe.trim();
}

export function validateLead(raw: unknown, input: LeadInput): LeadVerdict | null {
  if (!isRawLead(raw) || !Array.isArray(raw.rankings)) return null;

  const validKeys = new Set(input.candidates.map((c) => c.key));
  const hitCount = { n: 0 };

  const crossNotes = (raw.crossNotes ?? [])
    .filter((n): n is string => typeof n === "string")
    .map((n) => clean(n, hitCount))
    .filter(Boolean);

  const seen = new Set<string>();
  const kept: { rawRank: number; ranking: LeadRanking }[] = [];

  for (const r of raw.rankings) {
    if (!r || typeof r !== "object") continue;

    // 1단 — key 대조. 입력에 없는 후보를 가리키는 판정은 통째로 버린다.
    const key = typeof r.key === "string" ? r.key : "";
    if (!validKeys.has(key) || seen.has(key)) continue;
    seen.add(key);

    // 1·2단 — citeKey 대조 + axis 대조
    const contributions: Contribution[] = [];
    for (const c of r.contributions ?? []) {
      if (!c || typeof c !== "object") continue;
      const axis = c.axis;
      const citeKey = typeof c.citeKey === "string" ? c.citeKey : "";
      if (!axis || !AXIS_SET.has(axis) || !validKeys.has(citeKey)) continue;
      const why = clean(c.why ?? "", hitCount);
      if (!why) continue;
      contributions.push({
        axis: axis as ContributionAxis,
        weight: clamp(c.weight ?? 0, 0, 1),
        why,
        citeKey,
      });
    }

    // 3단 — 남은 기여가 0개면 이 후보는 순위에서 뺀다 (근거 없는 순위는 순위가 아니다)
    if (contributions.length === 0) continue;

    const recommendation = clean(r.recommendation ?? "", hitCount);
    const rawRank = typeof r.rank === "number" && Number.isFinite(r.rank) ? r.rank : Infinity;

    kept.push({
      rawRank,
      ranking: { key, rank: 0, recommendation, contributions },
    });
  }

  if (hitCount.n > 0) {
    crossNotes.push(`단정 표현 ${hitCount.n}건을 규정 문구로 치환했습니다.`);
  }

  // 근거가 남은 후보가 하나도 없으면 리드가 순위를 매기지 못한 것과 같다 — 호출자가 폴백한다.
  if (kept.length === 0) return null;

  // 모델의 rank 는 참고만 한다 — 필터링 후 빈틈없이 1..N 으로 재번호를 매긴다.
  kept.sort((a, b) => a.rawRank - b.rawRank);
  const rankings = kept.map(({ ranking }, i) => ({ ...ranking, rank: i + 1 }));

  return { rankings, crossNotes };
}

export async function runLead(
  input: LeadInput,
  call: ModelCaller = openaiCaller,
): Promise<LeadVerdict | null> {
  // 판정할 후보가 없으면 부르지 않는다 — 부르면 그건 창작이다.
  if (input.candidates.length === 0) return null;

  const text = await call({
    instructions: LEAD_INSTRUCTIONS,
    input: leadInput(input),
    schema: LEAD_SCHEMA,
    schemaName: "lead_ranking",
    effort: effortFor("lead"),
  });

  return validateLead(JSON.parse(text), input);
}
