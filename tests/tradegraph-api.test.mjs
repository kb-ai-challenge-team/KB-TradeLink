import assert from "node:assert/strict";
import test from "node:test";

const baseUrl = process.env.TEST_BASE_URL;

function assertEnvelope(body) {
  assert.equal(typeof body.asOf, "string");
  assert.ok(["live", "mixed", "fixture"].includes(body.dataMode));
  assert.ok(Array.isArray(body.evidenceIds));
  assert.equal(typeof body.confidence, "number");
  assert.equal(typeof body.status, "string");
  assert.ok("abstainReason" in body);
  assert.ok("data" in body);
}

async function json(path, init) {
  const response = await fetch(new URL(path, baseUrl), init);
  const body = await response.json();
  assertEnvelope(body);
  assert.ok(response.ok, `${path}: ${response.status} ${JSON.stringify(body).slice(0, 300)}`);
  return body;
}

test(
  "TradeGraph HTTP demo covers ingest → analog → forecast → risk → signals and abstention",
  { skip: !baseUrl, timeout: 30_000 },
  async () => {
    const health = await json("/api/tradegraph/health");
    assert.equal(health.data.baseGraph.version, "0.2.0");
    assert.equal(health.data.baseGraph.validation.criticalErrors.length, 0);
    assert.equal(health.data.layerGuards.systemEventsEligibleForAnalogs, 0);

    const demo = await json("/api/tradegraph/ingest/demo", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ scenario: "employment" }),
    });
    const eventId = demo.data.analysis?.event?.eventId;
    assert.ok(eventId, "employment demo committed event가 없다");
    assert.ok(demo.data.analysis.analogs.length >= 3);
    assert.equal(demo.data.analysis.covariateFrame.leakageCheck.passed, true);
    assert.equal(demo.data.analysis.conditionalForecast.diagnostics.isMock, true);

    const event = await json(`/api/tradegraph/events/${eventId}`);
    assert.equal(event.data.graphLayer, "historical_domain");

    const analogs = await json(`/api/tradegraph/events/${eventId}/analogs`);
    assert.ok(analogs.data.analogs.length >= 3);
    assert.ok(analogs.data.analogs.every((analog) => !analog.eventId.startsWith("SYS-")));
    assert.ok(
      analogs.data.outcomes.every((outcome) =>
        outcome.limitations.some((note) => note.includes("fixture")),
      ),
    );

    const forecast = await json("/api/tradegraph/forecast", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ eventId }),
    });
    assert.equal(forecast.data.baseline.modelName, "random-walk");
    assert.ok(forecast.data.contextual.quantiles.length >= 3);
    assert.equal(forecast.data.providerForecast.modelName, "mock-random-walk");

    const exportRisk = await json(
      `/api/tradegraph/deals/DEMO-EXPORT-USDKRW/risk?eventId=${eventId}`,
    );
    const importRisk = await json(
      `/api/tradegraph/deals/DEMO-IMPORT-USDKRW/risk?eventId=${eventId}`,
    );
    assert.equal(exportRisk.data.risk.tail, "lower_receipt");
    assert.equal(importRisk.data.risk.tail, "upper_payment");

    const hedge = await fetch(
      new URL("/api/hedge?dealId=DEMO-EXPORT-USDKRW", baseUrl),
    );
    assert.equal(hedge.status, 200);
    const hedgeBody = await hedge.json();
    assert.equal(hedgeBody.demoFixture, true);
    assert.equal(hedgeBody.dataMode, "fixture");
    assert.equal(hedgeBody.available, true, hedgeBody.reason);
    assert.equal(hedgeBody.scenarios.length, 4);
    assert.equal(hedgeBody.tradeGraphContext?.eventId, eventId);
    assert.equal(hedgeBody.tradeGraphContext?.dataMode, "fixture");
    assert.ok(hedgeBody.tradeGraphContext?.forecast, "Demo A forecast overlay가 Hedge Lab에 없다");
    assert.match(hedgeBody.fixtureNotice, /자동 추천·승인·체결이 아닙니다/);

    const hedgePage = await fetch(
      new URL("/tradegraph/demo/hedge/DEMO-EXPORT-USDKRW", baseUrl),
      { headers: { accept: "text/html" } },
    );
    assert.equal(hedgePage.status, 200);
    assert.match(await hedgePage.text(), /DEMO-EXPORT-USDKRW/);

    const unknownDemo = await fetch(
      new URL("/tradegraph/demo/hedge/DEMO-UNKNOWN", baseUrl),
    );
    assert.equal(unknownDemo.status, 404);

    const evidencePath = await json(`/api/tradegraph/events/${eventId}/evidence-path`);
    assert.ok(evidencePath.data.nodes.some((node) => node.type === "forecast"));
    assert.ok(evidencePath.data.nodes.some((node) => node.type === "evidence"));

    const signals = await json("/api/tradegraph/signals");
    assert.ok(signals.data.total >= 3);
    assert.ok(
      signals.data.signals.every((signal) => signal.evidenceIds.length > 0),
      "근거 없는 signal이 feed에 노출됨",
    );

    const novel = await json("/api/tradegraph/ingest/demo", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ scenario: "novel" }),
    });
    assert.equal(novel.status, "abstained");
    assert.equal(novel.data.analysis, null);
    assert.equal(novel.data.novelty.status, "out_of_ontology");
    assert.ok(novel.data.partialAnalogSearch.candidates.length > 0);
    assert.ok(
      novel.data.partialAnalogSearch.candidates.every(
        (candidate) => candidate.eventId.startsWith("EVT-") && candidate.matchedAxes.length > 0,
      ),
    );
    assert.equal(novel.data.run.committedMutationIds.length, 0);

    const streamResponse = await fetch(new URL("/api/tradegraph/stream", baseUrl));
    assert.match(streamResponse.headers.get("content-type") ?? "", /text\/event-stream/);
    const reader = streamResponse.body.getReader();
    const first = await reader.read();
    assert.match(new TextDecoder().decode(first.value), /event: connected/);
    await reader.cancel();
  },
);
