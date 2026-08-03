import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import {
  reconcileTemporal,
  resolveEntities,
  runAgentHarness,
  validateMutations,
} from "../lib/tradegraph/agent-harness.ts";
import { buildGraphView } from "../app/graph/model.ts";
import { loadBaseGraph } from "../lib/tradegraph/base-loader.ts";
import { createDemoArtifact } from "../lib/tradegraph/demo-fixtures.ts";
import {
  resolveTradeGraphDemoTwin,
  tradeGraphDemoHedgeMarketData,
} from "../lib/tradegraph/demo-deal.ts";
import { assessDealRisk } from "../lib/tradegraph/deal-risk.ts";
import { calculateHistoricalOutcomes } from "../lib/tradegraph/event-study.ts";
import {
  compileCovariateFrame,
  validateCovariateLeakage,
} from "../lib/tradegraph/kg2ts.ts";
import {
  graphState,
  commitProposal,
  listDomainEvents,
  listSignals,
  resetGraphStateForTests,
  saveProposal,
} from "../lib/tradegraph/repository.ts";
import { ingestDemoScenario } from "../lib/tradegraph/service.ts";

test("DB-free Hedge Lab fixture is restricted to known demo IDs and demo/test modes", () => {
  const twin = resolveTradeGraphDemoTwin("DEMO-EXPORT-USDKRW", "demo");
  assert.ok(twin);
  assert.equal(twin.identity.dealId, "DEMO-EXPORT-USDKRW");
  assert.equal(twin.governance.sources[0].sourceId, "TRADEGRAPH_DEMO_FIXTURE");
  assert.equal(twin.governance.approvals.length, 0);
  assert.equal(resolveTradeGraphDemoTwin("DEMO-UNKNOWN", "demo"), null);
  assert.equal(resolveTradeGraphDemoTwin("DEMO-EXPORT-USDKRW", "live"), null);
  assert.equal(resolveTradeGraphDemoTwin("DEMO-EXPORT-USDKRW", "mixed"), null);

  const market = tradeGraphDemoHedgeMarketData();
  assert.ok(market.series.logReturns.length >= 250);
  assert.equal(market.series.provenance.qualityFlag, "missing");
  assert.match(market.series.provenance.sourceId, /SYNTHETIC.*FIXTURE/);
  assert.ok(market.series.dates.every((date) => date <= "2026-07-30"));
});

test("Base Graph manifest, counts and layer separation load", async () => {
  resetGraphStateForTests();
  const base = await loadBaseGraph();
  // 기본 경로가 가리키는 판본의 실제 개수다. 판본을 올릴 때 이 숫자도 같이 올린다 —
  // 개수를 느슨하게 두면 레지스트리가 반쯤 실린 채로도 테스트가 통과한다.
  assert.equal(base.version, "0.4.0");
  assert.deepEqual(base.validation.criticalErrors, []);
  assert.deepEqual(base.validation.warnings, []);
  assert.equal(base.entities.length, 108);
  assert.equal(base.events.length, 253);
  assert.equal(base.observations.length, 232);
  assert.equal(base.relations.length, 2634);
  assert.equal(base.evidence.length, 237);
  assert.equal(base.systemProvenance.length, 1);
  assert.ok(base.events.every((event) => event.graphLayer === "historical_domain"));
  assert.ok(
    base.systemProvenance.every(
      (event) =>
        !event.eligibleForHistoricalDomainTimeline &&
        !event.eligibleForRiskPropagation &&
        !event.eligibleForSignalFeed &&
        !event.eligibleForChronosCovariate,
    ),
  );
});

test("graph figure draws every relation between nodes and keeps evidence as a separate layer", async () => {
  const load = await buildGraphView();
  assert.equal(load.ok, true);
  const view = load.view;

  const base = await loadBaseGraph();
  const nodeIds = new Set([
    ...base.entities.map((entity) => entity.entityId),
    ...base.events.map((event) => event.eventId),
    ...base.observations.map((observation) => observation.observationId),
  ]);
  const evidenceIds = new Set(base.evidence.map((item) => item.evidenceId));

  // 도식이 관계를 조용히 빠뜨리지 않는지 본다. 화면이 셀 수 있는 유일한 진실은
  // 레지스트리이므로, 여기서 다시 세어 화면 숫자와 맞춘다.
  const semantic = base.relations.filter(
    (relation) => nodeIds.has(relation.fromEntityId) && nodeIds.has(relation.toEntityId),
  );
  const nodeToEvidence = base.relations.filter(
    (relation) => nodeIds.has(relation.fromEntityId) && evidenceIds.has(relation.toEntityId),
  );
  assert.equal(view.drawn.nodes, nodeIds.size);
  assert.equal(view.drawn.edges, semantic.length);
  assert.equal(view.edges.length, semantic.length);
  assert.equal(view.omitted.unclassifiedRelations, 0);

  // 근거는 기본 도식에 섞이지 않는다. 섞이면 도메인 관계 수가 부풀어 화면이
  // "이만큼 얽혀 있다"고 과장한다.
  assert.ok(view.nodes.every((node) => node.group !== "evidence"));
  assert.ok(view.edges.every((edge) => edge.relationType !== "SUPPORTED_BY"));
  assert.equal(view.evidence.nodes.length, base.evidence.length);
  assert.equal(view.evidence.edges.length, nodeToEvidence.length);
  assert.equal(view.omitted.evidenceEdgesFromNode, nodeToEvidence.length);
  assert.ok(
    view.evidence.edges.every((edge) => evidenceIds.has(edge.to) && nodeIds.has(edge.from)),
  );

  // 관계가 있는 노드는 관계 그림 안에, 없는 노드는 구분선 아래 띠에 있어야 한다.
  // 자리로 뜻을 말하는 그림이라 이게 어긋나면 화면이 거짓말을 한다.
  const linked = view.nodes.filter((node) => node.degree > 0);
  const unlinked = view.nodes.filter((node) => node.degree === 0);
  assert.equal(linked.length + unlinked.length, view.nodes.length);
  if (unlinked.length === 0) {
    assert.equal(view.trayTop, null);
  } else {
    assert.ok(view.trayTop !== null);
    assert.ok(linked.every((node) => node.y < view.trayTop));
    assert.ok(unlinked.every((node) => node.y > view.trayTop));
  }

  // 같은 파일이면 같은 그림. 좌표가 레지스트리의 순수 함수라는 약속이 깨지면
  // 어제 본 그래프와 오늘 본 그래프를 비교할 수 없다.
  const again = await buildGraphView();
  assert.equal(again.ok, true);
  assert.deepEqual(again.view.nodes, view.nodes);
  assert.deepEqual(again.view.evidence.nodes, view.evidence.nodes);
});

test("high-risk entity resolution never auto-merges an exact string", async () => {
  resetGraphStateForTests();
  const candidate = structuredClone(createDemoArtifact("employment").structuredEvent);
  candidate.riskTypes = ["SanctionsRisk"];
  candidate.participants = ["Federal Reserve System"];
  const resolutions = await resolveEntities(candidate);
  const federalReserve = resolutions.find((item) => item.mention === "Federal Reserve System");
  assert.equal(federalReserve?.decision, "POSSIBLY_SAME_AS");
  assert.equal(federalReserve?.highRisk, true);
});

test("temporal reconciler separates announcement and future effectiveness", () => {
  const candidate = createDemoArtifact("tariff").structuredEvent;
  assert.ok(candidate);
  assert.deepEqual(reconcileTemporal(candidate), []);
  assert.ok(Date.parse(candidate.validFrom) > Date.parse(candidate.releasedAt));
  assert.equal(candidate.properties.temporalSemantics, "ANNOUNCES");
  assert.equal(candidate.properties.legalEffectStatus, "announced_not_effective");
});

test("demo employment flows through commit, analog, KG2TS, provider, ensemble and signals", async () => {
  resetGraphStateForTests();
  const result = await ingestDemoScenario("employment");
  assert.equal(result.run.status, "conditional");
  assert.ok(result.run.eventId);
  assert.ok(result.run.committedMutationIds.length >= 1);
  assert.ok(result.run.proposals.every((proposal) => proposal.validationStatus === "valid"));
  assert.ok(result.analysis);
  assert.ok(result.analysis.analogs.length >= 3);
  assert.ok(
    result.analysis.analogs.every(
      (analog) =>
        !analog.eventId.startsWith("SYS-") &&
        Object.values(analog.similarityBreakdown).every(
          (score) => score >= 0 && score <= 1,
        ) &&
        analog.differences.length > 0,
    ),
  );
  assert.ok(
    result.analysis.outcomes.every(
      (outcome) =>
        outcome.dataMode === "fixture" &&
        outcome.limitations.some((note) => note.includes("합성 USD/KRW fixture")),
    ),
  );
  assert.equal(result.analysis.covariateFrame.leakageCheck.passed, true);
  const surpriseFeature = result.analysis.covariateFrame.historicalCovariates.find(
    (column) => column.name === "employment_surprise_z",
  );
  assert.ok(surpriseFeature);
  assert.ok(surpriseFeature.values.slice(0, -1).every((value) => value === 0));
  const marketConfirmation = result.analysis.covariateFrame.historicalCovariates.find(
    (column) => column.name === "market_confirmation_score",
  );
  assert.equal(
    marketConfirmation?.metadata.observedAt,
    result.analysis.event.properties.marketConfirmationObservedAt,
  );
  assert.equal(result.analysis.conditionalForecast.modelName, "mock-random-walk");
  assert.equal(result.analysis.conditionalForecast.diagnostics.isMock, true);
  assert.ok(
    result.analysis.forecast.components.some(
      (component) => component.name === "mock" && component.weight === 0,
    ),
  );
  assert.ok(
    result.analysis.forecast.components.every((component) => component.name !== "chronos"),
  );
  const exportRisk = result.analysis.dealRisks.find(
    (assessment) => assessment.exposure.direction === "receivable",
  );
  const importRisk = result.analysis.dealRisks.find(
    (assessment) => assessment.exposure.direction === "payable",
  );
  assert.equal(exportRisk?.risk.tail, "lower_receipt");
  assert.equal(importRisk?.risk.tail, "upper_payment");
  assert.match(
    result.signals.find((signal) => signal.dealId === exportRisk?.dealId)?.title ?? "",
    /하단 수취위험/,
  );
  assert.match(
    result.signals.find((signal) => signal.dealId === importRisk?.dealId)?.title ?? "",
    /상단 지급위험/,
  );
});

test("duplicate Artifact is idempotent and reuses the committed event", async () => {
  resetGraphStateForTests();
  const first = await ingestDemoScenario("logistics");
  const second = await ingestDemoScenario("logistics");
  assert.ok(first.analysis);
  assert.ok(second.analysis);
  assert.equal(second.reusedCommittedEvent, true);
  const state = await graphState();
  assert.equal(
    [...state.events.values()].filter((event) => event.eventId === first.analysis.event.eventId)
      .length,
    1,
  );
});

test("out-of-ontology complex event proposes extension and abstains without commit", async () => {
  resetGraphStateForTests();
  const result = await ingestDemoScenario("novel");
  assert.equal(result.analysis, null);
  assert.equal(result.run.eventId, null);
  assert.equal(result.run.status, "abstained");
  assert.equal(result.run.mapping.status, "schema_extension_proposed");
  assert.equal(result.novelty.status, "out_of_ontology");
  assert.ok(result.partialAnalogSearch);
  assert.ok(result.partialAnalogSearch.candidates.length > 0);
  assert.ok(
    result.partialAnalogSearch.limitations.some((note) => note.includes("합성 역사 사건")),
  );
  assert.ok(result.novelty.nearestSimilarity > 0);
  assert.equal(result.signals[0].status, "abstained");
  assert.match(result.signals[0].modelResult, /생성하지 않았습니다/);
});

test("future actual/surprise covariate fails leakage guard", () => {
  const violations = validateCovariateLeakage({
    frameId: "CVF-TEST",
    asOf: "2026-07-31T00:00:00Z",
    targetSeries: ["USDKRW"],
    historicalCovariates: [],
    knownFutureCovariates: [
      {
        name: "future_actual_policy_rate",
        timestamps: ["2026-08-03"],
        values: [3.5],
        availability: "known_future",
        metadata: { knownAt: "2026-07-31T00:00:00Z" },
      },
    ],
    sourceEventIds: [],
    evidenceIds: [],
    featureRegistryVersion: "0.2.0",
    leakageCheck: { passed: true, violations: [] },
  });
  assert.ok(violations.some((item) => item.includes("미래 실제값")));
});

function temporalCovariateInput(properties = {}) {
  return {
    event: {
      eventId: "EVT-TEMPORAL-CUTOFF",
      graphLayer: "historical_domain",
      eventType: "EconomicDataRelease",
      title: "시간 경계 테스트 사건",
      description: "발표 이후 시장 확인을 분리합니다.",
      eventTime: "2026-07-31T12:00:00Z",
      releasedAt: "2026-07-31T12:00:00Z",
      validFrom: null,
      validTo: null,
      countries: ["US", "KR"],
      currencies: ["USD", "KRW"],
      indicators: [],
      policyDomains: [],
      tradeDomains: [],
      riskTypes: ["FXRisk"],
      participants: [],
      facts: [],
      interpretations: [],
      sourceIds: ["SRC-TEMPORAL"],
      evidenceIds: ["EVD-TEMPORAL"],
      confidence: 0.9,
      reviewStatus: "approved",
      properties,
      recordedAt: "2026-07-31T12:00:01Z",
    },
    analogs: [],
    outcomes: [],
    novelty: {
      nearestSimilarity: 0.5,
      analogCoverage: 0,
      ontologyCoverage: 1,
      unseenEntities: [],
      unseenRelations: [],
      status: "partially_covered",
    },
    horizonBusinessDays: 5,
  };
}

test("KG2TS defaults to release cutoff and only admits post-release confirmation with explicit analysisAsOf", () => {
  const input = temporalCovariateInput({
    marketConfirmation: 0.72,
    marketConfirmationObservedAt: "2026-07-31T13:00:00Z",
    marketConfirmationKnownAt: "2026-07-31T13:05:00Z",
    marketConfirmationEvidenceIds: ["EVD-MARKET-CONFIRMATION"],
  });

  const releaseFrame = compileCovariateFrame(input);
  assert.equal(releaseFrame.asOf, "2026-07-31T12:00:00.000Z");
  assert.equal(releaseFrame.analysisClock.policy, "event_release_default");
  assert.equal(
    releaseFrame.historicalCovariates.some(
      (column) => column.name === "market_confirmation_score",
    ),
    false,
  );

  const confirmedFrame = compileCovariateFrame({
    ...input,
    analysisAsOf: "2026-07-31T13:10:00Z",
  });
  const confirmation = confirmedFrame.historicalCovariates.find(
    (column) => column.name === "market_confirmation_score",
  );
  assert.ok(confirmation);
  assert.equal(confirmation.metadata.observedAt, "2026-07-31T13:00:00Z");
  assert.equal(confirmation.metadata.knownAt, "2026-07-31T13:05:00Z");
  assert.deepEqual(confirmation.metadata.sourceEvidenceIds, [
    "EVD-MARKET-CONFIRMATION",
  ]);
  assert.equal(confirmedFrame.analysisClock.policy, "explicit_analysis_as_of");
  assert.equal(confirmedFrame.analysisClock.forecastStartsAt, "2026-08-03");
  assert.ok(
    confirmedFrame.knownFutureCovariates.every((column) =>
      column.timestamps.every(
        (timestamp) => timestamp > confirmedFrame.asOf.slice(0, 10),
      ),
    ),
  );
  assert.equal(confirmedFrame.leakageCheck.passed, true);
});

test("KG2TS excludes confirmation when either observedAt or knownAt is beyond analysisAsOf", () => {
  for (const properties of [
    {
      marketConfirmation: 0.7,
      marketConfirmationObservedAt: "2026-07-31T12:30:00Z",
      marketConfirmationKnownAt: "2026-07-31T14:00:00Z",
    },
    {
      marketConfirmation: 0.7,
      marketConfirmationObservedAt: "2026-07-31T14:00:00Z",
      marketConfirmationKnownAt: "2026-07-31T12:30:00Z",
    },
  ]) {
    const frame = compileCovariateFrame({
      ...temporalCovariateInput(properties),
      analysisAsOf: "2026-07-31T13:00:00Z",
    });
    assert.equal(
      frame.historicalCovariates.some(
        (column) => column.name === "market_confirmation_score",
      ),
      false,
    );
    assert.equal(frame.leakageCheck.passed, true);
  }
});

test("KG2TS rejects an analysis cutoff before the event release", () => {
  assert.throws(
    () =>
      compileCovariateFrame({
        ...temporalCovariateInput(),
        analysisAsOf: "2026-07-31T11:59:59Z",
      }),
    /event\.releasedAt보다 이를 수 없습니다/,
  );
});

test("deal payment known-future covariate requires knownAt and nonempty evidence", () => {
  const unsafe = compileCovariateFrame({
    ...temporalCovariateInput(),
    analysisAsOf: "2026-07-31T13:00:00Z",
    dueDate: "2026-08-28",
    dueDateKnownAt: "2026-07-31T12:30:00Z",
    dueDateEvidenceIds: ["  "],
  });
  assert.equal(unsafe.leakageCheck.passed, false);
  assert.ok(
    unsafe.leakageCheck.violations.some((violation) =>
      violation.includes("비어 있지 않은 계약 근거 evidence"),
    ),
  );
  assert.equal(
    unsafe.knownFutureCovariates.some(
      (column) => column.name === "deal_payment_date",
    ),
    false,
  );

  const futureKnowledge = compileCovariateFrame({
    ...temporalCovariateInput(),
    analysisAsOf: "2026-07-31T13:00:00Z",
    dueDate: "2026-08-28",
    dueDateKnownAt: "2026-08-01T00:00:00Z",
    dueDateEvidenceIds: ["EVD-DEAL-SCHEDULE"],
  });
  assert.equal(futureKnowledge.leakageCheck.passed, false);
  assert.ok(
    futureKnowledge.leakageCheck.violations.some((violation) =>
      violation.includes("dueDateKnownAt이 analysisAsOf 이후"),
    ),
  );
  assert.equal(
    futureKnowledge.knownFutureCovariates.some(
      (column) => column.name === "deal_payment_date",
    ),
    false,
  );

  const safe = compileCovariateFrame({
    ...temporalCovariateInput(),
    analysisAsOf: "2026-07-31T13:00:00Z",
    horizonBusinessDays: 30,
    dueDate: "2026-08-28",
    dueDateKnownAt: "2026-07-31T12:30:00Z",
    dueDateEvidenceIds: ["EVD-DEAL-SCHEDULE"],
  });
  const paymentDate = safe.knownFutureCovariates.find(
    (column) => column.name === "deal_payment_date",
  );
  assert.equal(safe.leakageCheck.passed, true);
  assert.ok(paymentDate);
  assert.deepEqual(paymentDate.metadata.sourceEvidenceIds, ["EVD-DEAL-SCHEDULE"]);
  assert.equal(
    paymentDate.values[paymentDate.timestamps.indexOf("2026-08-28")],
    1,
  );
});

test("event study excludes an analog until its full post-event volatility window is known", () => {
  const series = [];
  const cursor = new Date("2025-12-01T00:00:00Z");
  while (series.length < 70) {
    if (![0, 6].includes(cursor.getUTCDay())) {
      series.push({
        date: cursor.toISOString().slice(0, 10),
        rate: 1_300 + series.length,
      });
    }
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  const event = {
    eventId: "EVT-LEAKAGE-REGRESSION",
    releasedAt: "2026-01-12T16:00:00+09:00",
  };
  const analog = {
    eventId: event.eventId,
    totalSimilarity: 0.8,
  };
  const early = calculateHistoricalOutcomes(
    [analog],
    new Map([[event.eventId, event]]),
    {
      horizons: [1],
      series,
      dataMode: "fixture",
      knowledgeCutoff: "2026-01-16T23:59:59+09:00",
    },
  );
  assert.equal(early[0].sampleCount, 0);

  const mature = calculateHistoricalOutcomes(
    [analog],
    new Map([[event.eventId, event]]),
    {
      horizons: [1],
      series,
      dataMode: "fixture",
      knowledgeCutoff: "2026-02-28T23:59:59+09:00",
    },
  );
  assert.equal(mature[0].sampleCount, 1);
});

test("deal risk adapter uses lower receipt tail for export and upper payment tail for import", () => {
  const forecast = {
    distributionId: "FCD-TEST",
    asOf: "2026-07-31T00:00:00Z",
    horizonDays: [20],
    quantiles: [{ timestamp: "2026-08-28", p10: 1300, p50: 1400, p90: 1550 }],
    components: [],
    disagreementScore: 0.1,
    intervalExpansionFactor: 1,
    calibration: { method: "test", coverage: null, sampleCount: 0 },
    evidenceIds: ["EVD-TEST"],
    confidence: 0.6,
    status: "calibrated",
  };
  const novelty = {
    nearestSimilarity: 0.7,
    analogCoverage: 0.8,
    ontologyCoverage: 1,
    unseenEntities: [],
    unseenRelations: [],
    status: "partially_covered",
  };
  const common = {
    currency: "USD",
    dueDate: "2026-08-28",
    netAmount: 100_000,
    direction: "export",
  };
  const receivable = assessDealRisk({
    deal: {
      ...common,
      dealId: "EXP",
      exposureDirection: "receivable",
    },
    forecast,
    analogs: [],
    novelty,
  });
  const payable = assessDealRisk({
    deal: {
      ...common,
      dealId: "IMP",
      direction: "import",
      exposureDirection: "payable",
    },
    forecast,
    analogs: [],
    novelty,
  });
  assert.equal(receivable.risk.tail, "lower_receipt");
  assert.equal(receivable.risk.var, 10_000_000);
  assert.equal(payable.risk.tail, "upper_payment");
  assert.equal(payable.risk.var, 15_000_000);

  const mismatched = assessDealRisk({
    deal: {
      ...common,
      dealId: "MISMATCH",
      direction: "import",
      exposureDirection: "receivable",
    },
    forecast,
    analogs: [],
    novelty,
  });
  assert.equal(mismatched.status, "abstained");
  assert.match(mismatched.abstainReason, /deal_direction_exposure_mismatch/);

  const halfHedged = assessDealRisk({
    deal: {
      ...common,
      dealId: "HALF-HEDGED",
      exposureDirection: "receivable",
      currentHedgeRatio: 0.5,
    },
    forecast,
    analogs: [],
    novelty,
  });
  assert.equal(halfHedged.exposure.netAmount, 50_000);
  assert.equal(halfHedged.risk.var, 5_000_000);

  const outsideHorizon = assessDealRisk({
    deal: {
      ...common,
      dealId: "OUTSIDE-HORIZON",
      dueDate: "2027-01-15",
      exposureDirection: "receivable",
      previousScore: 41,
    },
    forecast,
    analogs: [],
    novelty,
  });
  assert.equal(outsideHorizon.status, "abstained");
  assert.equal(outsideHorizon.forecast, null);
  assert.equal(outsideHorizon.risk.currentScore, null);
  assert.equal(outsideHorizon.risk.previousScore, 41);
  assert.match(outsideHorizon.abstainReason, /outside_forecast_horizon/);
});

test("high-risk resolution forces the mutation into human review", async () => {
  resetGraphStateForTests();
  const artifact = createDemoArtifact("employment");
  artifact.artifactId = "ART-DEMO-HIGH-RISK-REVIEW";
  artifact.structuredEvent = structuredClone(artifact.structuredEvent);
  artifact.structuredEvent.title = "제재 대상 거래처 관련 고용 발표";
  artifact.structuredEvent.riskTypes = ["SanctionsRisk"];
  artifact.structuredEvent.participants = ["Federal Reserve System"];
  artifact.content = JSON.stringify(artifact.structuredEvent);
  artifact.contentHash = createHash("sha256").update(artifact.content).digest("hex");
  const run = await runAgentHarness(artifact);
  assert.equal(run.status, "pending_review");
  assert.equal(run.eventId, null);
  assert.equal(run.committedMutationIds.length, 0);
  assert.ok(
    run.proposals.every(
      (proposal) =>
        proposal.riskLevel === "critical" &&
        proposal.approvalStatus === "pending_review",
    ),
  );
});

test("commit gate rejects a forged stored proposal and unsupported operation", async () => {
  resetGraphStateForTests();
  const result = await ingestDemoScenario("logistics");
  const original = result.run.proposals[0];
  const forged = structuredClone(original);
  forged.payload.event.title = "forged title";
  assert.equal(await commitProposal(forged), false);

  const unsupported = {
    ...structuredClone(original),
    mutationId: "MUT-UNSUPPORTED-TEST",
    operation: "create_relation",
    payload: { from: "A", to: "B", relationType: "SAME_AS" },
    idempotencyKey: "unsupported-operation-test",
  };
  await saveProposal(unsupported);
  assert.equal(await commitProposal(unsupported), false);
});

test("system provenance never appears in runtime domain event or signal feed", async () => {
  resetGraphStateForTests();
  await ingestDemoScenario("employment");
  const events = await listDomainEvents();
  const signals = await listSignals();
  assert.ok(events.every((event) => !event.eventId.startsWith("SYS-")));
  assert.ok(signals.every((signal) => !signal.eventId?.startsWith("SYS-")));
  const severityRank = { critical: 4, caution: 3, watch: 2, low: 1 };
  for (let index = 1; index < signals.length; index += 1) {
    assert.ok(severityRank[signals[index - 1].severity] >= severityRank[signals[index].severity]);
  }
});

test("같은 시각·같은 국가라도 지표가 다르면 충돌이 아니다", async () => {
  resetGraphStateForTests();
  // MarketObservationEvent 는 UST2Y·VIX 를 한 타입으로 묶고 일별 관측을 모두
  // T00:00 로 발표한다. 대상을 안 보면 서로 무관한 지표가 항상 충돌로 찍히고,
  // 그 제안은 commitProposal 의 every(Boolean) 을 통과하지 못해 영구 보류된다.
  const state = await graphState();
  const at = "2026-07-30T00:00:00.000Z";
  const base = {
    graphLayer: "historical_domain", eventType: "MarketObservationEvent",
    description: "", eventTime: at, releasedAt: at, validFrom: null, validTo: null,
    countries: ["US"], currencies: [], indicators: [], policyDomains: [],
    tradeDomains: [], riskTypes: [], participants: [], interpretations: [],
    sourceIds: ["SRC-LIVE-INGEST"], evidenceIds: ["EVD-X"], confidence: 0.7,
    reviewStatus: "probable", properties: {}, recordedAt: at,
  };
  state.events.set("EVT-UST", {
    ...base, eventId: "EVT-UST", title: "미국 국채 2년물 금리",
    facts: [{ indicatorId: "UST2Y", name: "미국 국채 2년물", value: 4.23 }],
  });
  state.evidence.set("EVD-X", { evidenceId: "EVD-X" });

  const artifact = { artifactId: "ART-X", evidenceId: "EVD-X", contentHash: "h" };
  const mutationFor = (facts) => ({
    mutationId: "MUT-X", operation: "create_node",
    payload: { nodeType: "DomainEvent", event: { ...base, eventId: "EVT-NEW", title: "새 관측", facts } },
    evidenceIds: ["EVD-X"], ontologyVersion: "v0.2", sourceArtifactId: "ART-X",
    idempotencyKey: "k", confidence: 0.71, riskLevel: "medium",
    validationStatus: "pending", approvalStatus: "auto",
  });
  const candidate = (facts) => ({
    eventType: "MarketObservationEvent", title: "새 관측", releasedAt: at,
    countries: ["US"], currencies: [], indicators: [], policyDomains: [],
    tradeDomains: [], riskTypes: [], facts, interpretations: [],
    evidenceIds: ["EVD-X"], sourceReliability: 0.95, extractionConfidence: 0.75,
  });

  // 다른 지표(VIX) → 충돌 아님
  const vixFacts = [{ indicatorId: "VIX", name: "CBOE 변동성지수", value: 17.09 }];
  const [vix] = await validateMutations(artifact, candidate(vixFacts), [mutationFor(vixFacts)], []);
  assert.equal(vix.validationChecks.conflictFree, true, "다른 지표가 충돌로 찍혔다");

  // 같은 지표인데 값이 다름 → 여전히 충돌
  const clash = [{ indicatorId: "UST2Y", name: "미국 국채 2년물", value: 9.99 }];
  const [same] = await validateMutations(artifact, candidate(clash), [mutationFor(clash)], []);
  assert.equal(same.validationChecks.conflictFree, false, "같은 지표의 값 불일치를 놓쳤다");
});
