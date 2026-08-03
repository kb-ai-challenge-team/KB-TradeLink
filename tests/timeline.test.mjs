import assert from "node:assert/strict";
import test from "node:test";

import {
  AMENDMENT_LEAD_DAYS,
  buildTimeline,
  ownerSummary,
  readiness,
} from "../lib/timeline/build.ts";

const NOW = new Date("2026-07-31T00:00:00+09:00");

const COMMERCIAL = {
  contractDate: "2026-07-10",
  latestShipmentDate: "2026-09-18",
  lcExpiryDate: "2026-10-10",
  presentationPeriodDays: 21,
  expectedPaymentDate: "2026-10-28",
  evidenceIds: ["E-06"],
};

function discrepancy(overrides = {}) {
  return {
    discrepancyId: "DISC-001",
    severity: "critical",
    ruleId: "DOC.CRIT.SHIPMENT_AFTER_LATEST",
    checkType: "deterministic",
    title: "B/L 선적일이 L/C 최종선적일보다 2일 늦습니다",
    detail: "본선적재일 2026-09-20, 최종선적일 2026-09-18.",
    docRefs: [],
    suggestedFix: "조건변경으로 최종선적일을 연장하세요.",
    amendmentDraft: "AMENDMENT REQUEST",
    regulationRefs: ["UCP 600 Art.20(a)(ii)"],
    evidenceIds: ["E-06"],
    ...overrides,
  };
}

function byId(items, id) {
  return items.find((i) => i.itemId === id);
}

test("상거래 날짜에서 4개 기한을 파생한다", () => {
  const { items } = buildTimeline({ commercial: COMMERCIAL }, NOW);
  const ids = items.map((i) => i.itemId);

  assert.deepEqual(ids, [
    "TL-SHIPMENT", // 09-18
    "TL-PRESENTATION", // 09-18 + 21 = 10-09
    "TL-LC-EXPIRY", // 10-10
    "TL-PAYMENT", // 10-28
  ]);
});

test("제시기한은 선적일 + 제시기간과 유효기일 중 이른 날이다 (UCP 600 Art.14(c))", () => {
  const { items } = buildTimeline({ commercial: COMMERCIAL }, NOW);
  assert.equal(byId(items, "TL-PRESENTATION").dueDate, "2026-10-09");

  // 유효기일이 제시기간보다 먼저 오면 유효기일이 기한이 된다
  const early = buildTimeline(
    { commercial: { ...COMMERCIAL, lcExpiryDate: "2026-09-25" } },
    NOW,
  );
  assert.equal(byId(early.items, "TL-PRESENTATION").dueDate, "2026-09-25");
});

test("근거 날짜가 없으면 항목을 만들지 않고 omitted 로 알린다", () => {
  const { items, omitted } = buildTimeline(
    {
      commercial: {
        latestShipmentDate: null,
        lcExpiryDate: null,
        expectedPaymentDate: "2026-10-28",
        evidenceIds: ["E-06"],
      },
    },
    NOW,
  );

  assert.deepEqual(items.map((i) => i.itemId), ["TL-PAYMENT"]);
  const categories = omitted.map((o) => o.category);
  assert.ok(categories.includes("shipment"));
  assert.ok(categories.includes("presentation"));
  assert.ok(categories.includes("lc_expiry"));
});

test("근거(evidenceIds)가 없는 항목은 렌더링 대상에서 제외된다 — 불변조건 I1", () => {
  const { items } = buildTimeline(
    { commercial: { ...COMMERCIAL, evidenceIds: [] } },
    NOW,
  );
  assert.equal(items.length, 0);

  const withEvidence = buildTimeline({ commercial: COMMERCIAL }, NOW);
  assert.ok(withEvidence.items.every((i) => i.evidenceIds.length > 0));
});

test("critical·high 불일치는 선적일에서 역산한 선행 기한이 된다", () => {
  const { items } = buildTimeline(
    {
      commercial: COMMERCIAL,
      discrepancies: [
        discrepancy(),
        discrepancy({ discrepancyId: "DISC-002", severity: "high" }),
        discrepancy({ discrepancyId: "DISC-003", severity: "medium" }),
      ],
    },
    NOW,
  );

  const docItems = items.filter((i) => i.category === "document_amendment");
  assert.equal(docItems.length, 2, "medium 은 기한이 되지 않는다");
  assert.equal(docItems[0].dueDate, "2026-09-04"); // 09-18 − 14일
  assert.equal(AMENDMENT_LEAD_DAYS, 14);
  assert.equal(docItems[0].blocking, true, "critical 은 선행 항목이다");
  assert.equal(docItems[1].blocking, false, "high 는 표시하되 선행은 아니다");

  // 선적 항목도 선행 상태가 되고 문구가 바뀐다
  const shipment = byId(items, "TL-SHIPMENT");
  assert.equal(shipment.blocking, true);
  assert.equal(shipment.status, "urgent");
});

test("정렬은 기한 오름차순이고 D-day 는 KST 기준으로 계산된다", () => {
  const { items } = buildTimeline({ commercial: COMMERCIAL }, NOW);
  const dates = items.map((i) => i.dueDate);
  assert.deepEqual(dates, [...dates].sort());

  const shipment = byId(items, "TL-SHIPMENT");
  assert.equal(shipment.daysRemaining, 49); // 07-31 → 09-18
  assert.equal(shipment.dDayLabel, "D-49");
  assert.equal(shipment.dateLabel, "09.18");
  assert.equal(shipment.status, "upcoming");
});

test("오늘·내일·지난 기한의 라벨과 상태", () => {
  const { items } = buildTimeline(
    {
      commercial: {
        latestShipmentDate: "2026-07-31",
        lcExpiryDate: "2026-08-01",
        expectedPaymentDate: "2026-07-20",
        presentationPeriodDays: 21,
        evidenceIds: ["E-06"],
      },
    },
    NOW,
  );

  assert.equal(byId(items, "TL-SHIPMENT").dDayLabel, "오늘");
  assert.equal(byId(items, "TL-SHIPMENT").status, "urgent");
  assert.equal(byId(items, "TL-LC-EXPIRY").dDayLabel, "내일");
  assert.equal(byId(items, "TL-PAYMENT").dDayLabel, "지남");
  assert.equal(byId(items, "TL-PAYMENT").status, "passed");
});

test("적격 후보는 deadline 이 있을 때만 기한이 된다", () => {
  const candidate = (overrides = {}) => ({
    candidateId: "C1",
    productId: "KSURE_ST",
    productName: "단기수출보험(선적후)",
    category: "insurance",
    provider: "한국무역보험공사",
    stage: "post_shipment",
    eligible: true,
    gates: [],
    unmetConditions: [],
    score: 90,
    scoreBreakdown: {},
    rationale: "",
    expectedEffect: "미회수 위험 보완",
    costNote: "",
    requiredDocuments: ["수출계약서", "상업송장"],
    applicationChannel: "K-SURE 사이버영업점",
    deadline: null,
    finalAuthority: "K-SURE 인수심사",
    evidenceIds: ["E-04"],
    ...overrides,
  });

  const none = buildTimeline({ commercial: COMMERCIAL, candidates: [candidate()] }, NOW);
  assert.equal(none.items.filter((i) => i.category === "insurance_application").length, 0);

  const withDeadline = buildTimeline(
    {
      commercial: COMMERCIAL,
      candidates: [
        candidate({ deadline: "2026-09-10" }),
        // 배제된 후보는 기한을 만들지 않는다
        candidate({ candidateId: "C2", eligible: false, deadline: "2026-09-01" }),
      ],
    },
    NOW,
  );
  const applications = withDeadline.items.filter((i) => i.category === "insurance_application");
  assert.equal(applications.length, 1);
  assert.equal(applications[0].dueDate, "2026-09-10");
  assert.match(applications[0].detail, /수출계약서/);
});

test("담당 채널 집계와 실행 준비도는 완료 항목에서 계산된다", () => {
  const { items } = buildTimeline({ commercial: COMMERCIAL }, NOW);

  assert.equal(readiness(items, []), 0);
  assert.equal(readiness(items, ["TL-SHIPMENT", "TL-PAYMENT"]), 50);
  assert.equal(readiness([], []), 0, "항목이 없으면 0 — 나누기 오류를 내지 않는다");

  const owners = ownerSummary(items, ["TL-PAYMENT"]);
  const finance = owners.find((o) => o.owner === "재무팀");
  assert.equal(finance.total, 1);
  assert.equal(finance.done, 1);
  assert.equal(
    owners.reduce((n, o) => n + o.total, 0),
    items.length,
    "모든 항목이 정확히 한 채널에 배정된다",
  );
});

test("가정은 항상 반환된다 — 화면에 숨기지 않는다", () => {
  const { assumptions } = buildTimeline(
    { commercial: COMMERCIAL, discrepancies: [discrepancy()] },
    NOW,
  );
  assert.ok(assumptions.some((a) => a.includes("21일")));
  assert.ok(assumptions.some((a) => a.includes("영업일")));
  assert.ok(assumptions.some((a) => a.includes("14일")));
});

test("점 표기 날짜(2026.09.18)도 받아들인다", () => {
  const { items } = buildTimeline(
    { commercial: { ...COMMERCIAL, latestShipmentDate: "2026.09.18" } },
    NOW,
  );
  assert.equal(byId(items, "TL-SHIPMENT").dueDate, "2026-09-18");
});

test("dealId 없이 부르면 전 거래를 병합해 준다", { skip: !process.env.TEST_BASE_URL }, async () => {
  const response = await fetch(new URL("/api/timeline", process.env.TEST_BASE_URL));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.scope, "all");
  assert.ok(Array.isArray(body.items), "items 가 배열이 아니다");
  assert.equal(typeof body.truncated, "boolean", "잘림 여부를 알려주지 않는다");
  for (const item of body.items) {
    assert.ok(item.dealId, "항목에 거래 식별자가 없다");
  }

  // 전 거래가 기본 화면이다 — 단일 조회만 생략·가정을 밝히면 대부분의 경우에
  // "기한이 없다"와 "기한을 만들 근거가 없다"의 차이가 화면에서 사라진다
  assert.ok(Array.isArray(body.omitted), "생략 사유를 알려주지 않는다");
  assert.ok(Array.isArray(body.assumptions), "설계 가정을 알려주지 않는다");
  assert.equal(
    new Set(body.assumptions).size,
    body.assumptions.length,
    "같은 가정이 거래 수만큼 반복된다",
  );
  assert.equal(typeof body.passedCount, "number", "지난 기한을 몇 건 뺐는지 알려주지 않는다");
  for (const group of body.omitted) {
    assert.ok(group.reason, "생략 사유에 이유가 없다");
    assert.ok(group.dealCount >= 1, "생략 사유에 건수가 없다");
    assert.ok(group.deals.length <= group.dealCount, "귀속된 거래가 건수보다 많다");
  }
});

test(
  "includePassed=1 은 지난 기한까지 준다 — 기본값은 그대로 뺀다",
  { skip: !process.env.TEST_BASE_URL },
  async () => {
    const read = async (query) => {
      const response = await fetch(new URL(`/api/timeline${query}`, process.env.TEST_BASE_URL));
      assert.equal(response.status, 200);
      return response.json();
    };

    /**
     * 두 응답은 **같은 거래 집합**을 본 것이어야 비교가 성립한다.
     *
     * 이 경로는 DB 전체를 읽는다. 다른 테스트 파일이 같은 DB 로 거래를 POST 하면
     * 두 요청 사이에 거래가 늘어 "늘어난 항목 수 = passedCount" 가 깨진다
     * (실제로 3 !== 0 으로 한 번 떨어졌다). 검사를 느슨하게 하는 대신, 두 요청을
     * 감싸는 앞뒤 기준 조회가 일치할 때까지 다시 읽어 조용한 구간을 잡는다.
     * 잡지 못하면 통과시키지 않고 실패한다 — 건너뛰면 검사를 없앤 것과 같다.
     */
    const quiet = (before, after) =>
      before.dealCount === after.dealCount &&
      before.items.length === after.items.length &&
      before.passedCount === after.passedCount;

    let base = null;
    let withPassed = null;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const first = await read("");
      const passed = await read("?includePassed=1");
      const second = await read("");
      if (quiet(first, second) && first.dealCount === passed.dealCount) {
        base = first;
        withPassed = passed;
        break;
      }
    }
    assert.ok(
      base && withPassed,
      "동시 쓰기가 계속돼 같은 거래 집합을 본 두 응답을 얻지 못했다",
    );

    // 기본값은 꺼짐이어야 한다. 대시보드의 "이번 주 기한"이 같은 경로를 쓴다 —
    // 여기서 기본값이 뒤집히면 할 일 목록에 지난 항목이 섞인다.
    assert.equal(base.includePassed, false, "기본값이 켜져 있다");
    assert.equal(withPassed.includePassed, true, "요청한 범위를 응답이 밝히지 않는다");

    assert.ok(
      base.items.every((item) => item.daysRemaining >= 0),
      "기본 응답에 지난 기한이 섞여 있다",
    );
    assert.ok(
      withPassed.items.length >= base.items.length,
      "지난 기한을 포함했는데 항목이 줄었다",
    );

    // 결과 집합이 실제로 달라지는지 — 지난 기한이 있다면 그만큼 늘어야 한다.
    // passedCount 는 "목록에서 뺀 수"이므로 켜면 0 이다.
    assert.equal(
      withPassed.items.length - base.items.length,
      base.passedCount,
      "늘어난 항목 수가 기본 응답이 밝힌 제외 건수와 다르다",
    );
    assert.equal(withPassed.passedCount, 0, "포함했는데도 제외 건수를 보고한다");

    // 달력은 항목을 날짜 칸에 놓는다 — ISO 기한일이 없으면 놓을 자리가 없다
    for (const item of withPassed.items) {
      assert.match(item.dueDate, /^\d{4}-\d{2}-\d{2}$/, "기한일이 ISO 날짜가 아니다");
    }
  },
);
