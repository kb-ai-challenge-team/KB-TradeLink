import assert from "node:assert/strict";
import test from "node:test";

import { rankAttention, summarizeDeals } from "../lib/deal/summary.ts";

const ROWS = [
  {
    dealId: "TP-1",
    companyName: "가나무역",
    direction: "export",
    state: "MONITOR",
    country: "베트남",
    currency: "USD",
    amount: 250000,
    updatedAt: "2026-07-30T00:00:00.000Z",
    overallScore: 40,
    hardBlockCount: 0,
    documentCount: 3,
    discrepancyCount: 0,
    criticalCount: 0,
  },
  {
    dealId: "TP-2",
    companyName: "다라상사",
    direction: "import",
    state: "HALTED",
    country: "이란",
    currency: "USD",
    amount: 100000,
    updatedAt: "2026-07-31T00:00:00.000Z",
    overallScore: 88,
    hardBlockCount: 2,
    documentCount: 2,
    discrepancyCount: 1,
    criticalCount: 1,
  },
  {
    dealId: "TP-3",
    companyName: "마바교역",
    direction: "export",
    state: "VERIFY",
    country: "일본",
    currency: "JPY",
    amount: 5000000,
    updatedAt: "2026-07-29T00:00:00.000Z",
    overallScore: 55,
    hardBlockCount: 0,
    documentCount: 4,
    discrepancyCount: 2,
    criticalCount: 0,
  },
];

test("방향별 건수와 통화별 합계를 낸다", () => {
  const summary = summarizeDeals(ROWS);
  assert.equal(summary.total, 3);
  assert.equal(summary.byDirection.export, 2);
  assert.equal(summary.byDirection.import, 1);
  assert.deepEqual(
    summary.byCurrency.find((c) => c.currency === "USD"),
    { currency: "USD", count: 2, amount: 350000, amountUnknown: 0 },
  );
  assert.deepEqual(
    summary.byCurrency.find((c) => c.currency === "JPY"),
    { currency: "JPY", count: 1, amount: 5000000, amountUnknown: 0 },
  );
});

test("상태 분포는 건수가 있는 상태만 낸다", () => {
  const summary = summarizeDeals(ROWS);
  const states = summary.byState.map((s) => s.state);
  assert.deepEqual(new Set(states), new Set(["MONITOR", "HALTED", "VERIFY"]));
  assert.ok(summary.byState.every((s) => s.count > 0));
});

test("빈 목록은 0 이 아니라 빈 집계다", () => {
  const summary = summarizeDeals([]);
  assert.equal(summary.total, 0);
  assert.deepEqual(summary.byCurrency, []);
  assert.deepEqual(summary.byState, []);
});

test("주의 거래는 하드블록 > 중지 > critical > 이슈 순으로 정렬한다", () => {
  const { items } = rankAttention(ROWS);
  assert.equal(items[0].dealId, "TP-2", "하드블록 거래가 1순위가 아니다");
  assert.equal(items[0].reason, "하드 블록 2건");
  assert.equal(items[0].href, "/analysis/TP-2?view=risk");
  assert.equal(items[1].dealId, "TP-3");
  assert.equal(items[1].href, "/analysis/TP-3?view=documents");
});

test("문제 없는 거래는 주의 목록에 넣지 않는다", () => {
  const { items } = rankAttention(ROWS);
  assert.ok(!items.some((i) => i.dealId === "TP-1"), "정상 거래가 주의 목록에 있다");
});

test("서류를 아직 올리지 않은 거래는 불일치 0 을 근거로 쓰지 않는다", () => {
  const { items, total } = rankAttention([
    { ...ROWS[0], documentCount: 0, discrepancyCount: 0, overallScore: null },
  ]);
  assert.deepEqual(items, [], "판정 근거가 없는 거래를 주의로 올렸다");
  assert.equal(total, 0, "근거 없는 거래를 전체 건수에 셌다");
});

/**
 * 잘림을 밝히는 것이 이 랭킹의 계약이다. 화면과 알림 벨은 items.length 가 아니라
 * total 을 건수로 쓴다 — 12건이 걸린 날 둘 다 "5건"이라고 말한 것이 이 테스트의 이유다.
 */
test("상한을 넘으면 전체 건수와 잘린 건수를 함께 알린다", () => {
  const many = Array.from({ length: 12 }, (_, i) => ({
    ...ROWS[1],
    dealId: `TP-B${String(i).padStart(2, "0")}`,
  }));

  const ranked = rankAttention(many);
  assert.equal(ranked.items.length, 5, "기본 상한이 5건이 아니다");
  assert.equal(ranked.total, 12, "전체 건수가 목록 길이로 축소됐다");
  assert.equal(ranked.hidden, 7, "잘린 건수를 알리지 않는다");
});

test("상한에 걸리지 않으면 잘린 건수는 0 이다", () => {
  const ranked = rankAttention(ROWS);
  assert.equal(ranked.total, 2);
  assert.equal(ranked.hidden, 0);
  assert.equal(ranked.items.length, ranked.total, "자르지 않았는데 목록과 건수가 다르다");
});

test("계약통화가 비어 있으면 라벨 없는 금액 줄을 만들지 않는다", () => {
  const summary = summarizeDeals([{ ...ROWS[0], currency: "", amount: 1000 }]);
  assert.deepEqual(summary.byCurrency, [
    { currency: "미상", count: 1, amount: 1000, amountUnknown: 0 },
  ]);
});

test("금액이 없는 거래는 0 으로 더하지 않고 모른다고 센다", () => {
  const summary = summarizeDeals([
    { ...ROWS[0], amount: null },
    { ...ROWS[0], dealId: "TP-1b", amount: 250000 },
  ]);
  const usd = summary.byCurrency.find((c) => c.currency === "USD");
  assert.equal(usd.count, 2);
  assert.equal(usd.amount, 250000, "모르는 금액을 0 으로 더해 합계를 만들었다");
  assert.equal(usd.amountUnknown, 1, "금액을 모르는 건수를 밝히지 않는다");
});
