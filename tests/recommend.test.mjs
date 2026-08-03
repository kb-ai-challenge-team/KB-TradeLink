import assert from "node:assert/strict";
import test from "node:test";

// ---------------------------------------------------------------------------
// 픽스처 — 실제 OpenAI·DB 는 절대 부르지 않는다. 리콜은 options.recall 로,
// 모델 호출은 options.call 로 전부 주입한다.
// ---------------------------------------------------------------------------

function makeTwin(overrides = {}) {
  return {
    identity: {
      dealId: "D-1",
      companyId: "C-1",
      companyName: "테스트상사",
      companySize: "small",
      direction: "export",
      originCountry: "KR",
      destinationCountry: "US",
      counterpartyName: "ACME TRADING LLC",
      counterpartyCountry: "US",
    },
    commercial: {
      contractAmount: { amount: 500_000, currency: "USD" },
      paymentMethod: "OA",
      latestShipmentDate: "2026-08-01",
      expectedPaymentDate: "2026-11-01",
      tenorDays: 90,
      evidenceIds: [],
    },
    documents: [],
    cashflows: [],
    candidates: [],
    discrepancies: [],
    timeline: [],
    risk: {
      axes: [],
      overallLevel: "unknown",
      overallScore: null,
      assessedAxes: 0,
      abstainedAxes: 0,
      hardBlocks: [],
      computedAt: "2026-08-03T00:00:00.000Z",
    },
    governance: {},
    ...overrides,
  };
}

function product(overrides = {}) {
  return {
    productId: "P",
    productName: "상품",
    provider: "KB국민은행",
    category: "trade_finance",
    stage: "post_shipment",
    sourceUrl: "https://example.com",
    bodyText: "원문",
    actionMeta: {},
    isIllustrative: false,
    finalAuthority: "issuer",
    effectiveFrom: "2026-01-01",
    effectiveTo: null,
    score: 0.5,
    matchedBy: "both",
    ...overrides,
  };
}

function fakeRecall(products) {
  return async () => ({ products, query: "fake-query", textOnly: true });
}

/** schemaName 으로 스크리너 호출과 리드 호출을 구분해 응답한다. */
function makeCaller({
  screenResponses = {},
  throwCategories = [],
  leadResponse = { rankings: [], crossNotes: [] },
  leadThrows = false,
} = {}) {
  return async (args) => {
    if (args.schemaName === "lead_ranking") {
      if (leadThrows) throw new Error("리드 호출 실패(테스트)");
      return JSON.stringify(leadResponse);
    }
    const category = args.schemaName.replace("screening_", "");
    if (throwCategories.includes(category)) {
      throw new Error(`스크리너 호출 실패(테스트): ${category}`);
    }
    const resp = screenResponses[category];
    if (!resp) throw new Error(`fake caller: category ${category} 에 대한 응답이 없습니다`);
    return JSON.stringify(resp);
  };
}

const mainProducts = [
  product({ productId: "KB_TF", productName: "무역금융", category: "trade_finance", score: 0.6 }),
  product({ productId: "KB_INS", productName: "무역보험", category: "insurance", score: 0.7 }),
  product({ productId: "KB_PF", productName: "정책자금", category: "policy_fund", score: 0.4 }),
  product({ productId: "KB_GRT", productName: "보증", category: "guarantee", score: 0.3 }),
];

const mainScreenResponses = {
  trade_finance: {
    verdicts: [
      {
        productKey: "P1",
        verdict: "eligible",
        constraints: [
          { requirement: "자금공백 발생", dealValue: "92일", met: true, citeKey: "P1" },
        ],
        abstainReason: null,
        fitNotes: ["자금공백 해소에 적합"],
      },
    ],
  },
  insurance: {
    verdicts: [
      {
        productKey: "P1",
        verdict: "eligible",
        constraints: [
          {
            requirement: "수출대금 미회수 위험 담보",
            dealValue: "USD 500,000",
            met: true,
            citeKey: "P1",
          },
        ],
        abstainReason: null,
        fitNotes: [],
      },
    ],
  },
  policy_fund: {
    verdicts: [
      {
        productKey: "P1",
        verdict: "excluded",
        constraints: [
          { requirement: "기업규모 중소기업", dealValue: "소기업", met: false, citeKey: "P1" },
        ],
        abstainReason: null,
        fitNotes: [],
      },
    ],
  },
  // guarantee 는 의도적으로 응답을 두지 않는다 — throwCategories 로 강제 실패시킨다.
};

const leadResponseValid = {
  rankings: [
    {
      key: "KB_TF",
      rank: 1,
      recommendation: "자금공백 해소에 적합합니다",
      contributions: [
        { axis: "funding_gap", weight: 0.7, why: "자금공백을 메웁니다", citeKey: "KB_TF" },
      ],
    },
    {
      key: "KB_INS",
      rank: 2,
      recommendation: "회수위험 감소에 도움됩니다",
      contributions: [
        { axis: "risk_reduction", weight: 0.6, why: "회수위험을 낮춥니다", citeKey: "KB_INS" },
      ],
    },
  ],
  crossNotes: ["두 상품을 함께 쓰면 비용이 중복될 수 있습니다"],
};

// ---------------------------------------------------------------------------
// 1. 하드블록
// ---------------------------------------------------------------------------

test("하드블록이 있으면 상품이 하나도 안 나오고 halted:true", async () => {
  const { recommendProducts } = await import("../lib/recommend/orchestrator.ts");

  const twin = makeTwin({
    risk: {
      axes: [],
      overallLevel: "high",
      overallScore: null,
      assessedAxes: 0,
      abstainedAxes: 0,
      hardBlocks: [
        {
          blockId: "HB-1",
          category: "sanctions",
          message: "OFAC-SDN 제재 명단과 일치합니다",
          triggeredBy: "COMPLIANCE.OFAC.EXACT_MATCH",
          escalateTo: "준법 담당",
          evidenceIds: ["OFAC-1"],
        },
      ],
      computedAt: "2026-08-03T00:00:00.000Z",
    },
  });

  let recallCalled = false;
  const recall = async () => {
    recallCalled = true;
    return { products: [], query: "", textOnly: true };
  };

  const result = await recommendProducts(twin, { recall });

  assert.equal(result.halted, true);
  assert.equal(result.eligible.length, 0);
  assert.equal(result.excluded.length, 0);
  assert.equal(result.abstained.length, 0);
  assert.equal(result.rankedBy, "none");
  assert.deepEqual(result.hardBlocks, ["OFAC-SDN 제재 명단과 일치합니다"]);
  assert.equal(recallCalled, false, "하드블록이면 리콜조차 하지 않는다");
});

// ---------------------------------------------------------------------------
// 2. 리드 실패 → net_benefit 폴백
// ---------------------------------------------------------------------------

test("리드가 throw 하면 rankedBy: net_benefit 로 폴백하고 순위가 매겨진다", async () => {
  const { recommendProducts } = await import("../lib/recommend/orchestrator.ts");

  const call = makeCaller({
    screenResponses: mainScreenResponses,
    throwCategories: ["guarantee"],
    leadThrows: true,
  });

  const result = await recommendProducts(makeTwin(), {
    recall: fakeRecall(mainProducts),
    call,
  });

  assert.equal(result.rankedBy, "net_benefit");
  assert.equal(result.eligible.length, 2, "trade_finance · insurance 가 적격이다");
  assert.ok(result.eligible.every((r) => r.rank !== null));
  assert.ok(
    result.eligible[0].sim.netBenefit >= result.eligible[1].sim.netBenefit,
    "netBenefit 내림차순이어야 한다",
  );
});

// ---------------------------------------------------------------------------
// 3. 스크리너 카테고리 실패 → abstain (배제가 아니다)
// ---------------------------------------------------------------------------

test("스크리너가 throw 한 카테고리 상품이 abstain 으로 나온다 (excluded 가 아니다)", async () => {
  const { recommendProducts } = await import("../lib/recommend/orchestrator.ts");

  const call = makeCaller({
    screenResponses: mainScreenResponses,
    throwCategories: ["guarantee"],
    leadResponse: leadResponseValid,
  });

  const result = await recommendProducts(makeTwin(), {
    recall: fakeRecall(mainProducts),
    call,
  });

  const grt = result.abstained.find((r) => r.productId === "KB_GRT");
  assert.ok(grt, "guarantee 상품은 abstain 목록에 있어야 한다");
  assert.equal(grt.verdict, "abstain");
  assert.match(grt.abstainReason, /판정을 완료하지 못했/);
  assert.ok(
    !result.excluded.some((r) => r.productId === "KB_GRT"),
    "스크리너 실패는 배제가 아니다",
  );
});

// ---------------------------------------------------------------------------
// 4. 3진 분류
// ---------------------------------------------------------------------------

test("3진 분류가 정확히 나뉜다 (eligible/excluded/abstained)", async () => {
  const { recommendProducts } = await import("../lib/recommend/orchestrator.ts");

  const call = makeCaller({
    screenResponses: mainScreenResponses,
    throwCategories: ["guarantee"],
    leadResponse: leadResponseValid,
  });

  const result = await recommendProducts(makeTwin(), {
    recall: fakeRecall(mainProducts),
    call,
  });

  assert.deepEqual(result.eligible.map((r) => r.productId).sort(), ["KB_INS", "KB_TF"]);
  assert.deepEqual(result.excluded.map((r) => r.productId), ["KB_PF"]);
  assert.deepEqual(result.abstained.map((r) => r.productId), ["KB_GRT"]);
  assert.ok(result.excluded[0].exclusionReason, "배제는 사유가 있어야 한다");
});

// ---------------------------------------------------------------------------
// 5. 고정 어휘 밖 axis 는 폐기된다
// ---------------------------------------------------------------------------

test("contributions 의 axis 가 고정 어휘 밖이면 폐기되고, 근거가 0개가 된 후보는 순위가 없다", async () => {
  const { recommendProducts } = await import("../lib/recommend/orchestrator.ts");

  const leadResponseWithBadAxis = {
    rankings: [
      {
        key: "KB_TF",
        rank: 1,
        recommendation: "적합합니다",
        contributions: [
          { axis: "risk_reduction", weight: 0.8, why: "위험 감소", citeKey: "KB_TF" },
        ],
      },
      {
        key: "KB_INS",
        rank: 2,
        recommendation: "부적합 근거만 있음",
        contributions: [
          // 고정 어휘(CONTRIBUTION_AXES) 밖의 axis — 폐기 대상
          { axis: "profit_margin", weight: 0.9, why: "엉터리 축", citeKey: "KB_INS" },
        ],
      },
    ],
    crossNotes: [],
  };

  const call = makeCaller({
    screenResponses: mainScreenResponses,
    throwCategories: ["guarantee"],
    leadResponse: leadResponseWithBadAxis,
  });

  const result = await recommendProducts(makeTwin(), {
    recall: fakeRecall(mainProducts),
    call,
  });

  assert.equal(result.rankedBy, "lead");
  const tf = result.eligible.find((r) => r.productId === "KB_TF");
  const ins = result.eligible.find((r) => r.productId === "KB_INS");

  assert.equal(tf.rank, 1);
  assert.equal(tf.contributions.length, 1);
  assert.equal(tf.contributions[0].axis, "risk_reduction");

  assert.equal(ins.rank, null, "근거가 모두 폐기된 후보는 순위를 갖지 않는다");
  assert.deepEqual(ins.contributions, []);
});

// ---------------------------------------------------------------------------
// 6. 시뮬 전부 unavailable → recall_score 폴백
// ---------------------------------------------------------------------------

test("시뮬레이션이 전부 unavailable 이면 리콜 점수 순으로 폴백한다", async () => {
  const { recommendProducts } = await import("../lib/recommend/orchestrator.ts");

  const fxProducts = [
    product({ productId: "KB_FX1", productName: "환헤지1", category: "fx_hedge", score: 0.9 }),
    product({ productId: "KB_FX2", productName: "환헤지2", category: "fx_hedge", score: 0.5 }),
  ];

  const screenResponses = {
    fx_hedge: {
      verdicts: [
        {
          productKey: "P1",
          verdict: "eligible",
          constraints: [
            { requirement: "환노출 보유", dealValue: "USD 500,000", met: true, citeKey: "P1" },
          ],
          abstainReason: null,
          fitNotes: [],
        },
        {
          productKey: "P2",
          verdict: "eligible",
          constraints: [
            { requirement: "환노출 보유", dealValue: "USD 500,000", met: true, citeKey: "P2" },
          ],
          abstainReason: null,
          fitNotes: [],
        },
      ],
    },
  };

  // 리드는 빈 rankings 를 돌려준다 — validateLead 가 null 로 폴백시킨다.
  const call = makeCaller({ screenResponses, leadResponse: { rankings: [], crossNotes: [] } });

  // simContext 를 주지 않는다 — logReturns/spot 이 없어 fx_hedge 는 항상 unavailable 이다.
  const result = await recommendProducts(makeTwin(), {
    recall: fakeRecall(fxProducts),
    call,
  });

  assert.equal(result.eligible.length, 2);
  assert.ok(result.eligible.every((r) => r.sim.unavailable === true));
  assert.equal(result.rankedBy, "recall_score");
  assert.equal(result.eligible[0].productId, "KB_FX1", "리콜 점수(0.9)가 더 높은 쪽이 1위다");
  assert.equal(result.eligible[0].rank, 1);
  assert.equal(result.eligible[1].productId, "KB_FX2");
  assert.equal(result.eligible[1].rank, 2);
});

// ---------------------------------------------------------------------------
// 7. OpenAI 사용 불가 → 전부 abstain, rankedBy: none
// ---------------------------------------------------------------------------

test("OpenAI 를 쓸 수 없으면(호출자 미주입 + 키 없음) 리콜 결과가 전부 abstain 이고 rankedBy: none", async () => {
  const { recommendProducts } = await import("../lib/recommend/orchestrator.ts");

  // 이 저장소의 pnpm test 는 .env 를 읽지 않으므로 OPENAI_API_KEY 는 비어 있다.
  assert.equal(process.env.OPENAI_API_KEY ?? "", "", "이 테스트는 키가 없는 환경을 전제한다");

  const products = [product({ productId: "KB_X", category: "trade_finance" })];
  const result = await recommendProducts(makeTwin(), { recall: fakeRecall(products) });

  assert.equal(result.rankedBy, "none");
  assert.equal(result.halted, false);
  assert.equal(result.eligible.length, 0);
  assert.equal(result.excluded.length, 0);
  assert.equal(result.abstained.length, 1);
  assert.equal(result.abstained[0].verdict, "abstain");
  assert.equal(result.abstained[0].productId, "KB_X");
});

// ---------------------------------------------------------------------------
// 8. 재계산 5단계 — 에이전트 판정 → 규칙 엔진 폴백, twin.candidates 매핑
// ---------------------------------------------------------------------------
//
// recomputeTwin/recomputeDeal 자체는 DB(risk snapshot, tradeGraph, saveDeal 등)를
// 쓰므로 여기서 통째로 실행하지 않는다. 대신 lib/deal/recompute.ts 가 export 하는
// resolveFinanceCandidates 를 직접 부른다 — recommend·fallback 을 주입할 수 있어
// DB·OpenAI 없이 "에이전트 실패 → 규칙 폴백" 분기와 "성공 → twin.candidates 매핑"
// 분기를 각각 확인할 수 있다.

test("에이전트 판정이 throw 하면 규칙 엔진으로 폴백하고 candidates 가 비지 않는다", async () => {
  const { resolveFinanceCandidates } = await import("../lib/deal/recompute.ts");

  const twin = makeTwin();
  const recommend = async () => {
    throw new Error("리콜 DB 연결 실패(테스트)");
  };
  const fallback = async (facts, preference, risk) => ({
    eligible: [
      {
        candidateId: "RULE_TF",
        productId: "RULE_TF",
        productName: "규칙기반 무역금융",
        category: "trade_finance",
        provider: "KB국민은행",
        stage: "post_shipment",
        eligible: true,
        gates: [],
        unmetConditions: [],
        exclusionReason: null,
        score: 10,
        scoreBreakdown: {},
        rationale: "규칙 통과",
        expectedEffect: "-",
        costNote: "-",
        requiredDocuments: [],
        applicationChannel: "-",
        finalAuthority: "issuer",
        evidenceIds: [],
      },
    ],
    excluded: [],
    facts,
    rulesEvaluated: 13,
  });

  const resolved = await resolveFinanceCandidates(twin, "balanced", { recommend, fallback });

  assert.equal(resolved.usedFallback, true, "에이전트 실패는 폴백을 타야 한다");
  assert.equal(resolved.recommendationRun, null, "폴백 결과는 recommendation_runs 에 저장할 대상이 아니다");
  assert.equal(resolved.candidates.length, 1, "규칙 엔진 폴백 결과가 twin.candidates 를 채운다");
  assert.equal(resolved.candidates[0].productId, "RULE_TF");
  assert.match(resolved.note, /규칙 엔진으로 대체/);
});

test("규칙 엔진 폴백까지 실패해도 예외를 던지지 않고 candidates: [] 를 돌려준다", async () => {
  const { resolveFinanceCandidates } = await import("../lib/deal/recompute.ts");

  const twin = makeTwin();
  const recommend = async () => {
    throw new Error("에이전트 실패(테스트)");
  };
  const fallback = async () => {
    throw new Error("규칙 엔진도 실패(테스트)");
  };

  const resolved = await resolveFinanceCandidates(twin, "balanced", { recommend, fallback });

  assert.equal(resolved.usedFallback, true);
  assert.deepEqual(resolved.candidates, []);
  assert.match(resolved.note, /평가 실패/);
});

test("에이전트 판정이 성공하면 twin.candidates 에 보류 항목이 '판정 보류: ' 접두사로 들어간다", async () => {
  const { resolveFinanceCandidates } = await import("../lib/deal/recompute.ts");

  const twin = makeTwin();
  /** @type {import("../lib/recommend/types.ts").RecommendationResult} */
  const fakeResult = {
    eligible: [
      {
        productId: "KB_TF",
        productName: "무역금융",
        provider: "KB국민은행",
        category: "trade_finance",
        stage: "post_shipment",
        sourceUrl: null,
        verdict: "eligible",
        rank: 1,
        constraints: [],
        exclusionReason: null,
        abstainReason: null,
        contributions: [],
        recommendation: "적합합니다",
        sim: null,
        isIllustrative: false,
        finalAuthority: "issuer",
        notes: [],
      },
    ],
    excluded: [],
    abstained: [
      {
        productId: "KB_GRT",
        productName: "보증",
        provider: "KB국민은행",
        category: "guarantee",
        stage: "post_shipment",
        sourceUrl: null,
        verdict: "abstain",
        rank: null,
        constraints: [],
        exclusionReason: null,
        abstainReason: "판정을 완료하지 못했습니다",
        contributions: [],
        recommendation: "",
        sim: null,
        isIllustrative: false,
        finalAuthority: "issuer",
        notes: [],
      },
    ],
    crossNotes: [],
    rankedBy: "lead",
    halted: false,
    hardBlocks: [],
    query: "fake",
    computedAt: "2026-08-03T00:00:00.000Z",
  };
  const recommend = async () => fakeResult;

  const resolved = await resolveFinanceCandidates(twin, "balanced", { recommend });

  assert.equal(resolved.usedFallback, false);
  assert.equal(resolved.recommendationRun, fakeResult);
  assert.equal(resolved.candidates.length, 2, "eligible 1 + abstained 1 이 twin.candidates 에 들어간다");

  const eligible = resolved.candidates.find((c) => c.productId === "KB_TF");
  assert.equal(eligible.eligible, true);

  const abstained = resolved.candidates.find((c) => c.productId === "KB_GRT");
  assert.equal(abstained.eligible, false, "abstain 은 eligible:false 로 둔다");
  assert.match(
    abstained.exclusionReason,
    /^판정 보류: /,
    "보류는 '판정 보류: ' 접두사로 진짜 배제와 구분돼야 한다",
  );
});

// --- twinVersion 안정성 ------------------------------------------------------
// 저장 시각과 이전 판정 결과가 키에 섞이면 고정 저장이 무의미해진다.

import { twinVersion } from "../lib/recommend/store.ts";

function twinFixture(overrides = {}) {
  return {
    identity: { dealId: "D1", direction: "export", destinationCountry: "VN", originCountry: "KR", companySize: "small" },
    commercial: { contractAmount: { amount: 500000, currency: "USD" }, tenorDays: 90, paymentMethod: "LC_USANCE" },
    governance: { updatedAt: "2026-08-02T20:45:29.397Z", ruleVersion: "v1" },
    documents: [],
    candidates: [],
    ...overrides,
  };
}

test("저장 시각이 바뀌어도 버전은 그대로다", () => {
  const a = twinFixture();
  const b = twinFixture({ governance: { updatedAt: "2026-08-03T09:00:00.000Z", ruleVersion: "v1" } });
  assert.equal(twinVersion(a), twinVersion(b));
});

test("이전 판정 결과가 바뀌어도 버전은 그대로다", () => {
  const a = twinFixture();
  const b = twinFixture({ candidates: [{ productId: "X", eligible: true }] });
  assert.equal(twinVersion(a), twinVersion(b));
});

test("거래 내용이 바뀌면 버전이 달라진다", () => {
  const a = twinFixture();
  const b = twinFixture({ commercial: { contractAmount: { amount: 900000, currency: "USD" }, tenorDays: 90, paymentMethod: "LC_USANCE" } });
  assert.notEqual(twinVersion(a), twinVersion(b));
});

test("governance 의 다른 필드가 바뀌면 버전이 달라진다", () => {
  const a = twinFixture();
  const b = twinFixture({ governance: { updatedAt: "2026-08-02T20:45:29.397Z", ruleVersion: "v2" } });
  assert.notEqual(twinVersion(a), twinVersion(b));
});
