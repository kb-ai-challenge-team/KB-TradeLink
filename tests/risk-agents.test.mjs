import assert from "node:assert/strict";
import test from "node:test";

import { validateVerdict } from "../lib/risk/agents/validate.ts";
import { buildFactPacks } from "../lib/risk/agents/facts.ts";
import { assembleProfile } from "../lib/risk/agents/team.ts";

const pack = {
  axis: "fx",
  dealContext: "수출 · USD 500,000 · 미국 · OA",
  referenceScore: 62.4,
  unavailable: null,
  facts: [
    { key: "vol", label: "만기 변동성", value: "4.2%", evidenceIds: ["FX-VOL"] },
    { key: "net", label: "순노출", value: "USD 500,000", evidenceIds: ["EXPOSURE-NET"] },
  ],
};

const raw = {
  score: 71,
  level: "high",
  abstained: false,
  abstainReason: null,
  confidence: 0.8,
  assessment: "만기 변동성이 높습니다.",
  dataQualityNotes: [],
  factors: [
    { name: "변동성", contribution: 0.7, direction: "increase", factKeys: ["vol"] },
  ],
};

test("사실 팩에 없는 근거를 든 요인은 버려진다", () => {
  const verdict = validateVerdict("fx", { ...raw, factors: [
    raw.factors[0],
    { name: "지어낸 요인", contribution: 0.5, direction: "increase", factKeys: ["NOT-REAL"] },
  ] }, pack);

  assert.equal(verdict.factors.length, 1);
  assert.equal(verdict.factors[0].name, "변동성");
  assert.equal(verdict.score, 71);
  // 근거 ID 는 모델이 아니라 서버가 key 에서 유도한다
  assert.deepEqual(verdict.factors[0].evidenceIds, ["FX-VOL"]);
});

test("근거 없는 요인만 남으면 점수를 버리고 보류한다", () => {
  const verdict = validateVerdict("fx", { ...raw, factors: [
    { name: "지어낸 요인", contribution: 0.9, direction: "increase", factKeys: ["NOT-REAL"] },
  ] }, pack);

  assert.equal(verdict.abstained, true);
  assert.equal(verdict.score, null);
  assert.equal(verdict.level, "unknown");
  assert.match(verdict.abstainReason, /근거/);
});

test("빈 evidenceIds 요인도 근거 없음으로 본다", () => {
  const verdict = validateVerdict("fx", { ...raw, factors: [
    { name: "느낌", contribution: 0.9, direction: "increase", factKeys: [] },
  ] }, pack);

  assert.equal(verdict.abstained, true);
  assert.equal(verdict.score, null);
});

test("점수는 0~100 으로 clamp 된다", () => {
  assert.equal(validateVerdict("fx", { ...raw, score: 140 }, pack).score, 100);
  assert.equal(validateVerdict("fx", { ...raw, score: -20 }, pack).score, 0);
});

test("판정문의 금칙 표현이 치환된다", () => {
  const verdict = validateVerdict(
    "fx",
    { ...raw, assessment: "이 거래는 안전합니다. 승인 가능합니다." },
    pack,
  );

  assert.doesNotMatch(verdict.assessment, /안전합니다/);
  assert.ok(verdict.dataQualityNotes.some((n) => n.includes("표현")));
});

test("모델이 abstained 로 답하면 점수를 무시하고 보류한다", () => {
  const verdict = validateVerdict(
    "fx",
    { ...raw, abstained: true, abstainReason: "시계열 없음", score: 50 },
    pack,
  );

  assert.equal(verdict.abstained, true);
  assert.equal(verdict.score, null);
  assert.equal(verdict.abstainReason, "시계열 없음");
});

const twinStub = {
  identity: {
    dealId: "D-1",
    direction: "export",
    counterpartyCountry: "US",
  },
  commercial: {
    contractAmount: { amount: 500000, currency: "USD" },
    paymentMethod: "OA",
    expectedPaymentDate: "2026-11-01",
    latestShipmentDate: "2026-08-15",
  },
};

const profileStub = {
  axes: [
    {
      axis: "fx",
      score: 62.4,
      level: "medium",
      abstained: false,
      abstainReason: null,
      confidence: 0.9,
      dataQualityNotes: ["자연헤지 상계 전 계약금액 기준입니다."],
      provenance: [],
      topFactors: [
        {
          name: "만기(92일) 환율 변동성 4.2%",
          contribution: 0.7,
          direction: "increase",
          evidenceIds: ["FX-VOL"],
        },
      ],
    },
    {
      axis: "counterparty",
      score: null,
      level: "unknown",
      abstained: true,
      abstainReason: "신용위험지수가 없습니다.",
      confidence: 0,
      dataQualityNotes: [],
      provenance: [],
      topFactors: [],
    },
  ],
  overallScore: 62.4,
  overallLevel: "medium",
  assessedAxes: 1,
  abstainedAxes: 1,
  hardBlocks: [],
  computedAt: "2026-08-02T00:00:00.000Z",
};

test("판정된 축은 factor 가 사실로 옮겨진다", () => {
  const packs = buildFactPacks(profileStub, twinStub);
  const fx = packs.find((p) => p.axis === "fx");

  assert.equal(fx.unavailable, null);
  assert.equal(fx.referenceScore, 62.4);
  assert.ok(fx.facts.some((f) => f.evidenceIds.includes("FX-VOL")));
  assert.match(fx.dealContext, /USD/);
});

test("사실 팩은 규칙 점수를 애널리스트 입력에 넣지 않는다", async () => {
  const { analystInput } = await import("../lib/risk/agents/prompts.ts");
  const fx = buildFactPacks(profileStub, twinStub).find((p) => p.axis === "fx");

  // 손으로 이어붙이지 않는다 — 모델이 실제로 보는 문자열을 그대로 검사한다.
  // 그래야 프롬프트 빌더에 referenceScore 가 끼어드는 날 이 테스트가 깨진다.
  assert.doesNotMatch(analystInput(fx.dealContext, fx.facts), /62\.4/);
});

test("규칙 엔진이 보류한 축은 에이전트를 부르지 않는다", () => {
  const cp = buildFactPacks(profileStub, twinStub).find((p) => p.axis === "counterparty");

  assert.equal(cp.facts.length, 0);
  assert.match(cp.unavailable, /신용위험지수/);
});

const verdictFx = {
  axis: "fx",
  score: 71,
  level: "high",
  abstained: false,
  abstainReason: null,
  factors: [{ name: "변동성", contribution: 0.7, direction: "increase", evidenceIds: ["FX-VOL"] }],
  confidence: 0.8,
  assessment: "만기 변동성이 높은 편입니다.",
  dataQualityNotes: [],
};

const referenceWithBlock = {
  ...profileStub,
  hardBlocks: [
    {
      blockId: "HB-1",
      category: "sanctions",
      message: "제재 명단 정확 일치",
      triggeredBy: "R-SANCTION-1",
      escalateTo: "준법 담당",
      evidenceIds: ["OFAC-SDN"],
    },
  ],
};

test("에이전트 판정이 축에 반영되고 규칙 점수가 병기된다", () => {
  const profile = assembleProfile(profileStub, [verdictFx], null);
  const fx = profile.axes.find((a) => a.axis === "fx");

  assert.equal(fx.score, 71);
  assert.equal(fx.referenceScore, 62.4);
  assert.equal(fx.decidedBy, "agent");
  assert.equal(fx.assessment, "만기 변동성이 높은 편입니다.");
});

test("판정이 없는 축은 규칙 점수로 떨어지고 배지가 rule 이다", () => {
  const profile = assembleProfile(profileStub, [], null);
  const fx = profile.axes.find((a) => a.axis === "fx");

  assert.equal(fx.score, 62.4);
  assert.equal(fx.decidedBy, "rule");
});

test("에이전트는 하드블록을 만들지 못한다", () => {
  const rogue = { ...verdictFx, assessment: "제재 대상입니다.", hardBlocks: [{ blockId: "X" }] };
  const profile = assembleProfile(profileStub, [rogue], null);

  assert.equal(profile.hardBlocks.length, 0);
});

test("에이전트는 기존 하드블록을 해제하지 못한다", () => {
  const profile = assembleProfile(referenceWithBlock, [verdictFx], null);

  assert.equal(profile.hardBlocks.length, 1);
  assert.equal(profile.hardBlocks[0].blockId, "HB-1");
});

test("리드가 없으면 규칙 엔진의 가중평균으로 종합한다", () => {
  const profile = assembleProfile(profileStub, [verdictFx], null);

  assert.equal(profile.overallScore, 71);
  assert.equal(profile.leadSummary, undefined);
});

test("리드가 있으면 리드의 종합점을 쓴다", () => {
  const profile = assembleProfile(profileStub, [verdictFx], {
    overallScore: 78,
    overallLevel: "high",
    leadSummary: "환율이 지배적입니다.",
    crossAxisNotes: ["OA 결제와 겹칩니다."],
  });

  assert.equal(profile.overallScore, 78);
  assert.equal(profile.leadSummary, "환율이 지배적입니다.");
  assert.deepEqual(profile.crossAxisNotes, ["OA 결제와 겹칩니다."]);
});

// ---------------------------------------------------------------------------
// 코드 리뷰가 찾아낸 결함들의 회귀 테스트.
// 전부 "모르는 것이 안전으로 바뀌는" 방향의 버그였다.
// ---------------------------------------------------------------------------

test("사실이 없어 모델을 부르지 않으면 판정이 아니라 null 이다", async () => {
  const { runAxisAnalyst } = await import("../lib/risk/agents/analyst.ts");
  let called = false;
  const spy = async () => {
    called = true;
    return "{}";
  };

  const verdict = await runAxisAnalyst(
    { ...pack, facts: [], unavailable: "인용 가능한 근거가 없습니다." },
    spy,
  );

  assert.equal(verdict, null);
  assert.equal(called, false);
});

test("규칙이 판정한 축은 사실 팩이 비어도 규칙 점수를 유지한다 (원화 거래의 환위험)", () => {
  // engine.ts 의 KRW 경로는 topFactors 없이 0점으로 판정한다.
  // 이걸 보류로 뒤집으면 "위험 없음"이 "판단 근거 없음"이 된다.
  const krwProfile = {
    ...profileStub,
    axes: [
      {
        axis: "fx",
        score: 0,
        level: "low",
        abstained: false,
        abstainReason: null,
        confidence: 1,
        dataQualityNotes: ["원화 거래라 환위험이 발생하지 않습니다."],
        provenance: [],
        topFactors: [],
      },
    ],
  };

  const packs = buildFactPacks(krwProfile, twinStub);
  assert.ok(packs[0].unavailable, "사실 팩은 비어 있다");

  // 애널리스트가 null 을 돌려주므로 판정 목록에 이 축이 없다
  const profile = assembleProfile(krwProfile, [], null);
  const fx = profile.axes.find((a) => a.axis === "fx");

  assert.equal(fx.score, 0);
  assert.equal(fx.abstained, false);
  assert.equal(fx.level, "low");
  assert.equal(fx.decidedBy, "rule");
});

test("판정된 축이 없으면 리드 점수를 받지 않는다", () => {
  const allAbstained = [
    {
      axis: "fx",
      score: null,
      level: "unknown",
      abstained: true,
      abstainReason: "근거 없음",
      factors: [],
      confidence: 0,
      assessment: "",
      dataQualityNotes: [],
    },
  ];

  const profile = assembleProfile(profileStub, allAbstained, {
    overallScore: 35,
    overallLevel: "low",
    leadSummary: "근거 없이 지어낸 종합",
    crossAxisNotes: [],
  });

  assert.equal(profile.overallScore, null);
  assert.equal(profile.overallLevel, "unknown");
  assert.equal(profile.assessedAxes, 0);
});

test("종합점은 단순 평균이 아니라 축 가중치 × 신뢰도로 계산된다", () => {
  const twoAxes = {
    ...profileStub,
    axes: [
      { ...profileStub.axes[0], axis: "fx" },
      {
        axis: "country",
        score: 50,
        level: "medium",
        abstained: false,
        abstainReason: null,
        confidence: 0.5,
        dataQualityNotes: [],
        provenance: [],
        topFactors: [
          { name: "등급", contribution: 0.5, direction: "increase", evidenceIds: ["KSURE-GRADE"] },
        ],
      },
    ],
  };

  const verdicts = [
    { ...verdictFx, score: 80, confidence: 1 },
    {
      axis: "country",
      score: 40,
      level: "medium",
      abstained: false,
      abstainReason: null,
      factors: [
        { name: "등급", contribution: 0.5, direction: "increase", evidenceIds: ["KSURE-GRADE"] },
      ],
      confidence: 0.5,
      assessment: "등급 보통.",
      dataQualityNotes: [],
    },
  ];

  // fx(가중 1.3 × 신뢰 1.0) 와 country(1.0 × 0.5) → (80×1.3 + 40×0.5) / 1.8 = 68.9
  // 단순 평균이면 60, 최댓값이면 80 이 나온다
  const profile = assembleProfile(twoAxes, verdicts, null);
  assert.equal(profile.overallScore, 68.9);
});

test("보류된 축에는 규칙 엔진의 기여 요인이 남지 않는다", () => {
  const abstainVerdict = {
    ...verdictFx,
    score: null,
    abstained: true,
    abstainReason: "근거 부족",
    factors: [],
  };

  const fx = assembleProfile(profileStub, [abstainVerdict], null).axes.find((a) => a.axis === "fx");

  assert.equal(fx.score, null);
  assert.deepEqual(fx.topFactors, []);
});

test("숫자가 아닌 점수는 0 점이 아니라 보류다", () => {
  for (const bad of ["71", NaN, {}, undefined]) {
    const verdict = validateVerdict("fx", { ...raw, score: bad }, pack);
    assert.equal(verdict.abstained, true, `score=${String(bad)} 는 보류여야 한다`);
    assert.equal(verdict.score, null);
  }
});

test("금칙 표현은 판정문 밖의 모델 문자열에서도 치환된다", () => {
  const verdict = validateVerdict(
    "fx",
    {
      ...raw,
      assessment: "변동성이 있습니다.",
      dataQualityNotes: ["추가 확인 결과 위험 없습니다"],
      factors: [
        { name: "환위험 없습니다", contribution: 0.5, direction: "decrease", factKeys: ["vol"] },
      ],
    },
    pack,
  );

  assert.doesNotMatch(verdict.dataQualityNotes.join(" "), /위험\s*없습니다/);
  assert.doesNotMatch(verdict.factors[0].name, /없습니다/);
});

test("하드블록 배열은 규칙 프로필과 인스턴스를 공유하지 않는다", () => {
  const profile = assembleProfile(referenceWithBlock, [verdictFx], null);

  profile.hardBlocks.push({ blockId: "INJECTED" });

  assert.equal(referenceWithBlock.hardBlocks.length, 1);
});
