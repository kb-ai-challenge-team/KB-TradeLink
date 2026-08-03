import assert from "node:assert/strict";
import test from "node:test";

import { checkPackage, inferStage } from "../lib/documents/package.ts";

test("거래 단계는 들어 있는 서류가 말해준다", () => {
  assert.equal(inferStage(["CONTRACT"]), "contract");
  assert.equal(inferStage(["CONTRACT", "LETTER_OF_CREDIT"]), "lc_issued");
  assert.equal(inferStage(["CONTRACT", "LETTER_OF_CREDIT", "BILL_OF_LADING"]), "shipped");
  // 선하증권이 없어도 송장이 있으면 선적은 진행된 것으로 본다
  assert.equal(inferStage(["CONTRACT", "COMMERCIAL_INVOICE"]), "shipped");
});

test("계약 체결 단계 — 계약서만 있어도 분석으로 넘어간다", () => {
  // 선적 전에는 상업송장·선하증권이 존재하지 않는다. 4종 고정으로 막으면
  // 정상 거래가 등록조차 되지 않는다.
  const check = checkPackage(["CONTRACT"], "LC_SIGHT");

  assert.equal(check.stage, "contract");
  assert.deepEqual(check.missing, []);
  assert.equal(check.complete, true);
  assert.equal(check.crossCheckReady, false, "교차검증 12종은 아직 온전히 돌 수 없다");
});

test("L/C 거래인데 신용장이 없으면 막는다", () => {
  const check = checkPackage(["CONTRACT", "COMMERCIAL_INVOICE", "BILL_OF_LADING"], "LC_USANCE");

  assert.equal(check.stage, "shipped");
  assert.deepEqual(
    check.missing.map((m) => m.docType),
    ["LETTER_OF_CREDIT"],
  );
  assert.equal(check.complete, false);
  assert.ok(check.missing[0].reason.includes("신용장"));
});

test("L/C 거래가 아니면 신용장을 요구하지 않는다", () => {
  const check = checkPackage(["CONTRACT", "COMMERCIAL_INVOICE", "BILL_OF_LADING"], "OA");

  assert.deepEqual(check.missing, []);
  assert.equal(check.complete, true);
});

test("선적 후 단계에서 송장·선하증권이 없으면 막는다", () => {
  // 선하증권이 들어 있다 = 선적은 끝났다. 그러면 송장도 있어야 대조가 된다.
  const check = checkPackage(["CONTRACT", "LETTER_OF_CREDIT", "BILL_OF_LADING"], "LC_SIGHT");

  assert.deepEqual(
    check.missing.map((m) => m.docType),
    ["COMMERCIAL_INVOICE"],
  );
  assert.equal(check.complete, false);
});

test("네 종류가 다 모이면 교차검증 준비 완료", () => {
  const check = checkPackage(
    ["CONTRACT", "LETTER_OF_CREDIT", "COMMERCIAL_INVOICE", "BILL_OF_LADING"],
    "LC_SIGHT",
  );

  assert.equal(check.complete, true);
  assert.equal(check.crossCheckReady, true);
  // 포장명세서·보험증권은 없어도 막지 않는다
  assert.ok(check.optionalMissing.some((m) => m.docType === "PACKING_LIST"));
});

test("신용장이 있으면 계약서가 없어도 조건을 읽을 수 있다", () => {
  // 신용장에 당사자·금액·선적기일이 다 들어 있다. 계약서 부재로 막을 이유가 없다.
  const check = checkPackage(["LETTER_OF_CREDIT"], "LC_SIGHT");

  assert.deepEqual(check.missing, []);
  assert.equal(check.complete, true);
});

test("결제방식을 못 읽었으면 신용장 유무로 L/C 거래를 판단한다", () => {
  const withLc = checkPackage(["LETTER_OF_CREDIT", "COMMERCIAL_INVOICE", "BILL_OF_LADING"], undefined);
  assert.deepEqual(withLc.missing, [], "신용장이 이미 있으니 누락이 없다");

  const withoutLc = checkPackage(["CONTRACT", "COMMERCIAL_INVOICE", "BILL_OF_LADING"], undefined);
  assert.deepEqual(withoutLc.missing, [], "L/C 거래라는 근거가 없으면 신용장을 요구하지 않는다");
});

test("분류하지 못한 파일은 그대로 보고한다", () => {
  const check = checkPackage(["CONTRACT"], "OA", ["표지.pdf", "메모.png"]);
  assert.deepEqual(check.unclassified, ["표지.pdf", "메모.png"]);
  assert.equal(check.complete, true, "분류 실패가 진행을 막지는 않는다");
});
