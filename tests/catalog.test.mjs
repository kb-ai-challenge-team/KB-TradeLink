import assert from "node:assert/strict";
import test from "node:test";

import { ruleToCatalogProduct } from "../lib/catalog/from-rules.ts";

const rule = {
  product_id: "KSURE_ST_EXPORT_INS",
  product_name: "단기수출보험(선적후)",
  provider: "한국무역보험공사",
  category: "insurance",
  stage: "post_shipment",
  is_illustrative: true,
  effective_from: "2026-01-01",
  effective_to: null,
  final_authority: "K-SURE 인수심사",
  summary: "수입자의 신용위험으로 대금을 회수하지 못할 가능성을 보완합니다.",
  gates: [
    { gate_id: "G1", description: "수출 거래일 것", field: "deal.direction", op: "eq", value: "export", required: "수출" },
    { gate_id: "G2", description: "결제기간 2년 이내", field: "deal.tenorDays", op: "lte", value: 730, required: "730일 이내" },
    { gate_id: "G3", description: "인수제한 국가 제외", field: "deal.destinationCountry", op: "not_in", value: ["KP", "IR"] },
  ],
  soft_conditions: [
    { condition_id: "S1", description: "수입자 신용조사 결과", field: "ctx.grade", op: "exists", unmet_message: "수입자 신용조사가 필요합니다" },
  ],
  scoring: { risk_reduction: 0.45 },
  action: {
    expected_effect: "미회수 위험 방어",
    cost_note: "보험료는 국가·신용등급에 따라 산정됩니다",
    required_documents: ["수출계약서", "상업송장"],
    application_channel: "K-SURE 온라인",
    deadline_rule: "선적일로부터 30일 이내 청약",
  },
};

test("게이트의 조건이 본문에 자연어로 남는다", () => {
  const p = ruleToCatalogProduct(rule);
  assert.match(p.body_text, /결제기간 2년 이내/);
  assert.match(p.body_text, /730일 이내/);
  assert.match(p.body_text, /수출 거래일 것/);
});

test("required 가 없는 게이트는 연산자를 붙여 렌더링한다", () => {
  // g.required 가 없으면 이제 value 단독이 아니라 op 를 반영한 문구가 붙는다
  // (not_in → "... 제외"). value 만 찍던 이전 렌더링(g.required 없이
  // "KP · IR"로만 끝남)과 구분하기 위해 접미사까지 정확히 단언한다.
  const p = ruleToCatalogProduct(rule);
  assert.match(p.body_text, /인수제한 국가 제외/);
  assert.match(p.body_text, /KP · IR 제외/);
});

test("required 가 없는 게이트는 연산자별로 다르게 렌더링된다", () => {
  const opGates = {
    ...rule,
    gates: [
      { gate_id: "A", description: "최소 계약금액", field: "deal.amount", op: "gte", value: 100000 },
      { gate_id: "B", description: "결제기간 상한", field: "deal.tenorDays", op: "lte", value: 730 },
      { gate_id: "C", description: "최소 초과금액", field: "deal.amount", op: "gt", value: 0 },
      { gate_id: "D", description: "결제기간 미만", field: "deal.tenorDays", op: "lt", value: 365 },
      { gate_id: "E", description: "허용 통화", field: "deal.currency", op: "in", value: ["USD", "EUR"] },
      { gate_id: "F", description: "인수제한 국가", field: "deal.destinationCountry", op: "not_in", value: ["KP", "IR"] },
      { gate_id: "G", description: "거래 방향", field: "deal.direction", op: "eq", value: "export" },
      { gate_id: "H", description: "거래 방향 배제", field: "deal.direction", op: "ne", value: "export" },
      { gate_id: "I", description: "신용조사 결과", field: "ctx.grade", op: "exists" },
      { gate_id: "J", description: "필요 서류", field: "deal.documentTypes", op: "contains", value: "BILL_OF_LADING" },
    ],
  };
  const p = ruleToCatalogProduct(opGates);
  assert.match(p.body_text, /최소 계약금액: 100000 이상/);
  assert.match(p.body_text, /결제기간 상한: 730 이하/);
  assert.match(p.body_text, /최소 초과금액: 0 초과/);
  assert.match(p.body_text, /결제기간 미만: 365 미만/);
  assert.match(p.body_text, /허용 통화: USD · EUR 중 하나/);
  assert.match(p.body_text, /인수제한 국가: KP · IR 제외/);
  assert.match(p.body_text, /거래 방향: export$/m);
  assert.match(p.body_text, /거래 방향 배제: export 아님/);
  assert.match(p.body_text, /신용조사 결과: 확인 필요/);
  assert.match(p.body_text, /필요 서류: BILL_OF_LADING 포함/);
});

test("소프트 조건도 본문에 남는다", () => {
  const p = ruleToCatalogProduct(rule);
  assert.match(p.body_text, /수입자 신용조사가 필요합니다/);
});

test("요약과 신청 정보가 본문에 포함된다", () => {
  const p = ruleToCatalogProduct(rule);
  assert.match(p.body_text, /대금을 회수하지 못할 가능성/);
  assert.match(p.body_text, /K-SURE 온라인/);
  assert.match(p.body_text, /선적일로부터 30일 이내 청약/);
});

test("메타 필드가 그대로 옮겨진다", () => {
  const p = ruleToCatalogProduct(rule);
  assert.equal(p.product_id, "KSURE_ST_EXPORT_INS");
  assert.equal(p.category, "insurance");
  assert.equal(p.effective_from, "2026-01-01");
  assert.equal(p.effective_to, null);
  assert.equal(p.source_url, null);
  assert.deepEqual(p.action_meta.required_documents, ["수출계약서", "상업송장"]);
});

test("게이트가 없어도 본문이 만들어진다", () => {
  const p = ruleToCatalogProduct({ ...rule, gates: [], soft_conditions: [] });
  assert.match(p.body_text, /단기수출보험/);
  assert.doesNotMatch(p.body_text, /\[적격 조건\]/);
});

import { buildProductQuery } from "../lib/rag/product-query.ts";

const baseFacts = {
  direction: "export",
  currency: "USD",
  amount: 500000,
  tenorDays: 90,
  paymentMethod: "LC_USANCE",
  destinationCountry: "VN",
  companySize: "small",
  expectedPaymentDate: "2026-11-01",
  netExposureUsd: 500000,
  stage: "post_shipment",
  documentTypes: ["BILL_OF_LADING"],
  criticalDiscrepancyCount: 0,
  fundingGapDays: 60,
};

test("질의에 거래 방향과 단계가 들어간다", () => {
  const q = buildProductQuery(baseFacts);
  assert.match(q, /수출/);
  assert.match(q, /선적 후/);
});

test("자금 공백이 있으면 조달 의도가 질의에 실린다", () => {
  const q = buildProductQuery(baseFacts);
  assert.match(q, /자금/);
});

test("자금 공백이 없으면 조달 의도가 빠진다", () => {
  const q = buildProductQuery({ ...baseFacts, fundingGapDays: 0 });
  assert.doesNotMatch(q, /자금 공백/);
});

test("원화 거래에는 환위험 의도를 넣지 않는다", () => {
  const q = buildProductQuery({ ...baseFacts, currency: "KRW", netExposureUsd: 0 });
  assert.doesNotMatch(q, /환위험/);
});

test("중소기업이면 정책자금 의도가 실린다", () => {
  const q = buildProductQuery(baseFacts);
  assert.match(q, /중소기업/);
  const large = buildProductQuery({ ...baseFacts, companySize: "large" });
  assert.doesNotMatch(large, /중소기업/);
});

test("수입 거래는 수입으로 표현된다", () => {
  const q = buildProductQuery({ ...baseFacts, direction: "import", stage: "import" });
  assert.match(q, /수입/);
  assert.doesNotMatch(q, /^수출/);
});

import { validateCatalog } from "../lib/catalog/validate.ts";

function product(overrides = {}) {
  return {
    product_id: "KB_TEST",
    product_name: "테스트상품",
    provider: "KB국민은행",
    category: "trade_finance",
    stage: "post_shipment",
    source_url: "https://obiz.kbstar.com/quics?page=C101674",
    body_text:
      "테스트상품 (KB국민은행)\n\n수출 거래의 자금 공백을 메웁니다.\n\n" +
      "[적격 조건]\n- 수출 거래일 것: 수출\n- 결제방식: L/C · D/A · D/P\n\n" +
      "[신청]\n- 기대효과: 자금 공백 축소\n- 비용: 공개 자료 미명시 — 심사 시 결정\n" +
      "- 신청채널: KB 영업점\n- 최종권한: KB 여신심사",
    action_meta: {},
    is_illustrative: true,
    final_authority: "KB 여신심사",
    effective_from: "2026-01-01",
    effective_to: null,
    ...overrides,
  };
}

test("정상 상품은 이슈가 없다", () => {
  assert.deepEqual(validateCatalog([product()], "collected"), []);
});

test("collected 모드는 source_url 을 요구한다", () => {
  const issues = validateCatalog([product({ source_url: null })], "collected");
  assert.equal(issues.length, 1);
  assert.equal(issues[0].field, "source_url");
});

test("merged 모드는 source_url 이 없어도 통과한다 (YAML 이전분)", () => {
  assert.deepEqual(validateCatalog([product({ source_url: null })], "merged"), []);
});

test("body_text 가 150자 미만이면 막는다", () => {
  const issues = validateCatalog([product({ body_text: "짧다" })], "collected");
  assert.ok(issues.some((i) => i.field === "body_text"));
});

test("적격 조건 절이 없으면 막는다", () => {
  const body = "상품명 (KB국민은행)\n\n" + "설명 ".repeat(60) + "\n\n[신청]\n- 최종권한: KB";
  const issues = validateCatalog([product({ body_text: body })], "collected");
  assert.ok(issues.some((i) => i.message.includes("적격 조건")));
});

test("product_id 중복을 잡는다", () => {
  const issues = validateCatalog([product(), product()], "collected");
  assert.ok(issues.some((i) => i.field === "product_id"));
});

test("CHECK 제약 밖의 category 를 잡는다", () => {
  const issues = validateCatalog([product({ category: "무역금융" })], "collected");
  assert.ok(issues.some((i) => i.field === "category"));
});

test("CHECK 제약 밖의 stage 를 잡는다", () => {
  const issues = validateCatalog([product({ stage: "선적후" })], "collected");
  assert.ok(issues.some((i) => i.field === "stage"));
});

test("effective_from 이 미래면 막는다", () => {
  const issues = validateCatalog([product({ effective_from: "2099-01-01" })], "collected");
  assert.ok(issues.some((i) => i.field === "effective_from"));
});

test("effective_from 누락을 잡는다", () => {
  const issues = validateCatalog([product({ effective_from: "" })], "collected");
  assert.ok(issues.some((i) => i.field === "effective_from"));
});

test("final_authority 누락을 잡는다", () => {
  const issues = validateCatalog([product({ final_authority: "" })], "collected");
  assert.ok(issues.some((i) => i.field === "final_authority"));
});

test("effective_from 이 오늘이면 통과하고 내일이면 막는다 (UTC 기준)", () => {
  const today = new Date("2026-06-15T00:00:00Z");
  assert.deepEqual(
    validateCatalog([product({ effective_from: "2026-06-15" })], "collected", today),
    [],
  );
  const issues = validateCatalog([product({ effective_from: "2026-06-16" })], "collected", today);
  assert.ok(issues.some((i) => i.field === "effective_from"));
});
