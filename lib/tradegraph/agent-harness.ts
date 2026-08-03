import { createHash, randomUUID } from "node:crypto";

import { tradeGraphConfig } from "@/lib/tradegraph/config";
import { tradeGraphEventBus } from "@/lib/tradegraph/event-bus";
import { mirrorValidatedMutation } from "@/lib/tradegraph/neo4j";
import {
  commitProposal,
  getPendingMirrorProposal,
  graphState,
  recordMirrorResult,
  saveArtifact,
  saveEvidence,
  saveProposal,
  saveRun,
} from "@/lib/tradegraph/repository";
import type {
  AgentRun,
  ConditionalInterpretation,
  DomainEvent,
  EntityResolution,
  GraphEvidence,
  IncomingEventCandidate,
  OntologyMappingResult,
  ProposedGraphMutation,
  SourceArtifact,
  StructuredFact,
} from "@/lib/tradegraph/types";

const NON_DOMAIN_PATTERNS = /chronos|model\s*release|deployment|checkpoint|시스템\s*배포/i;
const HIGH_RISK_PATTERNS =
  /sanction|제재|compliance|준법|kyc|embargo|금수|prohibit|금지|counterparty|거래처|bank account|은행계좌/i;
const KNOWN_EVENT_TYPES = new Set([
  "CentralBankDecision",
  "EconomicDataRelease",
  "ExportControlRule",
  "LogisticsDisruption",
  "LogisticsRiskAssessment",
  "MarketObservationEvent",
  "MarketStressEpisode",
  "RegulationEffective",
  "SanctionsPolicyEvent",
  "SupportProgram",
  "TariffPolicy",
  "TradeNegotiationOutcome",
  "TradePolicyEffective",
  "TradePolicyEnacted",
]);

function stage(
  agent: AgentRun["stages"][number]["agent"],
  status: AgentRun["stages"][number]["status"],
  note: string,
): AgentRun["stages"][number] {
  return { agent, status, note, at: new Date().toISOString() };
}

function slug(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[^\p{Letter}\p{Number}]+/gu, "-")
    .replace(/^-|-$/gu, "")
    .slice(0, 36)
    .toUpperCase();
}

function candidateEventId(artifact: SourceArtifact, candidate: IncomingEventCandidate): string {
  const date = candidate.releasedAt.slice(0, 10);
  const digest = createHash("sha256").update(artifact.contentHash).digest("hex").slice(0, 8);
  return `EVT-LIVE-${date}-${slug(candidate.eventType)}-${digest}`;
}

function normalize(value: string): string {
  return value.normalize("NFKC").trim().toLowerCase().replace(/[\s._/-]+/gu, "");
}

async function registerArtifactEvidence(artifact: SourceArtifact): Promise<void> {
  const evidence: GraphEvidence = {
    evidenceId: artifact.evidenceId,
    sourceId: artifact.sourceType === "internal_demo" ? "SRC-DEMO-FIXTURE" : "SRC-LIVE-INGEST",
    title: `${artifact.publisher} 수집 원문`,
    publisher: artifact.publisher,
    publishedAt: artifact.publishedAt,
    accessedAt: artifact.collectedAt,
    sourceType: artifact.sourceType,
    authorityTier: artifact.sourceType === "official" ? 1 : artifact.sourceType === "internal_demo" ? 0 : 3,
    locator: artifact.sourceUrl,
    shortExcerpt: artifact.content.slice(0, 240),
    summary:
      artifact.sourceType === "internal_demo"
        ? "외부 자격증명 없이 파이프라인을 검증하기 위한 명시적 fixture입니다."
        : "Source Watcher가 수집하고 해시로 중복을 확인한 원문입니다.",
    supports: [artifact.artifactId],
    contentHash: artifact.contentHash,
  };
  await saveEvidence(evidence);
}

export async function sourceWatcher(
  artifact: SourceArtifact,
): Promise<{ duplicate: boolean; artifact: SourceArtifact }> {
  if (!artifact.sourceUrl || !artifact.publisher || !artifact.publishedAt || !artifact.contentHash) {
    throw new Error("Artifact source URL, publisher, publishedAt, contentHash가 필요합니다.");
  }
  if (
    !Number.isFinite(Date.parse(artifact.publishedAt)) ||
    !Number.isFinite(Date.parse(artifact.collectedAt)) ||
    Date.parse(artifact.publishedAt) > Date.parse(artifact.collectedAt)
  ) {
    throw new Error("Artifact의 publishedAt/collectedAt 시간 순서가 유효하지 않습니다.");
  }
  if (
    !Number.isFinite(artifact.sourceReliability) ||
    artifact.sourceReliability < 0 ||
    artifact.sourceReliability > 1
  ) {
    throw new Error("Artifact sourceReliability는 0~1의 유한한 값이어야 합니다.");
  }
  const calculatedHash = createHash("sha256").update(artifact.content).digest("hex");
  if (calculatedHash !== artifact.contentHash) {
    throw new Error("Artifact contentHash가 원문과 일치하지 않습니다.");
  }
  if (
    artifact.sourceType === "internal_demo" &&
    !["demo", "test"].includes(tradeGraphConfig.mode)
  ) {
    throw new Error("internal_demo Artifact는 demo/test mode에서만 허용됩니다.");
  }
  const outcome = await saveArtifact(artifact);
  if (outcome === "saved") await registerArtifactEvidence(artifact);
  return { duplicate: outcome === "duplicate", artifact };
}

export function extractEvent(artifact: SourceArtifact): IncomingEventCandidate {
  if (artifact.structuredEvent) {
    const extracted = structuredClone(artifact.structuredEvent);
    const externallySupplied = artifact.sourceType !== "internal_demo";
    return {
      ...extracted,
      facts: structuredClone(extracted.facts),
      interpretations: structuredClone(extracted.interpretations),
      // 호출자가 임의 Evidence ID를 주장하지 못하게 수집 원문 Evidence만 신뢰 경계로 사용한다.
      evidenceIds: [artifact.evidenceId],
      sourceReliability: artifact.sourceReliability,
      extractionConfidence:
        Number.isFinite(extracted.extractionConfidence)
          ? Math.max(
              0,
              Math.min(externallySupplied ? 0.75 : 1, extracted.extractionConfidence),
            )
          : 0,
      properties: {
        ...(extracted.properties ?? {}),
        ...(externallySupplied
          ? { extractionReview: "external_structured_input_unverified_pending_review" }
          : {}),
      },
    };
  }

  const parsed = (() => {
    try {
      return JSON.parse(artifact.content) as Partial<IncomingEventCandidate>;
    } catch {
      return null;
    }
  })();
  if (parsed?.eventType && parsed.title && parsed.releasedAt) {
    return {
      eventType: parsed.eventType,
      title: parsed.title,
      description: parsed.description ?? "",
      eventTime: parsed.eventTime,
      releasedAt: parsed.releasedAt,
      validFrom: parsed.validFrom,
      validTo: parsed.validTo,
      countries: parsed.countries ?? [],
      currencies: parsed.currencies ?? [],
      indicators: parsed.indicators ?? [],
      policyDomains: parsed.policyDomains ?? [],
      tradeDomains: parsed.tradeDomains ?? [],
      riskTypes: parsed.riskTypes ?? [],
      facts: parsed.facts ?? [],
      interpretations: parsed.interpretations ?? [],
      evidenceIds: [artifact.evidenceId],
      sourceReliability: artifact.sourceReliability,
      extractionConfidence:
        typeof parsed.extractionConfidence === "number" &&
        Number.isFinite(parsed.extractionConfidence)
          ? Math.max(0, Math.min(1, parsed.extractionConfidence))
          : 0.7,
      participants: parsed.participants ?? [],
      properties: parsed.properties ?? {},
    };
  }

  throw new Error(
    "자유 텍스트 자동 추출기는 운영 LLM 자격증명이 필요합니다. demo에서는 structuredEvent 또는 JSON 계약을 사용하세요.",
  );
}

export async function resolveEntities(
  candidate: IncomingEventCandidate,
): Promise<EntityResolution[]> {
  const state = await graphState();
  const mentions = [
    ...(candidate.participants ?? []),
    ...candidate.countries,
    ...candidate.currencies,
    ...candidate.indicators,
  ];
  const entities = state.base.entities;

  return [...new Set(mentions)].map((mention) => {
    const highRisk =
      HIGH_RISK_PATTERNS.test(mention) ||
      candidate.riskTypes.some((risk) => HIGH_RISK_PATTERNS.test(risk));
    const exact = entities.find(
      (entity) =>
        entity.entityId === mention ||
        [entity.canonicalName, ...entity.aliases].some(
          (name) => normalize(name) === normalize(mention),
        ) ||
        entity.countryCode === mention,
    );
    if (exact && !highRisk) {
      return {
        mention,
        entityId: exact.entityId,
        decision: "SAME_AS",
        confidence: 1,
        highRisk: false,
        reason: "canonical ID/alias/country code exact match",
      };
    }
    if (exact && highRisk) {
      return {
        mention,
        entityId: exact.entityId,
        decision: "POSSIBLY_SAME_AS",
        confidence: 0.7,
        highRisk: true,
        reason: "고위험 엔티티는 exact 문자열만으로 자동 병합하지 않습니다.",
      };
    }

    const possible = entities.find((entity) => {
      const left = normalize(entity.canonicalName);
      const right = normalize(mention);
      return left.length > 3 && right.length > 3 && (left.includes(right) || right.includes(left));
    });
    return possible
      ? {
          mention,
          entityId: possible.entityId,
          decision: highRisk ? ("ABSTAINED" as const) : ("POSSIBLY_SAME_AS" as const),
          confidence: 0.55,
          highRisk,
          reason: "부분 문자열 후보이므로 자동 병합하지 않습니다.",
        }
      : {
          mention,
          entityId: null,
          decision: "DISTINCT" as const,
          confidence: 0.8,
          highRisk,
          reason: "Base Graph에서 동일 엔티티를 찾지 못했습니다.",
        };
  });
}

export function mapOntology(
  artifact: SourceArtifact,
  candidate: IncomingEventCandidate,
): OntologyMappingResult {
  if (
    !KNOWN_EVENT_TYPES.has(candidate.eventType) ||
    candidate.properties?.requiresOntologyExtension === true
  ) {
    return {
      status: "schema_extension_proposed",
      proposal: {
        proposalId: `ONTO-PROP-${randomUUID()}`,
        concept: candidate.eventType,
        suggestedParent: "Event",
        reason:
          "현재 ontology v0.2의 검증된 사건 유형으로 경제적 의미를 보존해 매핑할 수 없습니다.",
        evidenceIds: candidate.evidenceIds,
      },
    };
  }

  const eventId = candidateEventId(artifact, candidate);
  const confidence = candidate.sourceReliability * candidate.extractionConfidence;
  const event: DomainEvent = {
    eventId,
    graphLayer: "historical_domain",
    eventType: candidate.eventType,
    title: candidate.title,
    description: candidate.description,
    eventTime: candidate.eventTime ?? candidate.releasedAt,
    releasedAt: candidate.releasedAt,
    validFrom: candidate.validFrom ?? null,
    validTo: candidate.validTo ?? null,
    countries: candidate.countries,
    currencies: candidate.currencies,
    indicators: candidate.indicators,
    policyDomains: candidate.policyDomains,
    tradeDomains: candidate.tradeDomains,
    riskTypes: candidate.riskTypes,
    participants: candidate.participants ?? [],
    facts: candidate.facts,
    interpretations: candidate.interpretations,
    sourceIds: [artifact.sourceType === "internal_demo" ? "SRC-DEMO-FIXTURE" : "SRC-LIVE-INGEST"],
    evidenceIds: candidate.evidenceIds,
    confidence,
    reviewStatus: "probable",
    properties: {
      ...(candidate.properties ?? {}),
      sourceArtifactId: artifact.artifactId,
      temporalSemantics:
        candidate.validFrom && Date.parse(candidate.validFrom) > Date.parse(candidate.releasedAt)
          ? "ANNOUNCES"
          : candidate.properties?.temporalSemantics ?? "INDICATES",
    },
    recordedAt: artifact.collectedAt,
  };

  const riskLevel =
    candidate.riskTypes.some((risk) => HIGH_RISK_PATTERNS.test(risk)) ||
    HIGH_RISK_PATTERNS.test(candidate.title)
      ? "critical"
      : confidence < tradeGraphConfig.autoCommitThreshold
        ? "medium"
        : "low";
  const mutation: ProposedGraphMutation = {
    mutationId: `MUT-${randomUUID()}`,
    operation: "create_node",
    payload: { nodeType: "DomainEvent", event },
    evidenceIds: candidate.evidenceIds,
    ontologyVersion: tradeGraphConfig.ontologyVersion,
    sourceArtifactId: artifact.artifactId,
    idempotencyKey: createHash("sha256")
      .update(`${artifact.contentHash}:DomainEvent:${eventId}`)
      .digest("hex"),
    confidence,
    riskLevel,
    validationStatus: "pending",
    approvalStatus: riskLevel === "critical" ? "pending_review" : "auto",
  };
  return { status: "mapped", mutations: [mutation] };
}

export function reconcileTemporal(candidate: IncomingEventCandidate): string[] {
  const errors: string[] = [];
  const released = Date.parse(candidate.releasedAt);
  const eventTime = Date.parse(candidate.eventTime ?? candidate.releasedAt);
  const validFrom = candidate.validFrom ? Date.parse(candidate.validFrom) : null;
  const validTo = candidate.validTo ? Date.parse(candidate.validTo) : null;

  if (!Number.isFinite(released)) errors.push("releasedAt이 유효한 ISO 시각이 아닙니다.");
  if (!Number.isFinite(eventTime)) errors.push("eventTime이 유효한 ISO 시각이 아닙니다.");
  if (Number.isFinite(eventTime) && Number.isFinite(released) && eventTime > released) {
    errors.push("실제 사건 시각이 발표 시각보다 늦습니다. 예정 일정은 validFrom에 기록해야 합니다.");
  }
  if (validFrom !== null && !Number.isFinite(validFrom)) errors.push("validFrom이 유효하지 않습니다.");
  if (validTo !== null && !Number.isFinite(validTo)) errors.push("validTo가 유효하지 않습니다.");
  if (
    validFrom !== null &&
    validTo !== null &&
    Number.isFinite(validFrom) &&
    Number.isFinite(validTo) &&
    validTo < validFrom
  ) {
    errors.push("validTo가 validFrom보다 빠릅니다.");
  }
  return errors;
}

/**
 * 이 fact 묶음이 **무엇에 대해** 말하는가를 나타내는 키.
 *
 * 충돌은 "같은 대상을 두고 값이 엇갈릴 때"만 성립한다. indicatorId 가 대상을
 * 정하고, 없으면 name 이 대신한다. 둘 다 없으면 빈 문자열이 되는데, 그때는
 * 양쪽이 같은 키(빈 문자열)를 갖게 되어 예전처럼 fact 비교로 넘어간다 —
 * 대상을 모를 때 충돌 판정을 느슨하게 푸는 쪽으로 실수하지 않기 위해서다.
 */
function factSubject(facts: StructuredFact[]): string {
  return [
    ...new Set(
      facts
        .map((fact) => fact.indicatorId ?? fact.name)
        .filter((value): value is string => typeof value === "string" && value.length > 0),
    ),
  ]
    .sort()
    .join("|");
}

function interpretationsAreSeparated(
  interpretations: ConditionalInterpretation[],
): boolean {
  return interpretations.every(
    (item) =>
      typeof item.statement === "string" &&
      Array.isArray(item.conditions) &&
      typeof item.confidence === "number",
  );
}

/**
 * 11_constraints.shacl.ttl의 EventShape + TemporalValidityShape를 JSON mutation
 * 경계에서 동등하게 검사한다. Base Graph Turtle 자체는 공식 validator/rdflib로
 * 별도 파싱한다.
 */
function validateShaclEventShape(proposal: ProposedGraphMutation): string[] {
  if (proposal.payload.nodeType !== "DomainEvent") return [];
  const event = proposal.payload.event as Partial<DomainEvent> | undefined;
  const errors: string[] = [];
  if (!event || typeof event.eventId !== "string" || !event.eventId) {
    errors.push("SHACL EventShape: eventId minCount/maxCount/datatype 위반");
  }
  if (
    !event ||
    (![event.eventTime, event.releasedAt].some(
      (value) => typeof value === "string" && Number.isFinite(Date.parse(value)),
    ))
  ) {
    errors.push("SHACL EventShape: eventTime 또는 releasedAt dateTime이 필요합니다.");
  }
  if (!event?.evidenceIds?.length) {
    errors.push("SHACL EventShape: evidenceId minCount 위반");
  }
  if (["TechnologyRelease", "ModelRelease", "ModelDeployment"].includes(event?.eventType ?? "")) {
    errors.push("SHACL EventShape: 기술·모델 릴리스는 역사 domain event가 아닙니다.");
  }
  if (
    event?.validFrom &&
    event.validTo &&
    Date.parse(event.validTo) < Date.parse(event.validFrom)
  ) {
    errors.push("SHACL TemporalValidityShape: validTo가 validFrom보다 빠릅니다.");
  }
  return errors;
}

export async function validateMutations(
  artifact: SourceArtifact,
  candidate: IncomingEventCandidate,
  proposals: ProposedGraphMutation[],
  temporalErrors: string[],
): Promise<ProposedGraphMutation[]> {
  const state = await graphState();
  return proposals.map((proposal) => {
    const errors = [...temporalErrors];
    const shaclErrors = validateShaclEventShape(proposal);
    errors.push(...shaclErrors);
    const proposedEvent = proposal.payload.event as DomainEvent | undefined;
    const normalizedTitle = proposedEvent ? normalize(proposedEvent.title) : "";
    const duplicate = proposedEvent
      ? [...state.events.values()].some(
          (event) =>
            event.eventType === proposedEvent.eventType &&
            normalize(event.title) === normalizedTitle &&
            Math.abs(Date.parse(event.releasedAt) - Date.parse(proposedEvent.releasedAt)) <
              60 * 60 * 1_000,
        )
      : false;
    if (duplicate) errors.push("동일 범위·시각·제목의 사건이 이미 존재합니다.");
    const conflict = proposedEvent
      ? [...state.events.values()].some(
          (event) =>
            event.eventType === proposedEvent.eventType &&
            Math.abs(Date.parse(event.releasedAt) - Date.parse(proposedEvent.releasedAt)) <
              60 * 60 * 1_000 &&
            event.countries.some((country) => proposedEvent.countries.includes(country)) &&
            // 같은 **대상**을 말할 때만 fact 불일치가 모순이다. 이 조건이 없으면
            // MarketObservationEvent 처럼 여러 지표를 한 타입으로 묶고 일별 관측을
            // 모두 T00:00 로 발표하는 계열에서, UST2Y 와 VIX 처럼 서로 무관한
            // 지표가 항상 "충돌"로 찍힌다 (2026-08-01 실제로 VIX 제안이 이렇게
            // 영구 보류됐다). 대상을 특정할 수 없으면 예전처럼 보수적으로 본다.
            factSubject(event.facts) === factSubject(proposedEvent.facts) &&
            JSON.stringify(event.facts) !== JSON.stringify(proposedEvent.facts),
        )
      : false;
    if (conflict && proposedEvent) {
      proposedEvent.reviewStatus = "conflicting";
      proposedEvent.properties = {
        ...proposedEvent.properties,
        conflictDisposition: "preserved_in_proposal_queue_pending_review",
      };
    }
    if (!proposal.evidenceIds.length) errors.push("Evidence가 없습니다.");
    if (proposal.sourceArtifactId !== artifact.artifactId) {
      errors.push("Mutation과 Source Artifact 결합이 일치하지 않습니다.");
    }
    if (
      !candidate.evidenceIds.includes(artifact.evidenceId) ||
      !proposal.evidenceIds.includes(artifact.evidenceId)
    ) {
      errors.push("수집 원문의 Evidence가 candidate와 mutation에 결합되지 않았습니다.");
    }
    for (const evidenceId of proposal.evidenceIds) {
      if (!state.evidence.has(evidenceId)) errors.push(`Evidence 미등록: ${evidenceId}`);
    }
    if (!candidate.facts.every((fact) => typeof fact === "object" && fact !== null)) {
      errors.push("Fact가 구조화된 객체가 아닙니다.");
    }
    if (!interpretationsAreSeparated(candidate.interpretations)) {
      errors.push("Conditional Interpretation 계약을 위반했습니다.");
    }
    if (NON_DOMAIN_PATTERNS.test(`${candidate.eventType} ${candidate.title}`)) {
      errors.push("시스템 provenance를 역사 domain event로 커밋할 수 없습니다.");
    }
    if (proposal.confidence < 0.55) errors.push("추출·출처 결합 신뢰도가 최소 기준보다 낮습니다.");

    const evidencePassed =
      proposal.evidenceIds.length > 0 &&
      proposal.evidenceIds.every((evidenceId) => state.evidence.has(evidenceId)) &&
      proposal.sourceArtifactId === artifact.artifactId &&
      candidate.evidenceIds.includes(artifact.evidenceId) &&
      proposal.evidenceIds.includes(artifact.evidenceId);
    const layerPassed = !NON_DOMAIN_PATTERNS.test(`${candidate.eventType} ${candidate.title}`);
    const separationPassed =
      candidate.facts.every((fact) => typeof fact === "object" && fact !== null) &&
      interpretationsAreSeparated(candidate.interpretations);
    const approvalStatus =
      errors.length ? ("rejected" as const)
      : proposal.riskLevel === "critical" || conflict ? ("pending_review" as const)
      : proposal.confidence >= tradeGraphConfig.autoCommitThreshold ? ("auto" as const)
      : ("pending_review" as const);
    return {
      ...proposal,
      validationStatus: errors.length ? ("invalid" as const) : ("valid" as const),
      approvalStatus,
      review:
        approvalStatus === "pending_review"
          ? { queuedAt: new Date().toISOString() }
          : undefined,
      validationErrors: errors,
      validationChecks: {
        shaclEventShape: shaclErrors.length === 0,
        evidence: evidencePassed,
        temporal: temporalErrors.length === 0,
        layerSeparation: layerPassed,
        factInterpretationSeparation: separationPassed,
        duplicateFree: !duplicate,
        conflictFree: !conflict,
      },
    };
  });
}

export async function runAgentHarness(artifact: SourceArtifact): Promise<AgentRun> {
  const startedAt = new Date().toISOString();
  const stages: AgentRun["stages"] = [];
  const watched = await sourceWatcher(artifact);
  stages.push(
    stage(
      "source_watcher",
      watched.duplicate ? "abstained" : "completed",
      watched.duplicate ? "동일 content hash Artifact를 새 사건으로 만들지 않았습니다." : "원문과 해시를 저장했습니다.",
    ),
  );

  const candidate = extractEvent(artifact);
  stages.push(stage("event_extractor", "completed", "Fact와 Conditional Interpretation을 분리했습니다."));
  const resolutions = await resolveEntities(candidate);
  stages.push(
    stage(
      "entity_resolver",
      resolutions.some((item) => item.decision === "ABSTAINED") ? "abstained" : "completed",
      `엔티티 ${resolutions.length}건: 자동 SAME_AS ${
        resolutions.filter((item) => item.decision === "SAME_AS").length
      }건`,
    ),
  );

  const mapping = mapOntology(artifact, candidate);
  if (mapping.status !== "mapped") {
    stages.push(
      stage(
        "ontology_mapper",
        mapping.status === "schema_extension_proposed" ? "pending_review" : "abstained",
        mapping.status === "schema_extension_proposed"
          ? `신규 개념 ${mapping.proposal.concept}: schema extension 검토가 필요합니다.`
          : mapping.reason,
      ),
    );
    stages.push(stage("graph_commit_gate", "abstained", "온톨로지 검토 전 자동 커밋을 금지했습니다."));
    const run: AgentRun = {
      runId: `RUN-${randomUUID()}`,
      artifactId: artifact.artifactId,
      startedAt,
      completedAt: new Date().toISOString(),
      candidate,
      resolutions,
      mapping,
      proposals: [],
      committedMutationIds: [],
      eventId: null,
      status: "abstained",
      abstainReason: "out_of_ontology: schema extension review required",
      stages,
    };
    await saveRun(run);
    tradeGraphEventBus.publish("knowledge_update_proposed", {
      runId: run.runId,
      artifactId: artifact.artifactId,
      status: run.status,
      ontologyExtension: mapping.status === "schema_extension_proposed",
      evidenceIds: candidate.evidenceIds,
      confidence: candidate.sourceReliability * candidate.extractionConfidence,
    });
    return run;
  }

  stages.push(stage("ontology_mapper", "completed", "ontology v0.2의 Event와 조건부 관계 의미에 매핑했습니다."));
  const temporalErrors = reconcileTemporal(candidate);
  if (Date.parse(candidate.releasedAt) > Date.parse(artifact.collectedAt)) {
    temporalErrors.push("발표시각이 수집시각보다 늦어 미래정보 누수 가능성이 있습니다.");
  }
  stages.push(
    stage(
      "temporal_reconciler",
      temporalErrors.length ? "failed" : "completed",
      temporalErrors.length
        ? temporalErrors.join(" ")
        : candidate.validFrom
          ? "발표(releasedAt)와 효력 시작(validFrom)을 분리했습니다."
          : "사건·발표·적재 시각을 구분했습니다.",
    ),
  );
  const highRiskResolution = resolutions.some((resolution) => resolution.highRisk);
  const proposedMutations = highRiskResolution
    ? mapping.mutations.map((mutation) => ({
        ...mutation,
        riskLevel: "critical" as const,
        approvalStatus: "pending_review" as const,
      }))
    : mapping.mutations;
  const proposals = await validateMutations(
    artifact,
    candidate,
    proposedMutations,
    temporalErrors,
  );
  for (const proposal of proposals) await saveProposal(proposal);
  tradeGraphEventBus.publish("knowledge_update_proposed", {
    artifactId: artifact.artifactId,
    proposalIds: proposals.map((proposal) => proposal.mutationId),
    evidenceIds: proposals.flatMap((proposal) => proposal.evidenceIds),
    confidence: proposals[0]?.confidence ?? 0,
  });
  const invalid = proposals.filter((proposal) => proposal.validationStatus === "invalid");
  stages.push(
    stage(
      "evidence_conflict_validator",
      invalid.length ? "failed" : "completed",
      invalid.length
        ? invalid.flatMap((proposal) => proposal.validationErrors ?? []).join(" ")
        : "Evidence·시간·레이어·중복·Fact/Interpretation 경계를 통과했습니다.",
    ),
  );

  const committedMutationIds: string[] = [];
  const mirrorErrors: string[] = [];
  for (const proposal of proposals) {
    if (await commitProposal(proposal)) {
      committedMutationIds.push(proposal.mutationId);
    }
    const pendingMirror = await getPendingMirrorProposal(proposal.idempotencyKey);
    if (pendingMirror) {
      try {
        await mirrorValidatedMutation(pendingMirror);
        await recordMirrorResult(proposal.idempotencyKey, { mirrored: true });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        mirrorErrors.push(message);
        await recordMirrorResult(proposal.idempotencyKey, {
          mirrored: false,
          error: message,
        });
      }
    }
  }
  const pendingReview =
    proposals.some((proposal) => proposal.approvalStatus === "pending_review") ||
    mirrorErrors.length > 0;
  stages.push(
    stage(
      "graph_commit_gate",
      mirrorErrors.length
        ? "pending_review"
        : committedMutationIds.length
          ? "completed"
          : pendingReview
            ? "pending_review"
            : "abstained",
      mirrorErrors.length
        ? `메모리 커밋 후 Neo4j mirror를 outbox에 보관했습니다: ${mirrorErrors.join(" ")}`
        : committedMutationIds.length
        ? `검증된 mutation ${committedMutationIds.length}건을 멱등 커밋했습니다.`
        : pendingReview
          ? "신뢰도 또는 risk level 기준에 따라 사람 검토 큐로 보냈습니다."
          : "유효한 자동 커밋 대상이 없습니다.",
    ),
  );

  const event = proposals
    .map((proposal) => proposal.payload.event as DomainEvent | undefined)
    .find(Boolean);
  const status =
    mirrorErrors.length ? "pending_review"
    : committedMutationIds.length ? "conditional"
    : pendingReview ? "pending_review"
    : "abstained";
  const run: AgentRun = {
    runId: `RUN-${randomUUID()}`,
    artifactId: artifact.artifactId,
    startedAt,
    completedAt: new Date().toISOString(),
    candidate,
    resolutions,
    mapping: { status: "mapped", mutations: proposals },
    proposals,
    committedMutationIds,
    eventId: committedMutationIds.length ? event?.eventId ?? null : null,
    status,
    abstainReason:
      mirrorErrors.length ? "neo4j_mirror_pending_retry"
      : committedMutationIds.length ? null
      : pendingReview ? "mutation_pending_review"
      : "mutation_validation_failed",
    stages,
  };
  await saveRun(run);
  if (run.eventId) {
    tradeGraphEventBus.publish("knowledge_update_committed", {
      runId: run.runId,
      eventId: run.eventId,
      mutationIds: committedMutationIds,
      evidenceIds: proposals.flatMap((proposal) => proposal.evidenceIds),
      confidence: proposals[0]?.confidence ?? 0,
    });
  }
  return run;
}
