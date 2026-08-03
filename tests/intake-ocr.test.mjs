import assert from "node:assert/strict";
import test from "node:test";

import { normalizeIntake, REQUIRED_INTAKE_FIELDS } from "../lib/documents/intake-ocr.ts";

const META = {
  source: "ocr",
  model: "test",
  pageCount: 1,
  readPages: 1,
  documentType: "수출계약서",
};

/** 모델이 뱉는 원시 필드 하나 */
function raw(name, value, confidence = 0.95, quote = "") {
  return { name, value, quote: quote || value, confidence };
}

test("계약서에 적힌 표기 그대로 들어와도 폼 값으로 정규화된다", () => {
  const result = normalizeIntake(
    [
      raw("companyName", "HANSOL PRECISION IND. CO., LTD."),
      raw("direction", "Export"),
      raw("country", "Vietnam"),
      raw("counterpartyName", "SAIGON EV PARTS JSC"),
      raw("currency", "US$"),
      raw("amount", "USD 780,000.00"),
      raw("paymentMethod", "IRREVOCABLE L/C AT SIGHT"),
      raw("shipDate", "2026-11-20"),
      raw("hsCode", "8507.90"),
    ],
    META,
  );

  assert.equal(result.fields.currency.value, "USD");
  assert.equal(result.fields.amount.value, "780000");
  assert.equal(result.fields.paymentMethod.value, "LC_SIGHT");
  assert.equal(result.fields.shipDate.value, "2026-11-20");
  assert.equal(result.fields.hsCode.value, "850790");
  assert.equal(result.fields.direction.value, "export");
  // 원문 표기는 보존한다 — 사용자가 무엇을 보고 채웠는지 확인할 수 있어야 한다
  assert.equal(result.fields.amount.raw, "USD 780,000.00");
  assert.deepEqual(result.missing, []);
  assert.equal(result.ready, true, "필수값이 모두 잡히면 확인 없이 그대로 쓸 수 있다");
});

test("필수값이 비면 그대로 쓸 수 없다고 표시한다", () => {
  const result = normalizeIntake([raw("companyName", "케이뷰티랩"), raw("country", "베트남")], META);

  assert.deepEqual(result.missing, ["currency", "amount"]);
  assert.equal(result.ready, false);
  // 방향은 못 읽어도 수출로 두되 확인 대상으로 남는다
  assert.equal(result.fields.direction.value, "export");
  assert.ok(result.lowConfidence.includes("direction"));
});

test("필수값의 판독 신뢰도가 낮으면 멈춘다 — 선택값은 막지 않는다", () => {
  const base = [
    raw("companyName", "케이뷰티랩"),
    raw("direction", "수출"),
    raw("country", "베트남"),
    raw("currency", "USD"),
  ];

  const shaky = normalizeIntake([...base, raw("amount", "480,000", 0.4)], META);
  assert.equal(shaky.ready, false);
  assert.ok(shaky.lowConfidence.includes("amount"));

  const optionalShaky = normalizeIntake(
    [...base, raw("amount", "480,000"), raw("hsCode", "3304.99", 0.3)],
    META,
  );
  assert.equal(optionalShaky.ready, true, "선택값의 낮은 신뢰도까지 확인 대상으로 삼으면 아무것도 못 넘긴다");
  assert.ok(optionalShaky.lowConfidence.includes("hsCode"));
});

test("결제일이 선적일보다 빠르면 확인 대상으로 내린다", () => {
  // 계약서에는 결제만기 말고도 날짜가 여럿 있다. 모델이 L/C 개설기한을 결제일로 집으면
  // 값 자체는 멀쩡해 보이지만 현금흐름이 뒤집힌다.
  const result = normalizeIntake(
    [
      raw("companyName", "HANSOL PRECISION IND. CO., LTD."),
      raw("direction", "Export"),
      raw("country", "Vietnam"),
      raw("currency", "USD"),
      raw("amount", "780,000.00"),
      raw("shipDate", "2026-11-20"),
      raw("paymentDate", "2026-09-15"), // L/C 개설기한을 잘못 집은 경우
    ],
    META,
  );

  assert.deepEqual(result.missing, [], "필수값은 다 잡혔지만");
  assert.equal(result.ready, false, "날짜가 뒤집혔으므로 확인 없이 쓸 수 없다");
  assert.ok(result.fields.paymentDate.confidence <= 0.4);
  assert.ok(result.warnings.some((w) => w.includes("선적일")));

  // 정상 순서면 그대로 진행한다
  const ok = normalizeIntake(
    [
      raw("companyName", "HANSOL PRECISION IND. CO., LTD."),
      raw("country", "Vietnam"),
      raw("currency", "USD"),
      raw("amount", "780,000.00"),
      raw("shipDate", "2026-11-20"),
      raw("paymentDate", "2027-02-18"),
    ],
    META,
  );
  assert.equal(ok.ready, true);
});

test("해석하지 못한 값은 채우지 않고 경고로 남긴다", () => {
  const result = normalizeIntake(
    [
      raw("companyName", "케이뷰티랩"),
      raw("country", "베트남"),
      raw("currency", "미정"),
      raw("amount", "협의"),
      raw("shipDate", "선적일 미정"),
    ],
    META,
  );

  assert.equal(result.fields.currency, undefined);
  assert.equal(result.fields.amount, undefined);
  assert.equal(result.fields.shipDate, undefined);
  assert.equal(result.warnings.length, 3, "버린 값은 전부 사용자에게 알린다");
  assert.ok(result.warnings.every((w) => w.includes("해석하지 못해")));
});

test("무역서류의 날짜 표기 — 형식이 통일돼 있지 않다", () => {
  const cases = [
    ["2026-11-20", "2026-11-20", 1],
    ["2026.11.20", "2026-11-20", 1],
    ["2026년 11월 20일", "2026-11-20", 1],
    ["20 NOV 2026", "2026-11-20", 1],
    ["NOV 20, 2026", "2026-11-20", 1],
    ["20/11/2026", "2026-11-20", 1], // 20 > 12 이므로 DD/MM 확정
    ["11/20/2026", "2026-11-20", 1], // 20 > 12 이므로 MM/DD 확정
  ];

  for (const [input, expected] of cases) {
    const result = normalizeIntake([raw("shipDate", input)], META);
    assert.equal(result.fields.shipDate?.value, expected, `${input} → ${expected}`);
  }

  // 둘 다 12 이하면 DD/MM 과 MM/DD 를 가릴 수 없다 → 값은 넣되 확인을 받는다
  const ambiguous = normalizeIntake([raw("shipDate", "03/04/2026")], META);
  assert.equal(ambiguous.fields.shipDate.value, "2026-04-03");
  assert.ok(ambiguous.fields.shipDate.confidence < 0.75);
  assert.ok(ambiguous.fields.shipDate.note?.includes("DD/MM"));

  // 존재하지 않는 날짜는 롤오버시키지 않고 버린다
  const invalid = normalizeIntake([raw("shipDate", "2026-02-31")], META);
  assert.equal(invalid.fields.shipDate, undefined);
});

test("결제 문구 → 상품 규칙이 쓰는 enum", () => {
  const cases = [
    ["Usance L/C 90 days", "LC_USANCE"],
    ["IRREVOCABLE L/C AT SIGHT", "LC_SIGHT"],
    ["기한부 신용장 (120일)", "LC_USANCE"],
    ["D/A 60 days after sight", "DA"],
    ["D/P at sight", "DP"],
    ["T/T in advance 30%", "TT_ADVANCE"],
    ["Open Account 60 days", "OA"],
    ["T/T remittance", "OA"],
  ];

  for (const [input, expected] of cases) {
    const result = normalizeIntake([raw("paymentMethod", input)], META);
    assert.equal(result.fields.paymentMethod?.value, expected, `${input} → ${expected}`);
  }

  // 조건 없이 "L/C" 만 적힌 계약서는 기한부/일람불을 가릴 수 없다
  const bare = normalizeIntake([raw("paymentMethod", "By L/C")], META);
  assert.equal(bare.fields.paymentMethod.value, "LC_SIGHT");
  assert.ok(bare.fields.paymentMethod.confidence < 0.75);
});

test("국가를 ISO 로 해석하지 못하면 값은 두되 확인을 받는다", () => {
  const address = normalizeIntake(
    [raw("country", "88 Nguyen Hue, District 1, Ho Chi Minh City, Vietnam")],
    META,
  );
  assert.equal(address.fields.country.value, "Vietnam", "주소에서 국가만 분리한다");

  const unknown = normalizeIntake([raw("country", "제3국")], META);
  assert.equal(unknown.fields.country.value, "제3국");
  assert.ok(unknown.fields.country.confidence < 0.75);
});

test("등록에 반드시 필요한 값의 정의는 한 곳에 있다", () => {
  assert.deepEqual(REQUIRED_INTAKE_FIELDS, ["companyName", "country", "currency", "amount"]);
});

test("결제만기일이 없으면 결제조건에서 도출하고 가정을 남긴다", () => {
  const usance = normalizeIntake(
    [raw("shipDate", "2026-11-20"), raw("paymentMethod", "IRREVOCABLE L/C AT 90 DAYS AFTER B/L DATE")],
    META,
  );
  assert.equal(usance.fields.paymentDate.value, "2027-02-18", "선적일 + 90일");
  assert.match(usance.fields.paymentDate.note, /결제조건에서 도출/);
  assert.ok(
    usance.warnings.some((w) => w.includes("결제조건에서 도출")),
    "가정을 사용자에게 알리지 않았다",
  );

  // 일람불은 기간 문구가 없다 — 제시기간 뒤에 결제되는 것으로 본다
  const sight = normalizeIntake(
    [raw("shipDate", "2026-11-20"), raw("paymentMethod", "IRREVOCABLE L/C AT SIGHT")],
    META,
  );
  assert.equal(sight.fields.paymentDate.value, "2026-12-11");
  assert.match(sight.fields.paymentDate.note, /일람불/);
});

test("도출할 수 없는 결제조건은 비워 둔다 — 지어내지 않는다", () => {
  // 선불은 선적 이후가 아니다. 며칠 전인지는 문구로 알 수 없다.
  const advance = normalizeIntake(
    [raw("shipDate", "2026-11-20"), raw("paymentMethod", "T/T IN ADVANCE")],
    META,
  );
  assert.equal(advance.fields.paymentDate, undefined);

  // 기간도 일람불 표시도 없는 문구
  const bare = normalizeIntake(
    [raw("shipDate", "2026-11-20"), raw("paymentMethod", "By L/C")],
    META,
  );
  assert.equal(bare.fields.paymentDate, undefined);

  // 선적일이 없으면 기산할 곳이 없다
  const noShip = normalizeIntake([raw("paymentMethod", "O/A 60 DAYS AFTER B/L DATE")], META);
  assert.equal(noShip.fields.paymentDate, undefined);
});

test("문서에 결제만기일이 적혀 있으면 도출하지 않고 그 값을 쓴다", () => {
  const result = normalizeIntake(
    [
      raw("shipDate", "2026-11-20"),
      raw("paymentMethod", "IRREVOCABLE L/C AT 90 DAYS AFTER B/L DATE"),
      raw("paymentDate", "2027-01-15"),
    ],
    META,
  );
  assert.equal(result.fields.paymentDate.value, "2027-01-15");
  assert.equal(result.fields.paymentDate.note, undefined);
});
