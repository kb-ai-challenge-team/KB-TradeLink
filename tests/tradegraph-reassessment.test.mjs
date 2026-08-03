import assert from "node:assert/strict";
import test from "node:test";

import { loadPersistedState, persistReassessment } from "../lib/tradegraph/store.ts";
import { listRiskSnapshots } from "../lib/risk/snapshots.ts";
import {
  getDealReassessment,
  listDealReassessments,
  resetGraphStateForTests,
  saveDealReassessment,
} from "../lib/tradegraph/repository.ts";
import {
  buildReassessment,
  intervalEffectOf,
  reassessmentIdOf,
} from "../lib/tradegraph/reassessment.ts";
import { ingestDemoScenario } from "../lib/tradegraph/service.ts";

test("DB 미설정에서 persistReassessment 는 조용히 no-op 이고 빈 목록을 읽는다", async () => {
  await persistReassessment({
    reassessmentId: "RA-TEST-1",
    dealId: "TP-TEST",
    eventId: "EVT-TEST",
    contextRunId: "CTX-RUN-TEST",
    forecastDistributionId: "FCD-TEST",
    triggeredAt: "2026-08-01T00:00:00Z",
    event: {
      eventId: "EVT-TEST", eventType: "TariffPolicy", title: "t", publisher: "p",
      releasedAt: "2026-08-01T00:00:00Z", facts: [], interpretations: [],
      evidenceIds: ["EVD-1"], confidence: 0.8, reviewStatus: "probable",
    },
    analogs: [], novelty: {
      nearestSimilarity: 0, analogCoverage: 0, ontologyCoverage: 0,
      unseenEntities: [], unseenRelations: [], status: "novel",
    },
    intervalEffect: { widenedPct: 0, abstained: false, note: "" },
    assessment: {
      dealId: "TP-TEST", asOf: "2026-08-01T00:00:00Z",
      exposure: { currency: "USD", netAmount: 1, direction: "receivable", dueDate: "2026-10-28" },
      forecast: null,
      risk: { previousScore: null, currentScore: null, severity: "watch", tail: "lower_receipt" },
      analogs: [], drivers: [], evidenceIds: [], status: "abstained",
    },
    forecastSummary: {
      distributionId: "FCD-TEST", asOf: "2026-08-01T00:00:00Z", status: "abstained",
      confidence: 0, provider: "x", isMock: true, disagreementScore: 0,
    },
    harness: null,
    ruleScore: { before: null, after: null, recomputed: false, reason: null },
    evidenceIds: ["EVD-1"], dataMode: "fixture",
  });

  const state = await loadPersistedState();
  assert.deepEqual(state.reassessments, []);
});

function analog(id, evidenceIds) {
  return {
    eventId: id, title: id, eventTime: "2026-01-01T00:00:00Z",
    totalSimilarity: 0.5, retrievalTier: "eligible", similarityThreshold: 0.38,
    similarityBreakdown: {
      ontology: 0.5, graphPath: 0.5, regime: 0.5, policy: 0.5,
      semantic: 0.5, entity: 0.5, temporal: 0.5, evidence: 0.5,
    },
    commonGraphPaths: [], differences: [],
    evidenceIds, outcomeAvailability: "complete",
  };
}

function buildReassessmentBaseInput(overrides = {}) {
  return {
    event: {
      eventId: "EVT-1", eventType: "TariffPolicy", title: "관세 발표",
      sourceIds: ["SRC-LIVE-INGEST"], releasedAt: "2026-08-01T00:00:00Z",
      facts: [], interpretations: [], evidenceIds: ["EVD-1"],
      confidence: 0.8, reviewStatus: "probable",
    },
    analogs: [],
    novelty: {
      nearestSimilarity: 0.4, analogCoverage: 0.3, ontologyCoverage: 1,
      unseenEntities: [], unseenRelations: [], status: "partially_covered",
    },
    forecast: {
      distributionId: "FCD-abc", asOf: "2026-08-01T00:00:00Z", status: "calibrated",
      confidence: 0.6, disagreementScore: 0.1, intervalExpansionFactor: 1.1,
      evidenceIds: ["EVD-1"],
    },
    provider: "mock-random-walk",
    isMock: true,
    leakageCheck: { passed: true, violations: [] },
    assessment: {
      dealId: "TP-A", asOf: "2026-08-01T00:00:00Z",
      exposure: { currency: "USD", netAmount: 1, direction: "receivable", dueDate: "2026-10-28" },
      forecast: { p10: 1, p50: 2, p90: 3 },
      risk: { previousScore: null, currentScore: 61, severity: "caution", tail: "lower_receipt" },
      analogs: [], drivers: [], evidenceIds: ["EVD-1"], status: "conditional",
    },
    contextRunId: "CTX-RUN-1",
    run: null,
    ruleScore: { before: null, after: null, recomputed: false, reason: "demo" },
    dataMode: "fixture",
    triggeredAt: "2026-08-01T01:00:00Z",
    ...overrides,
  };
}

test("buildReassessment 는 analog 7건 중 앞 5건만 저장하지만 evidenceIds 는 저장된 analog 근거만 인용한다", () => {
  // analogs[5], analogs[6] 은 저장 목록(analogs.slice(0,5))에서 잘려나간다.
  // 그 근거(EVD-A6, EVD-A7)는 다른 어디에도 나타나지 않으므로, evidenceIds 에
  // 섞여 들어가면 "레코드에 없는 analog 의 근거를 인용"하는 것이 된다.
  const record = buildReassessment(
    buildReassessmentBaseInput({
      analogs: [
        analog("A1", ["EVD-1"]), // event.evidenceIds 와 겹침 — dedup 확인용
        analog("A2", ["EVD-A2"]),
        analog("A3", ["EVD-A3"]),
        analog("A4", ["EVD-A4"]),
        analog("A5", ["EVD-A5"]),
        analog("A6", ["EVD-A6"]),
        analog("A7", ["EVD-A7"]),
      ],
    }),
  );

  assert.equal(record.analogs.length, 5);
  assert.deepEqual(
    record.analogs.map((a) => a.eventId),
    ["A1", "A2", "A3", "A4", "A5"],
  );

  // dedup: event.evidenceIds 와 analog A1 의 evidenceIds 가 겹쳐도 한 번만 나온다.
  const evd1Count = record.evidenceIds.filter((id) => id === "EVD-1").length;
  assert.equal(evd1Count, 1);

  // Finding 1: 잘려나간 A6·A7 의 근거는 레코드에 없는 analog 를 인용하는 것이므로
  // evidenceIds 에 나타나면 안 된다.
  assert.ok(!record.evidenceIds.includes("EVD-A6"));
  assert.ok(!record.evidenceIds.includes("EVD-A7"));
});

function fixture(overrides = {}) {
  return {
    reassessmentId: "RA-TP-A-FCD-1",
    dealId: "TP-A",
    eventId: "EVT-1",
    contextRunId: "CTX-RUN-1",
    forecastDistributionId: "FCD-1",
    triggeredAt: "2026-08-01T00:00:00Z",
    event: {
      eventId: "EVT-1", eventType: "TariffPolicy", title: "관세 발표", publisher: "관세청",
      releasedAt: "2026-08-01T00:00:00Z", facts: [], interpretations: [],
      evidenceIds: ["EVD-1"], confidence: 0.8, reviewStatus: "probable",
    },
    analogs: [],
    novelty: {
      nearestSimilarity: 0.4, analogCoverage: 0.3, ontologyCoverage: 1,
      unseenEntities: [], unseenRelations: [], status: "partially_covered",
    },
    intervalEffect: { widenedPct: 12, abstained: false, note: "구간을 12% 넓혔습니다." },
    assessment: {
      dealId: "TP-A", asOf: "2026-08-01T00:00:00Z",
      exposure: { currency: "USD", netAmount: 170000, direction: "receivable", dueDate: "2026-10-28" },
      forecast: { p10: 1300, p50: 1340, p90: 1380 },
      risk: { previousScore: null, currentScore: 61, severity: "caution", tail: "lower_receipt" },
      analogs: [], drivers: [], evidenceIds: ["EVD-1"], status: "conditional",
    },
    forecastSummary: {
      distributionId: "FCD-1", asOf: "2026-08-01T00:00:00Z", status: "calibrated",
      confidence: 0.6, provider: "mock-random-walk", isMock: true, disagreementScore: 0.1,
    },
    harness: null,
    ruleScore: { before: 52, after: 61, recomputed: true, reason: null },
    evidenceIds: ["EVD-1"],
    dataMode: "fixture",
    ...overrides,
  };
}

test("같은 reassessmentId 를 두 번 저장해도 1건이고 처음 값이 남는다", async () => {
  resetGraphStateForTests();
  await saveDealReassessment(fixture());
  await saveDealReassessment(fixture({ ruleScore: { before: 99, after: 99, recomputed: true, reason: null } }));

  const list = await listDealReassessments("TP-A");
  assert.equal(list.length, 1);
  assert.equal(list[0].ruleScoreAfter, 61);
});

test("목록은 최신순이고 상세는 payload 전문을 돌려준다", async () => {
  resetGraphStateForTests();
  await saveDealReassessment(fixture());
  await saveDealReassessment(
    fixture({
      reassessmentId: "RA-TP-A-FCD-2",
      forecastDistributionId: "FCD-2",
      triggeredAt: "2026-08-02T00:00:00Z",
    }),
  );

  const list = await listDealReassessments("TP-A");
  assert.equal(list.length, 2);
  assert.equal(list[0].reassessmentId, "RA-TP-A-FCD-2");
  assert.equal(list[0].eventTitle, "관세 발표");

  const detail = await getDealReassessment("TP-A", "RA-TP-A-FCD-1");
  assert.equal(detail?.intervalEffect.widenedPct, 12);
  assert.equal(await getDealReassessment("TP-B", "RA-TP-A-FCD-1"), null);
});

test("previousScore 는 직전 레코드의 currentScore 로 채워진다", async () => {
  resetGraphStateForTests();
  await saveDealReassessment(fixture());
  const second = fixture({
    reassessmentId: "RA-TP-A-FCD-2",
    forecastDistributionId: "FCD-2",
    triggeredAt: "2026-08-02T00:00:00Z",
  });
  second.assessment.risk.currentScore = 70;
  await saveDealReassessment(second);

  const list = await listDealReassessments("TP-A");
  assert.equal(list[0].previousScore, 61);
});

test("intervalEffect 는 구간 확대율과 보류 유발 여부를 분리해서 말한다", () => {
  const wide = intervalEffectOf(
    { intervalExpansionFactor: 1.18, status: "calibrated" },
    { status: "partially_covered" },
  );
  assert.equal(wide.widenedPct, 18);
  assert.equal(wide.abstained, false);
  assert.match(wide.note, /18%/);
  assert.match(wide.note, /분포를 만들지 않/);

  const held = intervalEffectOf(
    { intervalExpansionFactor: 1, status: "abstained" },
    { status: "novel" },
  );
  assert.equal(held.abstained, true);
  assert.match(held.note, /보류/);
});

test("buildReassessment 는 id 를 dealId·distributionId 로 결정적으로 만든다", () => {
  const record = buildReassessment({
    event: {
      eventId: "EVT-1", eventType: "TariffPolicy", title: "관세 발표",
      sourceIds: ["SRC-LIVE-INGEST"], releasedAt: "2026-08-01T00:00:00Z",
      facts: [], interpretations: [], evidenceIds: ["EVD-1"],
      confidence: 0.8, reviewStatus: "probable",
    },
    analogs: [],
    novelty: {
      nearestSimilarity: 0.4, analogCoverage: 0.3, ontologyCoverage: 1,
      unseenEntities: [], unseenRelations: [], status: "partially_covered",
    },
    forecast: {
      distributionId: "FCD-abc", asOf: "2026-08-01T00:00:00Z", status: "calibrated",
      confidence: 0.6, disagreementScore: 0.1, intervalExpansionFactor: 1.1,
      evidenceIds: ["EVD-1"],
    },
    provider: "mock-random-walk",
    isMock: true,
    leakageCheck: { passed: true, violations: [] },
    assessment: {
      dealId: "TP-A", asOf: "2026-08-01T00:00:00Z",
      exposure: { currency: "USD", netAmount: 1, direction: "receivable", dueDate: "2026-10-28" },
      forecast: { p10: 1, p50: 2, p90: 3 },
      risk: { previousScore: null, currentScore: 61, severity: "caution", tail: "lower_receipt" },
      analogs: [], drivers: [], evidenceIds: ["EVD-1"], status: "conditional",
    },
    contextRunId: "CTX-RUN-1",
    run: null,
    ruleScore: { before: null, after: null, recomputed: false, reason: "demo" },
    dataMode: "fixture",
    triggeredAt: "2026-08-01T01:00:00Z",
  });

  assert.equal(record.reassessmentId, "RA-TP-A-FCD-abc");
  assert.equal(record.event.publisher, "SRC-LIVE-INGEST");
  assert.equal(record.harness, null);
  assert.equal(record.ruleScore.recomputed, false);
  assert.ok(record.evidenceIds.includes("EVD-1"));
});

test("buildReassessment 의 id 는 reassessmentIdOf 와 항상 같다", () => {
  // Finding 3: RA-{dealId}-{distributionId} 를 손으로 세 군데(SSE payload,
  // snapshotTrigger, buildReassessment)에서 만들면 한 곳만 바뀌어도 조용히
  // 어긋난다. buildReassessment 가 내부적으로 reassessmentIdOf 를 쓰지 않고
  // 문자열을 직접 조립하도록 고치면 이 테스트가 깨져서 그 어긋남을 잡는다.
  const record = buildReassessment(buildReassessmentBaseInput());
  assert.equal(
    record.reassessmentId,
    reassessmentIdOf(record.dealId, record.forecastDistributionId),
  );
});

function agentRun(overrides = {}) {
  return {
    runId: "RUN-1",
    artifactId: "ART-1",
    startedAt: "2026-08-01T00:00:00Z",
    completedAt: "2026-08-01T00:05:00Z",
    candidate: {
      eventType: "TariffPolicy", title: "관세 발표", description: "관세 발표 요약",
      releasedAt: "2026-08-01T00:00:00Z", countries: [], currencies: [], indicators: [],
      policyDomains: [], tradeDomains: [], riskTypes: [], facts: [], interpretations: [],
      evidenceIds: ["EVD-1"], sourceReliability: 0.9, extractionConfidence: 0.9,
    },
    resolutions: [],
    mapping: { status: "mapped", mutations: [] },
    proposals: [
      {
        mutationId: "MUT-1", operation: "create_node", payload: {}, evidenceIds: ["EVD-1"],
        ontologyVersion: "v1", sourceArtifactId: "ART-1", idempotencyKey: "IDEMP-1",
        confidence: 0.9, riskLevel: "low", validationStatus: "valid", approvalStatus: "auto",
        validationChecks: {
          shaclEventShape: true, evidence: true, temporal: true, layerSeparation: true,
          factInterpretationSeparation: true, duplicateFree: true, conflictFree: true,
        },
      },
    ],
    committedMutationIds: ["MUT-1"],
    eventId: "EVT-1",
    status: "confirmed",
    abstainReason: null,
    stages: [
      { agent: "source_watcher", status: "completed", note: "ok", at: "2026-08-01T00:01:00Z" },
      { agent: "graph_commit_gate", status: "completed", note: "ok", at: "2026-08-01T00:05:00Z" },
    ],
    ...overrides,
  };
}

test("buildReassessment 는 run 이 있으면 harness 를 run·proposal 에서 그대로 조립한다", () => {
  const run = agentRun();
  const record = buildReassessment(buildReassessmentBaseInput({ run }));

  assert.ok(record.harness);
  assert.equal(record.harness.runId, "RUN-1");
  assert.deepEqual(record.harness.stages, run.stages);
  // mapping.status 가 "mapped" 이면 schema_extension_proposed 가 아니므로
  // concept 을 지어내지 않고 null 로 둔다.
  assert.equal(record.harness.ontology.concept, null);
  assert.equal(record.harness.ontology.status, "mapped");
  assert.deepEqual(record.harness.validationChecks, run.proposals[0].validationChecks);
  assert.equal(record.harness.approvalStatus, "auto");
  assert.equal(record.harness.riskLevel, "low");
});

test("buildReassessment 는 analog 을 최대 5건까지만 저장한다", () => {
  const record = buildReassessment(
    buildReassessmentBaseInput({
      analogs: [
        analog("A1", []), analog("A2", []), analog("A3", []), analog("A4", []),
        analog("A5", []), analog("A6", []), analog("A7", []),
      ],
    }),
  );

  assert.equal(record.analogs.length, 5);
});

test("demo ingest 는 거래별 재평가 레코드를 남긴다", async () => {
  resetGraphStateForTests();
  const result = await ingestDemoScenario("employment");
  assert.ok(result.analysis);

  const list = await listDealReassessments("DEMO-EXPORT-USDKRW");
  assert.equal(list.length, 1);
  assert.equal(list[0].eventId, result.analysis.event.eventId);
  assert.equal(list[0].isMock, true);
  // 영속 DealTwin 이 없으므로 규칙 점수는 재계산하지 않았다. 0 이나 무변화로
  // 뭉개지 않고 사유를 남긴다.
  assert.equal(list[0].ruleScoreRecomputed, false);

  const detail = await getDealReassessment("DEMO-EXPORT-USDKRW", list[0].reassessmentId);
  assert.ok(detail);
  assert.ok(detail.harness);
  assert.equal(detail.harness.stages.length >= 5, true);
  assert.equal(detail.harness.leakageCheck.passed, true);
  assert.match(detail.intervalEffect.note, /분포를 만들지 않/);
  assert.ok(detail.ruleScore.reason);
});

test("같은 demo 사건을 두 번 넣어도 재평가는 1건이다", async () => {
  resetGraphStateForTests();
  await ingestDemoScenario("logistics");
  await ingestDemoScenario("logistics");
  const list = await listDealReassessments("DEMO-EXPORT-USDKRW");
  assert.equal(list.length, 1);
});

test("온톨로지 밖 사건은 재평가 레코드를 만들지 않는다", async () => {
  resetGraphStateForTests();
  const result = await ingestDemoScenario("novel");
  assert.equal(result.analysis, null);
  assert.equal((await listDealReassessments("DEMO-EXPORT-USDKRW")).length, 0);
});

test("DB 미설정이면 규칙 점수 궤적은 빈 배열이다 (0 을 지어내지 않는다)", async () => {
  assert.deepEqual(await listRiskSnapshots("TP-A"), []);
});
