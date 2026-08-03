/**
 * 리드 심사역.
 *
 * 축 점수를 다시 만들지 않는다 — 종합점과 축 간 상호작용만 낸다.
 * 하드블록은 입력으로 받되 반환값에 없다. 리드가 하드블록을 바꿀 수 없다는 뜻이며,
 * 이는 타입으로 강제된다 (design/14 §0).
 */
import { effortFor } from "@/lib/llm/client";
import { sanitize } from "@/lib/llm/guard";
import type { HardBlock } from "@/lib/models/deal-twin";
import { LEAD_INSTRUCTIONS } from "./prompts";
import type { AxisVerdict, LeadVerdict } from "./types";
import { LEAD_VERDICT_SCHEMA } from "./types";
import { openaiCaller, type ModelCaller } from "./analyst";

const AXIS_LABEL: Record<string, string> = {
  fx: "환율",
  country: "국가",
  counterparty: "거래처",
  settlement: "결제",
  document: "문서",
  liquidity: "유동성",
  compliance: "준법",
};

function clamp(n: number, lo: number, hi: number): number {
  if (!Number.isFinite(n)) return lo;
  return Math.max(lo, Math.min(hi, n));
}

function levelOf(score: number): "low" | "medium" | "high" {
  if (score < 35) return "low";
  if (score < 65) return "medium";
  return "high";
}

export function leadInput(verdicts: AxisVerdict[], hardBlocks: HardBlock[]): string {
  const lines = verdicts.map((v) => {
    const label = AXIS_LABEL[v.axis] ?? v.axis;
    if (v.abstained) return `- ${label}: 보류 (${v.abstainReason ?? "사유 미상"})`;
    return `- ${label}: ${v.score}점 · 신뢰도 ${(v.confidence * 100).toFixed(0)}% — ${v.assessment}`;
  });

  const blocks =
    hardBlocks.length > 0
      ? ["", "하드블록(시스템 확정 · 변경 불가):", ...hardBlocks.map((b) => `- ${b.message}`)]
      : [];

  return ["축별 판정:", ...lines, ...blocks].join("\n");
}

export async function runLead(
  verdicts: AxisVerdict[],
  hardBlocks: HardBlock[],
  call: ModelCaller = openaiCaller,
): Promise<LeadVerdict> {
  const text = await call({
    instructions: LEAD_INSTRUCTIONS,
    input: leadInput(verdicts, hardBlocks),
    schema: LEAD_VERDICT_SCHEMA,
    schemaName: "lead_verdict",
    effort: effortFor("lead"),
  });

  const raw = JSON.parse(text) as Partial<LeadVerdict>;
  const score =
    raw.overallScore === null || raw.overallScore === undefined
      ? null
      : Math.round(clamp(raw.overallScore, 0, 100) * 10) / 10;

  const { text: summary } = sanitize(raw.leadSummary ?? "");

  return {
    overallScore: score,
    overallLevel: score === null ? "unknown" : levelOf(score),
    leadSummary: summary.trim(),
    crossAxisNotes: (raw.crossAxisNotes ?? []).map((n) => sanitize(n).text.trim()).filter(Boolean),
  };
}
