import type { Direction } from "@/lib/models/deal-twin";

export type TradeGraphDataMode = "live" | "mixed" | "fixture";
export type TradeGraphStatus =
  | "confirmed"
  | "conditional"
  | "abstained"
  | "pending_review"
  | "rejected"
  | "error";

export interface TradeGraphEnvelope<T> {
  asOf: string;
  dataMode: TradeGraphDataMode;
  evidenceIds: string[];
  confidence: number;
  status: TradeGraphStatus;
  abstainReason: string | null;
  data: T;
}

export interface GraphEntity {
  entityId: string;
  entityType: string;
  canonicalName: string;
  aliases: string[];
  countryCode?: string | null;
  properties: Record<string, unknown>;
  sourceIds: string[];
  evidenceIds: string[];
  confidence: number;
  reviewStatus: string;
  recordedAt: string;
}

export interface StructuredFact {
  indicatorId?: string;
  name?: string;
  value?: number | string | boolean | null;
  actual?: number;
  consensus?: number;
  unit?: string;
  action?: string;
  [key: string]: unknown;
}

export interface ConditionalInterpretation {
  statement: string;
  conditions: string[];
  confidence: number;
}

export interface DomainEvent {
  eventId: string;
  graphLayer?: "historical_domain";
  eventType: string;
  title: string;
  description: string;
  eventTime: string;
  releasedAt: string;
  validFrom?: string | null;
  validTo?: string | null;
  countries: string[];
  currencies: string[];
  indicators?: string[];
  policyDomains?: string[];
  tradeDomains?: string[];
  riskTypes: string[];
  participants: string[];
  facts: StructuredFact[];
  interpretations: Array<string | ConditionalInterpretation>;
  sourceIds: string[];
  evidenceIds: string[];
  confidence: number;
  reviewStatus: string;
  properties: Record<string, unknown>;
  recordedAt: string;
}

export interface SystemProvenanceEvent {
  systemEventId: string;
  systemEventType: string;
  graphLayer: "system_provenance";
  title: string;
  description: string;
  eventTime: string;
  releasedAt: string;
  componentIds: string[];
  publisherIds: string[];
  evidenceIds: string[];
  eligibleForHistoricalDomainTimeline: false;
  eligibleForRiskPropagation: false;
  eligibleForSignalFeed: false;
  eligibleForChronosCovariate: false;
  reviewStatus: string;
  recordedAt: string;
}

export interface GraphObservation {
  observationId: string;
  indicatorId: string;
  value: number;
  unit: string;
  period: string;
  releasedAt: string;
  vintage: string;
  revisesObservationId?: string | null;
  sourceIds: string[];
  evidenceIds: string[];
  properties: Record<string, unknown>;
  confidence: number;
  recordedAt: string;
}

export interface GraphRelation {
  relationId: string;
  fromEntityId: string;
  relationType: string;
  toEntityId: string;
  properties: Record<string, unknown>;
  validFrom?: string | null;
  validTo?: string | null;
  observedAt?: string | null;
  recordedAt: string;
  sourceIds: string[];
  evidenceIds: string[];
  confidence: number;
  reviewStatus: string;
}

export interface GraphEvidence {
  evidenceId: string;
  sourceId: string;
  title: string;
  publisher: string;
  publishedAt: string;
  accessedAt: string;
  sourceType: string;
  authorityTier: number;
  locator: string;
  shortExcerpt?: string;
  summary: string;
  supports: string[];
  contentHash: string;
}

export interface BaseGraphSnapshot {
  version: string;
  loadedAt: string;
  path: string;
  entities: GraphEntity[];
  events: DomainEvent[];
  observations: GraphObservation[];
  relations: GraphRelation[];
  evidence: GraphEvidence[];
  systemProvenance: SystemProvenanceEvent[];
  manifest: Record<string, unknown>;
  validation: {
    criticalErrors: string[];
    warnings: string[];
    counts: Record<string, number>;
  };
}

export interface SourceArtifact {
  artifactId: string;
  sourceUrl: string;
  publisher: string;
  sourceType: "official" | "approved_market" | "news" | "internal_demo";
  publishedAt: string;
  collectedAt: string;
  content: string;
  contentHash: string;
  sourceReliability: number;
  evidenceId: string;
  structuredEvent?: IncomingEventCandidate;
}

export interface IncomingEventCandidate {
  eventType: string;
  title: string;
  description: string;
  eventTime?: string;
  releasedAt: string;
  validFrom?: string;
  validTo?: string;
  countries: string[];
  currencies: string[];
  indicators: string[];
  policyDomains: string[];
  tradeDomains: string[];
  riskTypes: string[];
  facts: StructuredFact[];
  interpretations: ConditionalInterpretation[];
  evidenceIds: string[];
  sourceReliability: number;
  extractionConfidence: number;
  participants?: string[];
  properties?: Record<string, unknown>;
}

export type IdentityDecision = "SAME_AS" | "POSSIBLY_SAME_AS" | "DISTINCT" | "ABSTAINED";

export interface EntityResolution {
  mention: string;
  entityId: string | null;
  decision: IdentityDecision;
  confidence: number;
  highRisk: boolean;
  reason: string;
}

export interface ProposedGraphMutation {
  mutationId: string;
  operation: "create_node" | "update_node" | "create_relation";
  payload: Record<string, unknown>;
  evidenceIds: string[];
  ontologyVersion: string;
  sourceArtifactId: string;
  idempotencyKey: string;
  confidence: number;
  riskLevel: "low" | "medium" | "critical";
  validationStatus: "pending" | "valid" | "invalid";
  approvalStatus: "auto" | "pending_review" | "approved" | "rejected";
  review?: {
    queuedAt: string;
    reviewedAt?: string;
    decision?: "approved" | "rejected";
    /** 원문 token이 아닌 제한된 reviewer fingerprint만 저장한다. */
    reviewerId?: string;
    note?: string;
    commitStatus?: "pending" | "committed" | "failed" | "not_applicable";
    commitError?: string;
  };
  validationErrors?: string[];
  validationChecks?: {
    shaclEventShape: boolean;
    evidence: boolean;
    temporal: boolean;
    layerSeparation: boolean;
    factInterpretationSeparation: boolean;
    duplicateFree: boolean;
    conflictFree: boolean;
  };
}

export interface OntologyExtensionProposal {
  proposalId: string;
  concept: string;
  suggestedParent: string | null;
  reason: string;
  evidenceIds: string[];
}

export type OntologyMappingResult =
  | { status: "mapped"; mutations: ProposedGraphMutation[] }
  | { status: "schema_extension_proposed"; proposal: OntologyExtensionProposal }
  | { status: "abstained"; reason: string };

export interface AgentRun {
  runId: string;
  artifactId: string;
  startedAt: string;
  completedAt: string;
  candidate: IncomingEventCandidate;
  resolutions: EntityResolution[];
  mapping: OntologyMappingResult;
  proposals: ProposedGraphMutation[];
  committedMutationIds: string[];
  eventId: string | null;
  status: TradeGraphStatus;
  abstainReason: string | null;
  stages: Array<{
    agent:
      | "source_watcher"
      | "event_extractor"
      | "entity_resolver"
      | "ontology_mapper"
      | "temporal_reconciler"
      | "evidence_conflict_validator"
      | "graph_commit_gate";
    status: "completed" | "abstained" | "pending_review" | "failed";
    note: string;
    at: string;
  }>;
}

export interface EventContextVector {
  textEmbedding?: number[];
  ontologyTypes: string[];
  graphPathTokens: string[];
  countries: string[];
  currencies: string[];
  indicators: string[];
  riskTypes: string[];
  regimeVector: {
    inflationPressure?: number;
    growthPressure?: number;
    riskOff?: number;
    liquidityStress?: number;
    carryUnwind?: number;
  };
  policyVector: {
    hawkishPressure?: number;
    dovishPressure?: number;
    policyUncertainty?: number;
  };
  sourceReliability: number;
}

export interface SimilarityBreakdown {
  ontology: number;
  graphPath: number;
  regime: number;
  policy: number;
  semantic: number;
  entity: number;
  temporal: number;
  evidence: number;
}

export interface GraphPath {
  nodes: string[];
  relations: string[];
}

export interface HistoricalAnalog {
  eventId: string;
  title: string;
  eventTime: string;
  totalSimilarity: number;
  /**
   * `partial_candidate`는 recall을 위한 완화 구간에서 찾았다는 뜻이다.
   * 최종 예측의 유사도 gate를 통과했다는 뜻으로 해석하면 안 된다.
   */
  retrievalTier: "eligible" | "partial_candidate";
  similarityThreshold: number;
  similarityBreakdown: SimilarityBreakdown;
  commonGraphPaths: GraphPath[];
  differences: string[];
  evidenceIds: string[];
  outcomeAvailability: "complete" | "partial" | "missing";
}

export type PartialAnalogAxis =
  | "actor"
  | "event_type"
  | "country"
  | "currency"
  | "policy_domain"
  | "indicator"
  | "supply_chain"
  | "risk_mechanism"
  | "temporal"
  | "market_confirmation";

export interface PartialAnalogCandidate {
  eventId: string;
  title: string;
  eventTime: string;
  /** 축별 참고사례 정렬용 점수이며 full historical-analog 점수가 아니다. */
  partialSimilarity: number;
  axisScores: Record<PartialAnalogAxis, number | null>;
  matchedAxes: PartialAnalogAxis[];
  evidenceIds: string[];
}

export interface PartialAnalogSearchResult {
  candidates: PartialAnalogCandidate[];
  axisCoverage: Record<PartialAnalogAxis, number>;
  novelty: NoveltyAssessment;
  evidenceIds: string[];
  rationale: string[];
  limitations: string[];
}

export interface HistoricalOutcomeDistribution {
  horizonBusinessDays: number;
  sampleCount: number;
  weightedSampleCount: number;
  fxReturn: { p10: number; p50: number; p90: number };
  realizedVolatility: { beforeMedian: number; afterMedian: number; deltaMedian: number };
  maxAdverseExcursion: { p50: number; p90: number };
  maxFavorableExcursion: { p50: number; p90: number };
  confidence: number;
  status: "available" | "low_sample" | "missing";
  dataMode: TradeGraphDataMode;
  limitations: string[];
}

export interface NoveltyAssessment {
  nearestSimilarity: number;
  analogCoverage: number;
  ontologyCoverage: number;
  unseenEntities: string[];
  unseenRelations: string[];
  status: "well_covered" | "partially_covered" | "novel" | "out_of_ontology";
}

export interface TimeSeriesColumn {
  name: string;
  timestamps: string[];
  values: Array<number | string | null>;
  availability: "historical" | "known_future";
  metadata: Record<string, unknown>;
}

export interface CompileCovariateFrameInput {
  /**
   * 관련 시장 시계열(UST2Y·VIX 등). seriesId → 영업일 grid 에 정렬된 값.
   * 호출자가 DB 에서 읽어 넣는다 — 프레임 컴파일은 동기 함수로 유지한다.
   * 비어 있으면 열을 만들지 않는다. 0 으로 채우면 모델이 빈 열을 학습 신호로 쓴다.
   */
  marketSeries?: Record<string, number[]>;
  event: DomainEvent;
  analogs: HistoricalAnalog[];
  outcomes: HistoricalOutcomeDistribution[];
  novelty: NoveltyAssessment;
  /**
   * Point-in-time knowledge cutoff for this forecast run. When omitted, the
   * event release instant is used, so post-release confirmations are excluded.
   */
  analysisAsOf?: string;
  horizonBusinessDays?: number;
  dueDate?: string;
  dueDateKnownAt?: string;
  dueDateEvidenceIds?: string[];
}

export interface CovariateFrame {
  frameId: string;
  asOf: string;
  analysisClock: {
    eventReleasedAt: string;
    requestedAnalysisAsOf: string | null;
    policy: "explicit_analysis_as_of" | "event_release_default";
    forecastStartsAt: string | null;
  };
  targetSeries: string[];
  historicalCovariates: TimeSeriesColumn[];
  knownFutureCovariates: TimeSeriesColumn[];
  sourceEventIds: string[];
  evidenceIds: string[];
  featureRegistryVersion: string;
  leakageCheck: { passed: boolean; violations: string[] };
}

export interface ProbabilisticForecast {
  modelName: string;
  modelVersion: string;
  generatedAt: string;
  asOf: string;
  horizonDays: number[];
  quantiles: Array<{ timestamp: string; p10: number; p50: number; p90: number }>;
  diagnostics: {
    inputCompleteness: number;
    modelConfidence: number;
    outOfDistributionScore?: number;
    provider?: "local" | "mock";
    isMock?: boolean;
  };
  evidenceIds: string[];
  covariateFrameId: string;
}

export interface ForecastDistribution {
  distributionId: string;
  asOf: string;
  horizonDays: number[];
  quantiles: Array<{ timestamp: string; p10: number; p50: number; p90: number }>;
  components: Array<{
    name:
      | "random_walk"
      | "moving_block_bootstrap"
      | "ewma"
      | "chronos"
      | "mock"
      | "analog";
    weight: number;
    confidence: number;
    dataMode: TradeGraphDataMode;
  }>;
  disagreementScore: number;
  intervalExpansionFactor: number;
  calibration: {
    method: string;
    coverage: number | null;
    sampleCount: number;
  };
  evidenceIds: string[];
  confidence: number;
  status: "calibrated" | "model_disagreement" | "abstained";
  abstainReason?: string;
}

export interface RiskDriver {
  driver: string;
  direction: "increase" | "decrease" | "mixed";
  contribution: number;
  explanation: string;
  evidenceIds: string[];
}

export interface ContextualDealInput {
  dealId: string;
  direction: Direction;
  currency: string;
  dueDate: string;
  netAmount: number;
  exposureDirection: "receivable" | "payable";
  currentHedgeRatio?: number;
  previousScore?: number;
  dueDateKnownAt?: string;
  dueDateEvidenceIds?: string[];
  budgetRate?: number;
  targetKrwReceipt?: number;
  maximumKrwPayment?: number;
}

export interface ContextualDealRiskAssessment {
  dealId: string;
  asOf: string;
  exposure: {
    currency: string;
    netAmount: number;
    direction: "receivable" | "payable";
    dueDate: string;
  };
  forecast: { p10: number; p50: number; p90: number } | null;
  risk: {
    thresholdProbability?: number;
    var?: number;
    cvar?: number;
    previousScore: number | null;
    currentScore: number | null;
    severity: "low" | "watch" | "caution" | "critical";
    tail: "lower_receipt" | "upper_payment";
  };
  analogs: HistoricalAnalog[];
  drivers: RiskDriver[];
  evidenceIds: string[];
  status: "confirmed" | "conditional" | "abstained";
  abstainReason?: string;
}

export interface DealContextRecord {
  contextRunId: string;
  eventId: string;
  forecastDistributionId: string;
  assessment: ContextualDealRiskAssessment;
  activeSignalIds: string[];
  dataMode: TradeGraphDataMode;
  updatedAt: string;
}

/**
 * 재평가 1회의 정본 스냅샷.
 *
 * tg_deal_contexts 는 거래당 최신 1건만 남긴다(ON CONFLICT DO UPDATE). 그래서
 * "왜 바뀌었나"를 물으면 답할 값이 없다. 이 레코드는 append-only 이고, 그때
 * 사용자에게 무엇을 보여줬는지를 그대로 보존한다 — 나중에 다시 계산하면
 * 오늘 값이 나오므로 "그때 이렇게 알려드렸다"를 주장할 수 없다.
 */
export interface DealReassessment {
  reassessmentId: string;
  dealId: string;
  eventId: string;
  contextRunId: string;
  forecastDistributionId: string;
  triggeredAt: string;

  event: {
    eventId: string;
    eventType: string;
    title: string;
    publisher: string;
    releasedAt: string;
    facts: StructuredFact[];
    /**
     * DomainEvent 와 같은 타입을 그대로 쓴다. base graph 에는 조건·신뢰도 없이
     * 문장만 있는 항목이 실제로 들어 있는데(05_event_registry.jsonl), 이를
     * ConditionalInterpretation 으로 변환하려면 없는 confidence 를 지어내야 한다.
     * 원문이 말하지 않은 수치를 만들지 않는다 — 화면이 "조건 미기재"로 표시한다.
     */
    interpretations: Array<string | ConditionalInterpretation>;
    evidenceIds: string[];
    confidence: number;
    reviewStatus: string;
  };

  analogs: HistoricalAnalog[];
  novelty: NoveltyAssessment;
  /** 유사사건이 실제로 한 일. 분포 기여가 아니라 구간 확대·보류 판정이다. */
  intervalEffect: {
    widenedPct: number;
    abstained: boolean;
    note: string;
  };

  assessment: ContextualDealRiskAssessment;
  forecastSummary: {
    distributionId: string;
    asOf: string;
    status: ForecastDistribution["status"];
    confidence: number;
    provider: string;
    isMock: boolean;
    disagreementScore: number;
  };

  harness: {
    runId: string | null;
    artifactId: string | null;
    startedAt: string | null;
    completedAt: string | null;
    status: TradeGraphStatus | null;
    abstainReason: string | null;
    stages: AgentRun["stages"];
    ontology: { status: string; concept: string | null };
    validationChecks: NonNullable<ProposedGraphMutation["validationChecks"]> | null;
    approvalStatus: string | null;
    riskLevel: string | null;
    leakageCheck: { passed: boolean; violations: string[] };
  } | null;

  /**
   * 규칙 7축 점수의 재계산 전후. recomputed=false 면 after 에 before 를
   * 복사하지 않는다 — 실패를 "변화 없음"으로 읽히게 두지 않는다.
   */
  ruleScore: {
    before: number | null;
    after: number | null;
    recomputed: boolean;
    reason: string | null;
  };

  evidenceIds: string[];
  dataMode: TradeGraphDataMode;
}

/** 목록 API·타임라인이 쓰는 축약형. payload 전문을 내려보내지 않는다. */
export interface ReassessmentSummary {
  reassessmentId: string;
  dealId: string;
  eventId: string;
  eventTitle: string;
  triggeredAt: string;
  status: ContextualDealRiskAssessment["status"];
  severity: ContextualDealRiskAssessment["risk"]["severity"];
  previousScore: number | null;
  currentScore: number | null;
  ruleScoreAfter: number | null;
  ruleScoreRecomputed: boolean;
  isMock: boolean;
  approvalStatus: string | null;
  abstainReason: string | null;
}

export interface TradeGraphSignal {
  signalId: string;
  signalType:
    | "occurred_event"
    | "upcoming_event"
    | "model_outlook"
    | "conditional_scenario"
    | "abstention";
  title: string;
  severity: "low" | "watch" | "caution" | "critical";
  createdAt: string;
  asOf: string;
  eventId: string | null;
  dealId: string | null;
  fact: string;
  interpretation: string;
  /**
   * @deprecated riskRange·earlyWarning 으로 나눴다. 저장된 옛 신호를 읽을 때만 쓴다.
   *
   * 한 칸에 섞여 있는 동안 "기준모델·유사사건 분포를 결합했다"고 적혀 있었는데,
   * 유사사건 가중치는 0이라 분포에 결합되지 않는다. 칸을 나누면서 문구를 실제
   * 계산과 맞췄다 — 유사사건은 분포가 아니라 구간 확대·보류 판정에만 쓰인다.
   */
  modelResult: string;
  /** 분포가 말하는 것 — 어떤 성분이 실제로 기여했는가 */
  riskRange?: string;
  /** 조기경보 계층 — 유사사건·신규성이 실제로 쓰인 곳 */
  earlyWarning?: string;
  dealImpact: string;
  recommendedActions: string[];
  evidenceIds: string[];
  confidence: number;
  status: "confirmed" | "conditional" | "abstained";
  abstainReason?: string;
}

export interface EvidencePathNode {
  id: string;
  type:
    | "event"
    | "context"
    | "market_confirmation"
    | "analog"
    | "covariate"
    | "forecast"
    | "deal"
    | "risk"
    | "evidence";
  label: string;
  source?: string;
  releasedAt?: string;
  locator?: string;
  confidence: number;
  syncedAt: string;
  evidenceIds: string[];
}

export interface EvidencePathEdge {
  from: string;
  to: string;
  relation:
    | "CONTRIBUTES_TO"
    | "CONDITIONED_BY"
    | "CONFIRMED_BY"
    | "DERIVED_FROM"
    | "SUPPORTED_BY"
    | "AFFECTS";
  meaning: string;
}

export interface EvidencePath {
  eventId: string;
  nodes: EvidencePathNode[];
  edges: EvidencePathEdge[];
}

export type StreamEventName =
  | "knowledge_update_proposed"
  | "knowledge_update_reviewed"
  | "knowledge_update_committed"
  | "historical_analogs_ready"
  | "forecast_updated"
  | "deal_risk_updated"
  | "risk_signal_created";

export interface StreamEvent {
  id: string;
  event: StreamEventName;
  at: string;
  data: Record<string, unknown>;
}

export interface DemoScenarioSummary {
  id: "employment" | "tariff" | "logistics" | "novel";
  label: string;
  description: string;
  expectedStatus: "conditional" | "abstained";
}

export interface EventAnalysis {
  event: DomainEvent;
  analogs: HistoricalAnalog[];
  outcomes: HistoricalOutcomeDistribution[];
  novelty: NoveltyAssessment;
  covariateFrame: CovariateFrame;
  baselineForecast: ProbabilisticForecast;
  conditionalForecast: ProbabilisticForecast;
  forecast: ForecastDistribution;
  dealRisks: ContextualDealRiskAssessment[];
  signals: TradeGraphSignal[];
  evidencePath: EvidencePath;
  metrics: {
    analogSearchLatencyMs: number;
    analogCount: number;
    noAnalog: boolean;
    abstained: boolean;
    evidenceMissingRate: number;
  };
}

export interface DemoIngestResult {
  scenario: DemoScenarioSummary["id"];
  run: AgentRun;
  analysis: EventAnalysis | null;
  novelty: NoveltyAssessment;
  /** out-of-ontology 사건의 설명용 축별 후보. 예측용 HistoricalAnalog가 아니다. */
  partialAnalogSearch: PartialAnalogSearchResult | null;
  signals: TradeGraphSignal[];
  reusedCommittedEvent: boolean;
}
