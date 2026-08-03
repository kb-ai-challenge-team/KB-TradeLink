import assert from "node:assert/strict";
import test from "node:test";

import { mergeTimelines } from "../lib/timeline/merge.ts";

const A = {
  dealId: "TP-1",
  companyName: "가나무역",
  items: [
    { itemId: "ship", label: "선적", daysRemaining: 12, dateLabel: "09.18", status: "upcoming" },
    { itemId: "pay", label: "결제", daysRemaining: 3, dateLabel: "09.09", status: "urgent" },
  ],
};
const B = {
  dealId: "TP-2",
  companyName: "다라상사",
  items: [
    { itemId: "lc", label: "L/C 만기", daysRemaining: 5, dateLabel: "09.11", status: "active" },
  ],
};

test("여러 거래의 기한을 D-day 오름차순으로 병합한다", () => {
  const merged = mergeTimelines([A, B]);
  assert.deepEqual(
    merged.map((i) => i.itemId),
    ["pay", "lc", "ship"],
  );
});

test("항목마다 거래를 식별할 수 있어야 한다", () => {
  const merged = mergeTimelines([A, B]);
  assert.equal(merged[0].dealId, "TP-1");
  assert.equal(merged[0].companyName, "가나무역");
  assert.equal(merged[1].dealId, "TP-2");
});

test("키는 거래를 가로질러 유일하다", () => {
  const same = { ...B, items: [{ ...A.items[0] }] };
  const merged = mergeTimelines([A, same]);
  const keys = merged.map((i) => i.key);
  assert.equal(new Set(keys).size, keys.length, "키가 충돌한다");
});

test("지난 기한은 기본적으로 제외한다", () => {
  const past = {
    dealId: "TP-9",
    companyName: "지난거래",
    items: [{ itemId: "old", label: "지남", daysRemaining: -4, dateLabel: "07.01", status: "passed" }],
  };
  assert.equal(mergeTimelines([past]).length, 0);
  assert.equal(mergeTimelines([past], { includePassed: true }).length, 1);
});

test("빈 입력은 빈 배열이다", () => {
  assert.deepEqual(mergeTimelines([]), []);
});
