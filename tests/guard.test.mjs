import assert from "node:assert/strict";
import test from "node:test";

import { findUnsupportedNumbers, sanitize, scanForbidden } from "../lib/llm/guard.ts";

test("단정 표현을 잡는다", () => {
  assert.equal(scanForbidden("이 상품은 승인됩니다.").length, 1);
  assert.equal(scanForbidden("이 거래는 안전합니다.").length, 1);
  assert.equal(scanForbidden("환율이 오를 것입니다.").length, 1);
  assert.equal(scanForbidden("최적 상품입니다.").length, 1);
});

test("부정문은 위반이 아니다", () => {
  assert.equal(scanForbidden("승인 확실성은 단정할 수 없습니다.").length, 0);
  assert.equal(scanForbidden("승인 가능성을 단정할 수 없으며 KB 심사가 필요합니다.").length, 0);
  assert.equal(scanForbidden("환율이 오를 것이라고 말할 수 없습니다.").length, 0);
});

test("치환은 위반 구간만 바꾼다", () => {
  const { text, hits } = sanitize("이 상품은 승인됩니다. 비용은 45만원입니다.");
  assert.equal(hits.length, 1);
  assert.match(text, /KB 심사/);
  assert.match(text, /45만원/);
});

test("도구가 준 수치는 미근거가 아니다", () => {
  const tools = [{ rate: 1433.1, netExposureUsd: 170000 }];
  assert.deepEqual(findUnsupportedNumbers("환율은 1,433.10원, 노출은 170,000달러입니다.", tools), []);
});

test("한국어 수 표기를 전개해 대조한다", () => {
  const tools = [{ detail: "USD 순노출 17만 달러" }];
  assert.deepEqual(findUnsupportedNumbers("순노출은 170,000달러입니다.", tools), []);
});

test("도구에 없는 수치는 잡아낸다", () => {
  const tools = [{ rate: 1433.1 }];
  assert.deepEqual(findUnsupportedNumbers("예상 수익은 98,765,432원입니다.", tools), ["98,765,432"]);
});
