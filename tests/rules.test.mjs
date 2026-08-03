import assert from "node:assert/strict";
import test from "node:test";

import {
  evaluateCatalog,
  evaluateCondition,
  isEffective,
  scoreProduct,
  stageFit,
} from "../lib/rules/engine.ts";

const input = {
  deal: { direction: "export", tenorDays: 90, currency: "USD", companySize: "small" },
  ctx: { stage: "post_shipment", netExposureUsd: 170000, documentTypes: ["BILL_OF_LADING"] },
};

test("연산자별 평가", () => {
  assert.equal(evaluateCondition({ field: "deal.direction", op: "eq", value: "export" }, input).passed, true);
  assert.equal(evaluateCondition({ field: "deal.tenorDays", op: "lte", value: 730 }, input).passed, true);
  assert.equal(evaluateCondition({ field: "deal.tenorDays", op: "lte", value: 30 }, input).passed, false);
  assert.equal(evaluateCondition({ field: "deal.currency", op: "in", value: ["USD", "EUR"] }, input).passed, true);
  assert.equal(evaluateCondition({ field: "ctx.documentTypes", op: "contains", value: "BILL_OF_LADING" }, input).passed, true);
});

test("값이 없으면 통과시키지 않는다 (금융에서 가장 위험한 기본값)", () => {
  assert.equal(evaluateCondition({ field: "ctx.hasRealDemand", op: "eq", value: true }, input).passed, false);
  assert.equal(evaluateCondition({ field: "ctx.hasRealDemand", op: "exists" }, input).passed, false);
  // 없는 값에 not_in 을 걸어도 통과하면 안 된다
  assert.equal(evaluateCondition({ field: "ctx.nothing", op: "not_in", value: ["KP"] }, input).passed, false);
});

function rule(overrides = {}) {
  return {
    product_id: "TEST", product_name: "테스트상품", provider: "KB", category: "trade_finance",
    stage: "post_shipment", is_illustrative: true, effective_from: "2026-01-01",
    final_authority: "KB 심사", summary: "요약",
    gates: [{ gate_id: "G1", description: "수출일 것", field: "deal.direction", op: "eq", value: "export", required: "수출" }],
    soft_conditions: [], scoring: { risk_reduction: 0.5, cost_efficiency: 0.5 },
    action: { expected_effect: "", cost_note: "", required_documents: [], application_channel: "" },
    ...overrides,
  };
}

test("게이트 실패는 배제 사유가 된다 (불변조건 I2)", () => {
  const { eligible, excluded } = evaluateCatalog([rule()], {
    deal: { direction: "import" }, ctx: {},
  });
  assert.equal(eligible.length, 0);
  assert.equal(excluded.length, 1);
  assert.ok(excluded[0].exclusionReason, "배제 사유가 없다");
  assert.match(excluded[0].exclusionReason, /수출/);
  assert.equal(excluded[0].score, 0, "배제된 후보에 점수가 붙었다");
});

test("유효기간이 지난 상품은 게이트와 무관하게 배제된다", () => {
  const expired = rule({ effective_to: "2026-06-30" });
  assert.equal(isEffective(expired, new Date("2026-07-30")), false);
  const { eligible, excluded } = evaluateCatalog([expired], input, {}, new Date("2026-07-30"));
  assert.equal(eligible.length, 0);
  assert.ok(excluded[0].gates.some((g) => g.gateId === "ELIG.COMMON.EFFECTIVE_PERIOD"));
});

test("거래 단계 적합도가 랭킹을 보정한다", () => {
  assert.equal(stageFit("post_shipment", "post_shipment"), 1);
  assert.equal(stageFit("fx", "post_shipment"), 0.9);
  // 정책자금은 병행 트랙이라 직접 경쟁하지 않는다
  assert.ok(stageFit("policy", "post_shipment") < stageFit("fx", "post_shipment"));
  assert.ok(stageFit("pre_shipment", "post_shipment") < stageFit("policy", "post_shipment"));
});

test("점수 구성이 breakdown 으로 설명된다", () => {
  const { score, breakdown } = scoreProduct(rule(), input, {
    fundingGapDays: 40, coveredRiskScore: 60, dealStage: "post_shipment",
  });
  assert.ok(score > 0 && score <= 100);
  assert.ok("risk_reduction" in breakdown);
  assert.ok("stage_fit" in breakdown, "단계 적합도가 노출되지 않는다");
});

test("사용자 선호가 랭킹을 바꾼다", () => {
  // 지표 값이 서로 달라야 재가중이 의미를 갖는다
  // (모든 지표가 같은 값이면 가중치를 바꿔도 정규화 후 점수가 같은 것이 맞다)
  const r = rule({ scoring: { risk_reduction: 0.5, funding_gap_reduction: 0.5 } });
  const ctx = { fundingGapDays: 9, coveredRiskScore: 90, dealStage: "post_shipment" };

  const balanced = scoreProduct(r, input, { ...ctx, preference: "balanced" }).score;
  const stability = scoreProduct(r, input, { ...ctx, preference: "stability" }).score;

  assert.ok(stability > balanced, "안정성 우선인데 위험감소 비중 상품의 점수가 오르지 않았다");
});

test("가중치를 바꿔도 지표 값이 모두 같으면 점수는 같다", () => {
  const ctx = { fundingGapDays: 54, coveredRiskScore: 60, dealStage: "post_shipment" };
  const a = scoreProduct(rule(), input, { ...ctx, preference: "balanced" }).score;
  const b = scoreProduct(rule(), input, { ...ctx, preference: "stability" }).score;
  assert.equal(a, b);
});

/**
 * 해설의 숫자 검증 — 지어낸 값을 걸러내는 마지막 관문.
 *
 * 이 함수가 무르면 LLM 해설은 "판정 결과를 옮긴 글"이 아니라 "판정 결과처럼 생긴 글"이
 * 된다. 특히 날짜는 연도만 맞아도 통과하던 구멍이 있었다 — 결제 만기가 한 달 밀린
 * 해설이 검증을 통과하는 것은 검증이 없는 것보다 나쁘다.
 */
test("해설 검증은 사실 목록에 없는 수치·날짜를 걸러낸다", async () => {
  const { __verifyNumbersForTest: verify } = await import("../lib/analysis/rationale.ts");

  const facts = [
    { key: "deal", label: "거래", value: "케이뷰티랩 · 수출 · 베트남 · USD 250,000" },
    { key: "payment", label: "결제 조건", value: "LC_USANCE · 2026-12-19" },
    { key: "risk", label: "종합 위험", value: "55.2점 / 100 (medium) · 7축 중 7축 판정 · 0축 보류" },
  ];

  // 사실 그대로 인용 — 통과
  assert.equal(verify("계약금액 USD 250,000, 결제 만기 2026-12-19 입니다.", facts), true);
  assert.equal(verify("종합 위험은 55.2점으로 7축 모두 판정됐습니다.", facts), true);
  // 두 자리 서술은 검사 대상이 아니다 (7축·2~3문장 같은 오탐 방지)
  assert.equal(verify("7개 축 가운데 0축이 보류입니다.", facts), true);

  // 없는 금액 — 탈락
  assert.equal(verify("계약금액은 USD 380,000 입니다.", facts), false);
  // 없는 점수 — 탈락
  assert.equal(verify("종합 위험은 71.4점입니다.", facts), false);

  /*
   * 날짜: 연도만 같고 월·일이 다르다. 연도(2026)는 사실 목록에 있으므로
   * 3자리 규칙만으로는 통과해 버린다 — 이걸 잡는 것이 날짜 검사의 존재 이유다.
   */
  assert.equal(verify("결제 만기는 2026-11-19 입니다.", facts), false);
  assert.equal(verify("결제 만기는 2026-12-18 입니다.", facts), false);
});

/**
 * 차단되지 않은 거래를 차단됐다고 말하는 문단을 잡는다.
 *
 * 실제로 터진 사례다. 하드블록 0건·적격 2건인 수입 거래의 첫 문단이
 * "상품 추천은 잠겨 있습니다 · 수출입 상품 추천팀에 상향 승인"으로 나왔고,
 * 근거로 든 사실은 "적격 2건"이었다. 저장된 거래 5건 중 3건에서 재현됐다.
 *
 * 숫자 검증으로는 절대 못 잡는다 — 그 본문에는 숫자가 하나도 없다.
 * 그래서 별도 가드가 필요하고, 오탐이 나면 정상 해설이 사라지므로
 * 정상 서술이 걸리지 않는 것까지 함께 고정한다.
 */
test("해설 검증은 차단 없는 거래의 '거래 중지' 주장을 잡아낸다", async () => {
  const { __claimsHardBlockForTest: claims } = await import("../lib/analysis/rationale.ts");

  // 실제로 나왔던 문단 — 잡아야 한다
  assert.equal(
    claims(
      "hardblock — 거래 중지 사유",
      "상품 추천은 잠겨 있습니다. 결제·금융 제안은 내부적으로 수출입 상품 추천팀에 상향 승인을 받아야 합니다.",
    ),
    true,
  );
  // 제목에만 있어도 잡는다
  assert.equal(claims("하드 블록(거래 중지)", "제재 명단에 해당합니다."), true);
  assert.equal(claims("준법", "OFAC 제재로 추천 경로가 차단되었습니다."), true);

  /*
   * 오탐 방지 — 낱말이 아니라 구절로 보는 이유다.
   * "보류"는 차단이 아니고, "하향"·"상향"이 붙은 정상 서술이 실제로 존재한다.
   */
  assert.equal(claims("FX 축", "JPY 시계열이 없어 환율 위험 판단이 보류되었습니다."), false);
  assert.equal(claims("거래처", "신용위험지수가 없어 확신도를 하향했습니다."), false);
  assert.equal(claims("금융 후보", "적격 2건입니다. 수입신용장 개설과 결제유예를 검토하세요."), false);
  assert.equal(claims("서류", "선적기일 초과로 개설은행의 하자 수락 여부를 확인하세요."), false);
});
