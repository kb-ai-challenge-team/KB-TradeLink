import assert from "node:assert/strict";
import test from "node:test";

import {
  assessNovelty,
  findPartialAnalogsForCandidate,
} from "../lib/tradegraph/analog.ts";
import { tradeGraphConfig } from "../lib/tradegraph/config.ts";
import { createDemoArtifact } from "../lib/tradegraph/demo-fixtures.ts";
import { ensembleForecast } from "../lib/tradegraph/forecast.ts";
import { resetGraphStateForTests } from "../lib/tradegraph/repository.ts";

const horizons = [1, 5, 10, 20, 30, 60, 90];

function frame(marketConfirmation = 0) {
  return {
    frameId: `CVF-SAFETY-${marketConfirmation}`,
    asOf: "2026-07-31T00:00:00Z",
    analysisClock: {
      eventReleasedAt: "2026-07-31T00:00:00Z",
      requestedAnalysisAsOf: null,
      policy: "event_release_default",
      forecastStartsAt: "2026-08-03",
    },
    targetSeries: ["USDKRW"],
    historicalCovariates: [
      {
        name: "market_confirmation_score",
        timestamps: ["2026-07-31"],
        values: [marketConfirmation],
        availability: "historical",
        metadata: { observedAt: "2026-07-31T00:00:00Z" },
      },
    ],
    knownFutureCovariates: [],
    sourceEventIds: ["EVT-CURRENT"],
    evidenceIds: ["EVD-CURRENT"],
    featureRegistryVersion: "0.2.0",
    leakageCheck: { passed: true, violations: [] },
  };
}

function conditional(inputFrame) {
  return {
    modelName: "mock-random-walk",
    modelVersion: "fixture-v1",
    generatedAt: "2026-07-31T00:00:00Z",
    asOf: inputFrame.asOf,
    horizonDays: horizons,
    quantiles: horizons.map((horizon) => ({
      timestamp: `2026-08-${String(Math.min(28, horizon + 1)).padStart(2, "0")}`,
      p10: 1_280,
      p50: 1_300,
      p90: 1_320,
    })),
    diagnostics: {
      inputCompleteness: 1,
      modelConfidence: 0,
      provider: "mock",
      isMock: true,
    },
    evidenceIds: inputFrame.evidenceIds,
    covariateFrameId: inputFrame.frameId,
  };
}

function analog(totalSimilarity) {
  return {
    eventId: "EVT-ANALOG",
    title: "Historical event",
    eventTime: "2025-01-01T00:00:00Z",
    totalSimilarity,
    retrievalTier:
      totalSimilarity >= tradeGraphConfig.similarityThreshold
        ? "eligible"
        : "partial_candidate",
    similarityThreshold: tradeGraphConfig.similarityThreshold,
    similarityBreakdown: {
      ontology: 0.5,
      graphPath: 0.5,
      regime: 0.5,
      policy: 0.5,
      semantic: 0.5,
      entity: 0.5,
      temporal: 0.5,
      evidence: 0.5,
    },
    commonGraphPaths: [],
    differences: ["partial context"],
    evidenceIds: ["EVD-ANALOG"],
    outcomeAvailability: "partial",
  };
}

test("relaxed analog candidate below configured threshold forces final abstention", async () => {
  const inputFrame = frame();
  const partial = analog(Math.max(0, tradeGraphConfig.similarityThreshold - 0.01));
  const novelty = assessNovelty(null, [partial]);
  assert.equal(partial.retrievalTier, "partial_candidate");
  assert.equal(novelty.status, "novel");
  assert.equal(novelty.analogCoverage, 0);

  const result = await ensembleForecast({
    frame: inputFrame,
    conditional: conditional(inputFrame),
    outcomes: [],
    analogs: [partial],
    novelty,
  });
  assert.equal(result.status, "abstained");
  assert.match(result.abstainReason, /최고 유사도/);
  assert.match(result.abstainReason, /설정 임계치/);
  assert.ok(result.components.some((component) => component.name === "mock"));
  assert.ok(result.components.every((component) => component.name !== "chronos"));
});

test("opposite analog responses and market-confirmation conflict are explicit abstention reasons", async () => {
  const inputFrame = frame(0.7);
  const eligible = analog(Math.min(1, tradeGraphConfig.similarityThreshold + 0.2));
  const outcome = {
    horizonBusinessDays: 5,
    sampleCount: 4,
    weightedSampleCount: 2.4,
    fxReturn: { p10: -0.02, p50: -0.006, p90: 0.015 },
    realizedVolatility: { beforeMedian: 0.1, afterMedian: 0.15, deltaMedian: 0.05 },
    maxAdverseExcursion: { p50: 0.01, p90: 0.02 },
    maxFavorableExcursion: { p50: 0.01, p90: 0.02 },
    confidence: 0.5,
    status: "available",
    dataMode: "fixture",
    limitations: [],
  };
  const result = await ensembleForecast({
    frame: inputFrame,
    conditional: conditional(inputFrame),
    outcomes: [outcome],
    analogs: [eligible],
    novelty: {
      nearestSimilarity: eligible.totalSimilarity,
      analogCoverage: 0.5,
      ontologyCoverage: 1,
      unseenEntities: [],
      unseenRelations: [],
      status: "partially_covered",
    },
  });
  assert.equal(result.status, "abstained");
  assert.match(result.abstainReason, /시장반응 방향이 서로 반대/);
  assert.match(result.abstainReason, /시장 확인 신호.*상충/);
  assert.ok(result.intervalExpansionFactor > 1.4);
});

test("out-of-ontology candidate gets axis-level evidence without a synthetic event", async () => {
  resetGraphStateForTests();
  const candidate = createDemoArtifact("novel").structuredEvent;
  assert.ok(candidate);
  const result = await findPartialAnalogsForCandidate(candidate);

  assert.equal(result.novelty.status, "out_of_ontology");
  assert.equal(result.novelty.ontologyCoverage, 0);
  assert.ok(result.candidates.length > 0);
  assert.ok(result.candidates.every((item) => item.eventId.startsWith("EVT-")));
  assert.ok(
    result.candidates.some((item) =>
      item.matchedAxes.some((axis) =>
        ["policy_domain", "supply_chain", "risk_mechanism"].includes(axis),
      ),
    ),
  );
  assert.ok(result.evidenceIds.length > 0);
  assert.ok(result.limitations.some((note) => note.includes("합성 역사 사건")));
});
