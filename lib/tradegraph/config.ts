import weightsDocument from "@/data/tradegraph/config/similarity-weights.json";

import { env } from "@/lib/env";
import type { SimilarityBreakdown, TradeGraphDataMode } from "@/lib/tradegraph/types";

function mode(): "demo" | "test" | "live" | "mixed" {
  const value = env.tradeGraph.mode;
  return value === "live" || value === "test" || value === "mixed" ? value : "demo";
}

export const tradeGraphConfig = {
  mode: mode(),
  reviewToken: env.tradeGraph.reviewToken,
  baseGraphPath: env.tradeGraph.baseGraphPath,
  ontologyVersion: "0.4.0",
  // 09_feature_registry.csv 는 v0.2 이후 바뀌지 않았다. 온톨로지 판본을 따라
  // 올리면 피처가 개정된 것처럼 보인다.
  featureRegistryVersion: "0.2.0",
  analogLimit: Math.max(1, Math.min(10, env.tradeGraph.analogLimit)),
  similarityThreshold: Math.max(
    0,
    Math.min(1, env.tradeGraph.similarityThreshold),
  ),
  wellCoveredThreshold: 0.72,
  partiallyCoveredThreshold: 0.45,
  autoCommitThreshold: Math.max(
    0,
    Math.min(1, env.tradeGraph.autoCommitThreshold),
  ),
  modelDisagreementThreshold: Math.max(
    0,
    Math.min(1, env.tradeGraph.modelDisagreementThreshold),
  ),
  forecastServiceUrl: env.tradeGraph.chronos.serviceUrl,
  // 알 수 없는 값은 mock 으로 떨어뜨린다. local 로 오인해 실서비스처럼 보이면 안 된다.
  chronosProvider: (env.tradeGraph.chronos.provider === "local"
    ? "local"
    : "mock") as "local" | "mock",
  neo4j: env.tradeGraph.neo4j,
  similarityVersion: weightsDocument.version,
  similarityWeights: weightsDocument.weights satisfies SimilarityBreakdown,
} as const;

export function tradeGraphDataMode(): TradeGraphDataMode {
  if (tradeGraphConfig.mode === "demo" || tradeGraphConfig.mode === "test") return "fixture";
  if (tradeGraphConfig.mode === "mixed") return "mixed";
  return "live";
}

export function mockChronosAllowed(): boolean {
  return (
    tradeGraphConfig.chronosProvider === "mock" &&
    (tradeGraphConfig.mode === "demo" || tradeGraphConfig.mode === "test")
  );
}
