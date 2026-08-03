import { tradeGraphError, tradeGraphJson } from "@/lib/tradegraph/api";
import { loadBaseGraph } from "@/lib/tradegraph/base-loader";
import { mockChronosAllowed, tradeGraphConfig } from "@/lib/tradegraph/config";
import { checkNeo4j } from "@/lib/tradegraph/neo4j";
import { graphRepositoryHealth } from "@/lib/tradegraph/repository";
import { readVerificationReport } from "@/lib/tradegraph/verification";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function forecastHealth(): Promise<Record<string, unknown>> {
  if (tradeGraphConfig.chronosProvider === "mock") {
    return {
      ready: mockChronosAllowed(),
      provider: "mock",
      isMock: true,
      modelName: "mock-random-walk",
      note: "명시적 demo/test adapter이며 Chronos-2 예측이 아닙니다.",
    };
  }
  try {
    const response = await fetch(`${tradeGraphConfig.forecastServiceUrl}/health`, {
      cache: "no-store",
      signal: AbortSignal.timeout(3_000),
    });
    const body = (await response.json()) as Record<string, unknown>;
    return { ...body, ready: response.ok && body.ready === true };
  } catch (error) {
    return {
      ready: false,
      provider: "local",
      isMock: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function GET() {
  try {
    const [base, repository, neo4j, forecast, verification] = await Promise.all([
      loadBaseGraph(),
      graphRepositoryHealth(),
      checkNeo4j(),
      forecastHealth(),
      readVerificationReport(),
    ]);
    const forecastReady = forecast.ready === true;
    const layerGuardsPassed =
      base.events.every((event) => event.graphLayer === "historical_domain") &&
      base.systemProvenance.every(
        (event) =>
          !event.eligibleForHistoricalDomainTimeline &&
          !event.eligibleForRiskPropagation &&
          !event.eligibleForSignalFeed &&
          !event.eligibleForChronosCovariate,
      );
    const neo4jReady = !neo4j.configured || neo4j.ready;
    const ready = repository.ready && forecastReady && neo4jReady && layerGuardsPassed;
    return tradeGraphJson(
      {
        ready,
        mode: tradeGraphConfig.mode,
        baseGraph: {
          version: base.version,
          validation: base.validation,
          loadedAt: base.loadedAt,
        },
        repository,
        neo4j,
        forecast,
        // 측정 아티팩트는 ready 판정에 넣지 않는다. 측정을 아직 안 돌린 것과
        // 서비스가 준비되지 않은 것은 다르고, 섞으면 배포가 측정에 묶인다.
        verification,
        layerGuards: {
          historicalDomainEvents: base.events.length,
          systemProvenanceEvents: base.systemProvenance.length,
          systemEventsEligibleForAnalogs: 0,
          systemEventsEligibleForCovariates: 0,
          passed: layerGuardsPassed,
        },
      },
      {
        asOf: base.loadedAt,
        evidenceIds: ["EVD-INTERNAL-ONTOLOGY"],
        confidence: ready ? 1 : 0.5,
        status: ready ? "confirmed" : "abstained",
        abstainReason: ready ? null : "하나 이상의 runtime provider가 준비되지 않았습니다.",
        httpStatus: ready ? 200 : 503,
      },
    );
  } catch (error) {
    return tradeGraphError(error, 503, "tradegraph_health_failed");
  }
}
