/**
 * RAG 평가. `pnpm run rag:eval`
 *
 * 목적 두 가지:
 *  1. Recall@k · citation 가능성 측정 (design/05 §6 목표: Recall@10 ≥ .90)
 *  2. **abstain 임계값을 감이 아니라 데이터로 정한다**
 *     — 정상 질의와 범위 밖 질의의 점수 분포를 비교해 분리 지점을 찾는다.
 */
import { closeDb } from "../lib/db/index";
import { retrieve } from "../lib/rag/retrieve";

/** 정상 질의 — 답이 코퍼스에 있다 */
const GOLD: { q: string; expect: string[] }[] = [
  { q: "선적일이 신용장 최종선적일을 넘으면 어떻게 되나요", expect: ["ucp600_late_shipment", "ucp600_art20", "ucp600_art16"] },
  { q: "서류는 선적 후 며칠 안에 제시해야 하나요", expect: ["ucp600_art14c"] },
  { q: "은행은 서류를 며칠 안에 심사하나요", expect: ["ucp600_art14b"] },
  { q: "상업송장은 누가 발행해야 하나요", expect: ["ucp600_art18"] },
  { q: "분할선적이 금지되지 않으면 허용되나요", expect: ["ucp600_art31"] },
  { q: "신용장 금액에 about 이 붙으면 과부족이 얼마나 허용되나요", expect: ["ucp600_art30"] },
  { q: "계약서와 신용장 조건이 다르면 어느 것이 기준인가요", expect: ["ucp600_art04"] },
  { q: "수익자 주소가 조금 달라도 하자인가요", expect: ["ucp600_art14j", "isbp745_a6"] },
  { q: "인보이스에 Incoterms 를 어떻게 표시해야 하나요", expect: ["isbp745_a19"] },
  { q: "수출환어음 매입이 무엇인가요", expect: ["kb_trade_01"] },
  { q: "매입할 때 서류 하자가 있으면 어떻게 되나요", expect: ["kb_trade_02"] },
  { q: "선적 전 생산자금을 조달할 수 있나요", expect: ["kb_trade_03", "ksure_pre_gtee_01"] },
  { q: "Payment Usance 가 무엇인가요", expect: ["kb_trade_04"] },
  { q: "외화대출은 아무 목적이나 받을 수 있나요", expect: ["kb_trade_05", "kb_fx_05"] },
  { q: "선물환 거래의 기회비용은 무엇인가요", expect: ["kb_fx_01"] },
  { q: "파생상품 거래 전에 어떤 절차가 필요한가요", expect: ["kb_fx_04", "kb_fx_05"] },
  { q: "단기수출보험은 무엇을 보상하나요", expect: ["ksure_st_ins_01"] },
  { q: "수입자 신용조사는 왜 필요한가요", expect: ["ksure_st_ins_03"] },
  { q: "환변동보험과 선물환의 차이가 무엇인가요", expect: ["ksure_fx_ins_02", "ksure_fx_ins_01"] },
  { q: "보험금이 면책되는 경우가 있나요", expect: ["ksure_claim_02"] },
  { q: "국가등급이 낮으면 어떻게 되나요", expect: ["ksure_country_01"] },
  { q: "정책자금 중복지원이 가능한가요", expect: ["policy_03"] },
  { q: "수출바우처 신청에 필요한 서류는", expect: ["policy_05", "policy_01"] },
  { q: "환헤지의 목적이 무엇인가요", expect: ["fx_guide_01"] },
  { q: "자연헤지를 먼저 해야 하는 이유는", expect: ["fx_guide_02"] },
  { q: "과다헤지하면 무엇이 문제인가요", expect: ["fx_guide_04"] },
  { q: "환율이 오르면 수출기업에 항상 좋은가요", expect: ["fx_guide_05"] },
  { q: "은행이 서류 하자를 통지하는 기한이 있나요", expect: ["ucp600_art16"] },
  { q: "신용장 조건을 바꾸려면 누구 동의가 필요한가요", expect: ["ucp600_art10"] },
  { q: "하자가 있으면 자금 회수가 어떻게 되나요", expect: ["ucp600_discrepancy_effect", "ucp600_art16"] },
];

/** 범위 밖 질의 — 코퍼스에 답이 없다. abstain 해야 한다. */
const OUT_OF_SCOPE = [
  "비트코인 채굴기 수입 대출 한도",
  "직원 퇴직금 계산 방법",
  "서울 아파트 담보대출 금리",
  "법인차량 리스와 렌트 차이",
  "올해 부가가치세 신고 기한",
];

/**
 * 판별 신호.
 *  top    — 최대 유사도 (절대 관련성)
 *  margin — 1위와 2~5위 평균의 차 (변별력)
 *
 * 관련 질의는 특정 chunk 가 도드라진다. 범위 밖 질의는 전체가 평평하다.
 * 절대 점수만으로는 두 분포가 겹치므로 margin 을 함께 본다.
 */
function signals(scores: number[]): { top: number; margin: number } {
  if (scores.length === 0) return { top: 0, margin: 0 };
  const sorted = [...scores].sort((a, b) => b - a);
  const top = sorted[0];
  const tail = sorted.slice(1, 5);
  const tailMean = tail.length ? tail.reduce((a, b) => a + b, 0) / tail.length : 0;
  return { top, margin: top - tailMean };
}

function stats(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))];
  return {
    min: sorted[0],
    p10: at(0.1),
    p50: at(0.5),
    p90: at(0.9),
    max: sorted[sorted.length - 1],
  };
}

const f = (n: number) => n.toFixed(3);

async function main() {
  console.log(`\n▸ 정상 질의 ${GOLD.length}건\n`);

  let hit1 = 0;
  let hit3 = 0;
  let hit10 = 0;
  const goldScores: number[] = [];
  const goldMargins: number[] = [];
  const misses: string[] = [];

  for (const item of GOLD) {
    const result = await retrieve(item.q, { k: 10 });
    const ids = result.chunks.map((c) => c.chunkId);
    const { top, margin } = signals(result.chunks.map((c) => c.score));
    goldScores.push(top);
    goldMargins.push(margin);

    const rank = ids.findIndex((id) => item.expect.includes(id));
    if (rank === 0) hit1 += 1;
    if (rank >= 0 && rank < 3) hit3 += 1;
    if (rank >= 0) hit10 += 1;
    else misses.push(item.q);

    const mark = rank === 0 ? "①" : rank > 0 ? `${rank + 1}위` : "✗ ";
    console.log(`  ${mark.padEnd(4)} top ${f(top)}  margin ${f(margin)}  ${item.q.slice(0, 34)}`);
  }

  console.log(`\n▸ 범위 밖 질의 ${OUT_OF_SCOPE.length}건 (abstain 해야 함)\n`);
  const oosScores: number[] = [];
  const oosMargins: number[] = [];
  for (const q of OUT_OF_SCOPE) {
    const result = await retrieve(q, { k: 10 });
    const { top, margin } = signals(result.chunks.map((c) => c.score));
    oosScores.push(top);
    oosMargins.push(margin);
    console.log(`  ${result.abstain ? "보류" : "응답"} top ${f(top)}  margin ${f(margin)}  ${q}`);
  }

  const g = stats(goldScores);
  const o = stats(oosScores);

  console.log("\n▸ 검색 품질\n");
  console.log(`  Recall@1    ${hit1}/${GOLD.length}  (${((hit1 / GOLD.length) * 100).toFixed(1)}%)`);
  console.log(`  Recall@3    ${hit3}/${GOLD.length}  (${((hit3 / GOLD.length) * 100).toFixed(1)}%)`);
  console.log(`  Recall@10   ${hit10}/${GOLD.length}  (${((hit10 / GOLD.length) * 100).toFixed(1)}%)   목표 ≥ 90%`);
  if (misses.length) misses.forEach((m) => console.log(`    ✗ ${m}`));

  console.log("\n▸ 점수 분포 (abstain 임계값 결정용)\n");
  console.log(`  정상    min ${f(g.min)}  p10 ${f(g.p10)}  p50 ${f(g.p50)}  max ${f(g.max)}`);
  console.log(`  범위밖  min ${f(o.min)}  p50 ${f(o.p50)}  p90 ${f(o.p90)}  max ${f(o.max)}`);

  const gm = stats(goldMargins);
  const om = stats(oosMargins);
  console.log(`  정상 margin   min ${f(gm.min)}  p10 ${f(gm.p10)}  p50 ${f(gm.p50)}`);
  console.log(`  범위밖 margin  p50 ${f(om.p50)}  p90 ${f(om.p90)}  max ${f(om.max)}`);

  // top 과 margin 조합으로 격자 탐색 — 오보류·오응답 합이 최소인 지점
  let best = { top: 0, margin: 0, falseAbstain: 99, falseAnswer: 99, cost: 999 };
  for (let t = 0.25; t <= 0.55; t += 0.005) {
    for (let m = 0; m <= 0.15; m += 0.005) {
      const fa = goldScores.filter((s, i) => s < t || goldMargins[i] < m).length;
      const fw = oosScores.filter((s, i) => s >= t && oosMargins[i] >= m).length;
      // 범위 밖에 답하는 것이 보류보다 나쁘다 — 가중치를 3배로 둔다
      const cost = fa + fw * 3;
      if (cost < best.cost) best = { top: t, margin: m, falseAbstain: fa, falseAnswer: fw, cost };
    }
  }

  console.log("\n▸ 권장 설정\n");
  console.log(`  RAG_MIN_SCORE  = ${f(best.top)}`);
  console.log(`  RAG_MIN_MARGIN = ${f(best.margin)}`);
  console.log(
    `    정상 질의 오보류 ${best.falseAbstain}/${GOLD.length} · ` +
      `범위밖 오응답 ${best.falseAnswer}/${OUT_OF_SCOPE.length}`,
  );
  console.log("");
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => closeDb());
