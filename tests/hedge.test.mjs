import assert from "node:assert/strict";
import test from "node:test";

import { evaluateHedge, optimizeHedge, runStress } from "../lib/quant/cvar.ts";
import { bucketOf, buildExposure } from "../lib/quant/exposure.ts";

function cf(id, direction, amount, dueDate, probability = 1) {
  return {
    cashflowId: id, direction,
    amount: { amount, currency: "USD" },
    dueDate, probability, source: "deal", naturalHedgeRef: null, evidenceIds: [],
  };
}

const NOW = new Date("2026-07-31T00:00:00Z");
const plus = (d) => new Date(NOW.getTime() + d * 86_400_000).toISOString().slice(0, 10);

test("자연헤지는 만기 차이를 보존한 채 상계한다", () => {
  const led = buildExposure(
    [cf("r", "receivable", 250_000, plus(90)), cf("p", "payable", 80_000, plus(45))],
    "USD",
    { now: NOW },
  );
  assert.equal(led.grossReceivable, 250_000);
  assert.equal(led.naturalHedge, 80_000);
  assert.equal(led.netExposure, 170_000);
  // 45일 차이가 기록돼야 한다 — 단순 차감이면 이 정보가 사라진다
  assert.ok(led.maturityMismatchDays >= 44 && led.maturityMismatchDays <= 46);
});

test("이행확률이 기대금액에 반영된다", () => {
  const led = buildExposure([cf("r", "receivable", 100_000, plus(60), 0.9)], "USD", { now: NOW });
  assert.equal(led.grossReceivable, 90_000);
});

test("만기 버킷 분류", () => {
  assert.equal(bucketOf(10), "0-30d");
  assert.equal(bucketOf(90), "61-90d");
  assert.equal(bucketOf(400), "180d+");
});

/** 하락 편향된 환율 분포 — 헤지 효과가 드러나야 한다 */
function rates(n = 2000, base = 1400, spread = 120) {
  const arr = new Float64Array(n);
  for (let i = 0; i < n; i += 1) arr[i] = base - spread / 2 + (spread * i) / (n - 1);
  return arr;
}

const INPUTS = {
  terminalRates: rates(),
  netExposure: 170_000,
  spot: 1400,
  forward: 1394,
  costRate: 0.003,
  maturityMismatchDays: 45,
};

test("헤지는 하방(CVaR)을 개선하고 상방을 포기한다", () => {
  const none = evaluateHedge(0, INPUTS);
  const full = evaluateHedge(1, INPUTS);
  assert.ok(full.cvarKrw > none.cvarKrw, "헤지가 최악 구간을 개선하지 못했다");
  assert.ok(full.krwP95 < none.krwP95, "헤지했는데 상방이 줄지 않았다");
  assert.ok(full.costKrw > 0);
});

test("수취가 확실한 범위를 넘으면 초과 헤지 위험이 생긴다", () => {
  // 기본 수취 시나리오의 최악 factor 는 0.7
  assert.equal(evaluateHedge(0.7, INPUTS).overHedgeRisk, 0);
  assert.ok(evaluateHedge(1.0, INPUTS).overHedgeRisk > 0, "100% 헤지인데 초과 위험이 0이다");
});

test("4안은 설명 가능한 기준으로 선택된다", () => {
  const opt = optimizeHedge(INPUTS, 0.05);
  assert.equal(opt.unhedged.hedgeRatio, 0);
  // 기준안 = 초과 헤지 위험이 0인 최대 비율
  assert.equal(opt.base.overHedgeRisk, 0);
  const above = opt.grid.find((o) => o.hedgeRatio > opt.base.hedgeRatio);
  if (above) assert.ok(above.overHedgeRisk > 0, "기준안보다 높은 비율인데 초과 위험이 0이다");
  // 유연안 = 기준안의 절반
  assert.ok(Math.abs(opt.flexible.hedgeRatio - opt.base.hedgeRatio / 2) <= 0.025);
  assert.ok(opt.conservative.riskOnly <= opt.base.riskOnly);
});

test("격자는 21점이고 비용은 비율에 비례한다", () => {
  const { grid } = optimizeHedge(INPUTS, 0.05);
  assert.equal(grid.length, 21);
  assert.equal(grid[0].costKrw, 0);
  assert.ok(grid[20].costKrw > grid[10].costKrw);
});

test("스트레스는 환율 상승 시 헤지 기회비용을 보여준다", () => {
  const stress = runStress(0.7, INPUTS);
  const up = stress.find((s) => s.id === "fx_+5");
  const down = stress.find((s) => s.id === "fx_-10");
  assert.ok(down.deltaVsUnhedged > 0, "하락 시 헤지가 유리해야 한다");
  assert.ok(up.deltaVsUnhedged < 0, "상승 시 기회비용이 나타나야 한다");
  assert.ok(stress.some((s) => s.id === "partial_shipment"));
});

test("같은 입력이면 같은 결과 (재현성)", () => {
  const a = evaluateHedge(0.6, INPUTS);
  const b = evaluateHedge(0.6, INPUTS);
  assert.deepEqual(a, b);
});
