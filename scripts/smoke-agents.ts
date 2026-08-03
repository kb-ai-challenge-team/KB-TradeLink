/**
 * 에이전트 팀 실호출 스모크 — 7축 병렬 + 리드 + 조립.
 *
 * 규칙 엔진 조회(①)만 합성한다. DB·공공API 없이 돌리기 위해서다.
 * ②~⑤ 는 프로덕션과 같은 코드다:
 *   buildFactPacks → 7 × runAxisAnalyst (병렬) → runLead → assembleProfile
 *
 * 확인하려는 것
 *   · 7개가 실제로 병렬인가 (총 소요 < 개별 합)
 *   · 축 7종의 프롬프트·스키마가 전부 통과하는가
 *   · 검증 3단이 7축 응답을 어떻게 처리하는가
 *   · 리드가 판정문 7개를 받았을 때 얼마나 걸리고 무엇을 내는가
 */
import { buildFactPacks } from "../lib/risk/agents/facts";
import { runAxisAnalyst } from "../lib/risk/agents/analyst";
import { runLead } from "../lib/risk/agents/lead";
import { assembleProfile } from "../lib/risk/agents/team";
import type { AxisVerdict } from "../lib/risk/agents/types";
import { REFERENCE, TWIN } from "./smoke-fixture";

function ms(n: number) {
  return `${(n / 1000).toFixed(1)}s`;
}

async function main() {
  const packs = buildFactPacks(REFERENCE, TWIN);
  console.log(`사실 팩 ${packs.length}개 · 호출 대상 ${packs.filter((p) => !p.unavailable).length}개`);
  for (const p of packs) {
    console.log(
      `  ${p.axis.padEnd(13)} 사실 ${String(p.facts.length).padStart(2)}건` +
        (p.unavailable ? `  ✗ ${p.unavailable}` : ""),
    );
  }

  console.log("\n── 7축 병렬 실호출 ──");
  const t0 = Date.now();
  const per: Record<string, number> = {};

  const settled = await Promise.allSettled(
    packs.map(async (pack) => {
      const s = Date.now();
      const v = await runAxisAnalyst(pack);
      per[pack.axis] = Date.now() - s;
      return v;
    }),
  );
  const parallelMs = Date.now() - t0;

  const verdicts: AxisVerdict[] = [];
  settled.forEach((r, i) => {
    const axis = packs[i].axis;
    if (r.status === "rejected") {
      console.log(`  ✗ ${axis.padEnd(13)} 실패: ${String(r.reason?.message ?? r.reason).slice(0, 90)}`);
      return;
    }
    if (!r.value) {
      console.log(`  · ${axis.padEnd(13)} 호출 안 함 (사실 없음)`);
      return;
    }
    verdicts.push(r.value);
    const v = r.value;
    const ref = packs[i].referenceScore;
    if (v.abstained) {
      console.log(`  △ ${axis.padEnd(13)} 보류 (${ms(per[axis])}) — ${v.abstainReason}`);
    } else {
      const delta = ref === null ? "" : ` [규칙 ${ref}, Δ${(v.score! - ref).toFixed(1)}]`;
      console.log(
        `  ✔ ${axis.padEnd(13)} ${String(v.score).padStart(5)}점 ${ms(per[axis])} 요인 ${v.factors.length}건${delta}`,
      );
    }
  });

  const sum = Object.values(per).reduce((a, b) => a + b, 0);
  const slowest = Math.max(...Object.values(per));
  console.log(`\n병렬 총 ${ms(parallelMs)} · 개별 합 ${ms(sum)} · 최장 축 ${ms(slowest)}`);
  console.log(
    parallelMs < sum * 0.6
      ? `✔ 병렬 확인 — 순차였다면 ${ms(sum)} 걸렸을 것`
      : `✖ 병렬이 의심스럽다 — 총 소요가 개별 합에 가깝다`,
  );

  console.log(`\n── 리드 실호출 (판정문 ${verdicts.length}건) ──`);
  const t1 = Date.now();
  const lead = await runLead(verdicts, REFERENCE.hardBlocks);
  const leadMs = Date.now() - t1;
  console.log(`종합 ${lead.overallScore} / ${lead.overallLevel} · ${ms(leadMs)}`);
  console.log(`\n${lead.leadSummary}\n`);
  lead.crossAxisNotes.forEach((n) => console.log(`  · ${n}`));

  console.log("\n── 조립 ──");
  const profile = assembleProfile(REFERENCE, verdicts, lead);
  console.log(
    `종합 ${profile.overallScore} / ${profile.overallLevel}` +
      ` · 판정 ${profile.assessedAxes}축 · 보류 ${profile.abstainedAxes}축` +
      ` · 하드블록 ${profile.hardBlocks.length}건`,
  );
  for (const a of profile.axes) {
    console.log(
      `  ${a.axis.padEnd(13)} ${String(a.score ?? "보류").padStart(5)}` +
        ` (규칙 ${a.referenceScore ?? "-"}) ${a.decidedBy}`,
    );
  }

  console.log(`\n전체 체감 ${ms(parallelMs + leadMs)}`);
}

main().catch((e) => {
  console.error("✖ 실패:", e?.message ?? e);
  if (e?.status) console.error("   HTTP", e.status, JSON.stringify(e.error ?? {}, null, 2));
  process.exit(1);
});
