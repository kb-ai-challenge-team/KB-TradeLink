import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";

import { tradeGraphConfig } from "@/lib/tradegraph/config";
import type {
  BaseGraphSnapshot,
  DomainEvent,
  GraphEntity,
  GraphEvidence,
  GraphObservation,
  GraphRelation,
  SystemProvenanceEvent,
} from "@/lib/tradegraph/types";

type Manifest = {
  version: string;
  files: Array<{ file: string; bytes: number; sha256: string }>;
  [key: string]: unknown;
};

type Validation = BaseGraphSnapshot["validation"];

function graphPath(): string {
  return isAbsolute(tradeGraphConfig.baseGraphPath)
    ? tradeGraphConfig.baseGraphPath
    : resolve(
        /* turbopackIgnore: true */ process.cwd(),
        tradeGraphConfig.baseGraphPath,
      );
}

async function json<T>(base: string, filename: string): Promise<T> {
  return JSON.parse(await readFile(resolve(base, filename), "utf8")) as T;
}

async function jsonl<T>(base: string, filename: string): Promise<T[]> {
  const content = await readFile(resolve(base, filename), "utf8");
  return content
    .split(/\r?\n/u)
    .filter((line) => line.trim())
    .map((line, index) => {
      try {
        return JSON.parse(line) as T;
      } catch (error) {
        throw new Error(
          `${filename}:${index + 1} JSON 파싱 실패: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    });
}

async function verifyManifest(base: string, manifest: Manifest): Promise<void> {
  const failures: string[] = [];
  await Promise.all(
    manifest.files.map(async (entry) => {
      if (entry.file === "MANIFEST.json") return;
      const bytes = await readFile(resolve(base, entry.file));
      const digest = createHash("sha256").update(bytes).digest("hex");
      if (bytes.byteLength !== entry.bytes || digest !== entry.sha256) {
        failures.push(entry.file);
      }
    }),
  );
  if (failures.length) {
    throw new Error(`Base Graph manifest 불일치: ${failures.join(", ")}`);
  }
}

function assertLayerSeparation(
  events: DomainEvent[],
  systemProvenance: SystemProvenanceEvent[],
): void {
  const leakedSystemEvents = events.filter(
    (event) =>
      (event as { graphLayer?: string }).graphLayer === "system_provenance" ||
      event.eventId.startsWith("SYS-") ||
      /chronos|model release|deployment/i.test(`${event.eventType} ${event.title}`),
  );
  if (leakedSystemEvents.length) {
    throw new Error(
      `system provenance가 domain event registry에 섞였습니다: ${leakedSystemEvents
        .map((event) => event.eventId)
        .join(", ")}`,
    );
  }

  const invalidSystemFlags = systemProvenance.filter(
    (event) =>
      event.graphLayer !== "system_provenance" ||
      event.eligibleForHistoricalDomainTimeline !== false ||
      event.eligibleForRiskPropagation !== false ||
      event.eligibleForSignalFeed !== false ||
      event.eligibleForChronosCovariate !== false,
  );
  if (invalidSystemFlags.length) {
    throw new Error(
      `system provenance eligibility guard 위반: ${invalidSystemFlags
        .map((event) => event.systemEventId)
        .join(", ")}`,
    );
  }
}

let cachedSnapshot: Promise<BaseGraphSnapshot> | null = null;

export function resetBaseGraphCacheForTests(): void {
  cachedSnapshot = null;
}

export async function loadBaseGraph(): Promise<BaseGraphSnapshot> {
  cachedSnapshot ??= load();
  return cachedSnapshot;
}

async function load(): Promise<BaseGraphSnapshot> {
  const base = graphPath();
  const [manifest, validation, entities, events, observations, relations, evidence, system] =
    await Promise.all([
      json<Manifest>(base, "MANIFEST.json"),
      json<Validation>(base, "VALIDATION_RESULT.json"),
      jsonl<GraphEntity>(base, "04_entity_registry.jsonl"),
      jsonl<DomainEvent>(base, "05_event_registry.jsonl"),
      jsonl<GraphObservation>(base, "06_observation_registry.jsonl"),
      jsonl<GraphRelation>(base, "07_relation_registry.jsonl"),
      jsonl<GraphEvidence>(base, "08_evidence_registry.jsonl"),
      jsonl<SystemProvenanceEvent>(base, "19_system_provenance_registry.jsonl"),
    ]);

  if (validation.criticalErrors.length) {
    throw new Error(`Base Graph Critical validation 실패: ${validation.criticalErrors.join("; ")}`);
  }
  await verifyManifest(base, manifest);
  assertLayerSeparation(events, system);

  const actualCounts: Record<string, number> = {
    entities: entities.length,
    events: events.length,
    observations: observations.length,
    relations: relations.length,
    evidence: evidence.length,
    systemProvenanceEvents: system.length,
  };
  const mismatches = Object.entries(validation.counts)
    .filter(([key, count]) => actualCounts[key] !== count)
    .map(([key, count]) => `${key}: expected ${count}, got ${actualCounts[key]}`);
  if (mismatches.length) {
    throw new Error(`Base Graph registry count 불일치: ${mismatches.join("; ")}`);
  }

  return {
    version: manifest.version,
    loadedAt: new Date().toISOString(),
    path: base,
    entities,
    events: events.map((event) => ({ ...event, graphLayer: "historical_domain" })),
    observations,
    relations,
    evidence,
    systemProvenance: system,
    manifest,
    validation,
  };
}
