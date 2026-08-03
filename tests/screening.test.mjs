import assert from "node:assert/strict";
import test from "node:test";

import { validateScreening } from "../lib/screening/validate.ts";

function pack(overrides = {}) {
  return {
    category: "trade_finance",
    dealContext: "수출 · 선적 후 · USD 500,000 · 만기 900일",
    items: [
      {
        key: "P1",
        productId: "KB_TEST",
        productName: "테스트상품",
        provider: "KB국민은행",
        bodyText: "[적격 조건]\n- 결제기간 2년 이내: 730일 이내",
        sourceUrl: "https://example.com/p1",
        effectiveFrom: "2026-01-01",
        effectiveTo: null,
      },
    ],
    ...overrides,
  };
}

const today = new Date("2026-06-15T00:00:00Z");

function raw(overrides = {}) {
  return {
    productKey: "P1",
    verdict: "excluded",
    constraints: [
      { requirement: "결제기간 2년 이내", dealValue: "900일", met: false, citeKey: "P1" },
    ],
    abstainReason: null,
    fitNotes: [],
    ...overrides,
  };
}

test("근거 있는 배제는 그대로 통과한다", () => {
  const out = validateScreening({ verdicts: [raw()] }, pack(), today);
  assert.equal(out.length, 1);
  assert.equal(out[0].verdict, "excluded");
  assert.equal(out[0].productId, "KB_TEST");
  assert.equal(out[0].constraints[0].dealValue, "900일");
  assert.ok(out[0].exclusionReason, "배제면 사유가 반드시 있어야 한다");
});

test("팩에 없는 productKey 는 판정 전체를 폐기한다", () => {
  const out = validateScreening({ verdicts: [raw({ productKey: "ZZZ" })] }, pack(), today);
  assert.equal(out.length, 0);
});

test("팩에 없는 citeKey 를 든 constraint 는 폐기된다", () => {
  const out = validateScreening(
    { verdicts: [raw({ constraints: [{ requirement: "x", dealValue: "y", met: false, citeKey: "NOPE" }] })] },
    pack(),
    today,
  );
  assert.equal(out[0].verdict, "abstain");
});

test("excluded 인데 met:false 가 없으면 abstain 으로 강등한다", () => {
  const out = validateScreening(
    { verdicts: [raw({ constraints: [{ requirement: "x", dealValue: "y", met: true, citeKey: "P1" }] })] },
    pack(),
    today,
  );
  assert.equal(out[0].verdict, "abstain");
});

test("eligible 인데 인용 constraint 가 0개면 abstain 으로 강등한다", () => {
  const out = validateScreening(
    { verdicts: [raw({ verdict: "eligible", constraints: [] })] },
    pack(),
    today,
  );
  assert.equal(out[0].verdict, "abstain");
});

test("eligible 인데 met:false 가 섞여 있으면 excluded 로 바꾼다", () => {
  const out = validateScreening(
    {
      verdicts: [
        raw({
          verdict: "eligible",
          constraints: [
            { requirement: "a", dealValue: "1", met: true, citeKey: "P1" },
            { requirement: "b", dealValue: "2", met: false, citeKey: "P1" },
          ],
        }),
      ],
    },
    pack(),
    today,
  );
  assert.equal(out[0].verdict, "excluded");
});

test("만료된 상품은 모델 판정과 무관하게 배제한다", () => {
  const expired = pack();
  expired.items[0].effectiveTo = "2020-12-31";
  const out = validateScreening(
    { verdicts: [raw({ verdict: "eligible", constraints: [{ requirement: "a", dealValue: "1", met: true, citeKey: "P1" }] })] },
    expired,
    today,
  );
  assert.equal(out[0].verdict, "excluded");
  assert.ok(out[0].constraints.some((c) => c.requirement.includes("유효기간")));
});

test("아직 시작 안 된 상품도 배제한다", () => {
  const future = pack();
  future.items[0].effectiveFrom = "2099-01-01";
  const out = validateScreening(
    { verdicts: [raw({ verdict: "eligible", constraints: [{ requirement: "a", dealValue: "1", met: true, citeKey: "P1" }] })] },
    future,
    today,
  );
  assert.equal(out[0].verdict, "excluded");
});

test("모델이 스스로 보류하면 제약을 보지 않는다", () => {
  const out = validateScreening(
    { verdicts: [raw({ verdict: "abstain", abstainReason: "조건을 찾지 못했습니다" })] },
    pack(),
    today,
  );
  assert.equal(out[0].verdict, "abstain");
  assert.match(out[0].abstainReason, /찾지 못했/);
});

test("빈 입력은 빈 배열을 돌려준다", () => {
  assert.deepEqual(validateScreening({ verdicts: [] }, pack(), today), []);
  assert.deepEqual(validateScreening({}, pack(), today), []);
});

test("같은 상품에 대한 중복 판정은 첫 것만 남긴다", () => {
  const out = validateScreening({ verdicts: [raw(), raw({ verdict: "eligible" })] }, pack(), today);
  assert.equal(out.length, 1);
});

// ---------------------------------------------------------------------------
// runScreener — 주입된 가짜 ModelCaller 로 검증기를 실제로 거치는지 확인한다.
// 실제 OpenAI 는 절대 부르지 않는다.
// ---------------------------------------------------------------------------

test("runScreener 는 검증기를 실제로 거친다 — 팩에 없는 productKey 는 빈 배열로 나온다", async () => {
  const { runScreener } = await import("../lib/screening/screener.ts");

  const fakeCaller = async () =>
    JSON.stringify({
      verdicts: [
        {
          productKey: "ZZZ", // 팩에 없는 key
          verdict: "eligible",
          constraints: [
            { requirement: "x", dealValue: "y", met: true, citeKey: "ZZZ" },
          ],
          abstainReason: null,
          fitNotes: [],
        },
      ],
    });

  const out = await runScreener(pack(), fakeCaller);
  assert.deepEqual(out, []);
});

test("runScreener — 근거 없는 eligible 은 abstain 으로 강등돼 나온다", async () => {
  const { runScreener } = await import("../lib/screening/screener.ts");

  const fakeCaller = async () =>
    JSON.stringify({
      verdicts: [
        {
          productKey: "P1",
          verdict: "eligible",
          constraints: [], // 근거 없는 eligible
          abstainReason: null,
          fitNotes: [],
        },
      ],
    });

  const out = await runScreener(pack(), fakeCaller);
  assert.equal(out.length, 1);
  assert.equal(out[0].verdict, "abstain");
});

test("runScreener — 빈 팩이면 caller 를 호출하지 않는다", async () => {
  const { runScreener } = await import("../lib/screening/screener.ts");

  let callCount = 0;
  const fakeCaller = async () => {
    callCount += 1;
    return JSON.stringify({ verdicts: [] });
  };

  const out = await runScreener(pack({ items: [] }), fakeCaller);
  assert.deepEqual(out, []);
  assert.equal(callCount, 0);
});

test("runScreener — 근거 있는 판정은 검증을 통과해 그대로 나온다", async () => {
  const { runScreener } = await import("../lib/screening/screener.ts");

  const fakeCaller = async (args) => {
    assert.match(args.instructions, /스크리너/);
    assert.match(args.input, /P1/);
    assert.equal(args.schemaName, "screening_trade_finance");
    return JSON.stringify({
      verdicts: [
        {
          productKey: "P1",
          verdict: "excluded",
          constraints: [
            { requirement: "결제기간 2년 이내", dealValue: "900일", met: false, citeKey: "P1" },
          ],
          abstainReason: null,
          fitNotes: [],
        },
      ],
    });
  };

  const out = await runScreener(pack(), fakeCaller);
  assert.equal(out.length, 1);
  assert.equal(out[0].verdict, "excluded");
  assert.equal(out[0].productId, "KB_TEST");
});

// ---------------------------------------------------------------------------
// buildScreeningPacks — 카테고리별로 나누고 key 를 부여하는지 확인한다.
// ---------------------------------------------------------------------------

test("buildScreeningPacks 는 카테고리별로 팩을 나누고 빈 카테고리는 만들지 않는다", async () => {
  const { buildScreeningPacks } = await import("../lib/screening/pack.ts");

  const products = [
    {
      productId: "A1",
      productName: "무역보험A",
      provider: "한국무역보험공사",
      category: "insurance",
      stage: "post_shipment",
      sourceUrl: null,
      bodyText: "보험 원문 A",
      actionMeta: {},
      isIllustrative: false,
      finalAuthority: "issuer",
      effectiveFrom: "2026-01-01",
      effectiveTo: null,
      score: 0.9,
      matchedBy: "both",
    },
    {
      productId: "T1",
      productName: "무역금융T",
      provider: "KB국민은행",
      category: "trade_finance",
      stage: "post_shipment",
      sourceUrl: null,
      bodyText: "무역금융 원문 T",
      actionMeta: {},
      isIllustrative: false,
      finalAuthority: "issuer",
      effectiveFrom: "2026-01-01",
      effectiveTo: null,
      score: 0.8,
      matchedBy: "text",
    },
    {
      productId: "T2",
      productName: "무역금융T2",
      provider: "KB국민은행",
      category: "trade_finance",
      stage: "post_shipment",
      sourceUrl: null,
      bodyText: "무역금융 원문 T2",
      actionMeta: {},
      isIllustrative: false,
      finalAuthority: "issuer",
      effectiveFrom: "2026-01-01",
      effectiveTo: null,
      score: 0.7,
      matchedBy: "vector",
    },
  ];

  const facts = {
    direction: "export",
    currency: "USD",
    amount: 500000,
    tenorDays: 90,
    paymentMethod: "OA",
    destinationCountry: "US",
    companySize: "small",
    expectedPaymentDate: "2026-11-01",
    netExposureUsd: 500000,
    stage: "post_shipment",
    documentTypes: ["BILL_OF_LADING"],
    criticalDiscrepancyCount: 0,
    fundingGapDays: 30,
  };

  const packs = buildScreeningPacks(products, facts);

  assert.equal(packs.length, 2, "insurance, trade_finance 만 팩이 생겨야 한다");
  assert.ok(!packs.some((p) => p.category === "guarantee"), "리콜되지 않은 카테고리는 팩이 없다");

  const tf = packs.find((p) => p.category === "trade_finance");
  assert.equal(tf.items.length, 2);
  assert.equal(tf.items[0].key, "P1");
  assert.equal(tf.items[1].key, "P2");
  assert.equal(tf.items[0].bodyText, "무역금융 원문 T");

  const ins = packs.find((p) => p.category === "insurance");
  assert.equal(ins.items.length, 1);
  assert.equal(ins.items[0].key, "P1", "key 는 팩 안에서만 유일하면 된다");
});

test("buildScreeningPacks — 미확인 값은 0 이나 빈 문자열이 아니라 '미확인'으로 나온다", async () => {
  const { buildScreeningPacks } = await import("../lib/screening/pack.ts");

  const products = [
    {
      productId: "A1",
      productName: "무역보험A",
      provider: "한국무역보험공사",
      category: "insurance",
      stage: "pre_shipment",
      sourceUrl: null,
      bodyText: "보험 원문 A",
      actionMeta: {},
      isIllustrative: false,
      finalAuthority: "issuer",
      effectiveFrom: "2026-01-01",
      effectiveTo: null,
      score: 0.9,
      matchedBy: "both",
    },
  ];

  const facts = {
    direction: "export",
    currency: "USD",
    amount: 500000,
    tenorDays: 0, // 미확인
    paymentMethod: "", // 미확인
    destinationCountry: "", // 미확인
    companySize: "small",
    expectedPaymentDate: "",
    netExposureUsd: 500000,
    stage: "pre_shipment",
    documentTypes: [], // 미확인
    criticalDiscrepancyCount: 0,
    fundingGapDays: 0, // 미확인
  };

  const packs = buildScreeningPacks(products, facts);
  const dealContext = packs[0].dealContext;

  assert.match(dealContext, /미확인/);
  assert.doesNotMatch(dealContext, /만기는 0일/);
  assert.doesNotMatch(dealContext, /결제방식은\s*·/, "빈 문자열이 그대로 새면 안 된다");
  // 중대 하자 0건은 진짜 0건이지 미확인이 아니다 — 그대로 나와야 한다
  assert.match(dealContext, /중대 하자는 0건/);
});
