import { tradeGraphConfig } from "@/lib/tradegraph/config";
import { graphState } from "@/lib/tradegraph/repository";
import type {
  DomainEvent,
  EventContextVector,
  GraphPath,
  HistoricalAnalog,
  IncomingEventCandidate,
  NoveltyAssessment,
  PartialAnalogAxis,
  PartialAnalogCandidate,
  PartialAnalogSearchResult,
  SimilarityBreakdown,
} from "@/lib/tradegraph/types";

type SimilarityKey = keyof SimilarityBreakdown;

const CATEGORY: Record<string, string> = {
  CentralBankDecision: "macro_policy",
  EconomicDataRelease: "macro_policy",
  MarketObservationEvent: "macro_policy",
  MarketStressEpisode: "macro_policy",
  TariffPolicy: "trade_policy",
  TradeNegotiationOutcome: "trade_policy",
  TradePolicyEffective: "trade_policy",
  TradePolicyEnacted: "trade_policy",
  ExportControlRule: "trade_policy",
  RegulationEffective: "regulation",
  SanctionsPolicyEvent: "regulation",
  LogisticsDisruption: "logistics",
  LogisticsRiskAssessment: "logistics",
  SupportProgram: "support",
};

function normalizedTokens(text: string): Set<string> {
  return new Set(
    text
      .normalize("NFKC")
      .toLowerCase()
      .replace(/[^\p{Letter}\p{Number}_]+/gu, " ")
      .split(/\s+/u)
      .filter((token) => token.length >= 2),
  );
}

function jaccard(left: Iterable<string>, right: Iterable<string>): number {
  const a = new Set(left);
  const b = new Set(right);
  if (!a.size && !b.size) return 1;
  if (!a.size || !b.size) return 0;
  let intersection = 0;
  for (const value of a) if (b.has(value)) intersection += 1;
  return intersection / (a.size + b.size - intersection);
}

function cosineObject(
  left: Record<string, number | undefined>,
  right: Record<string, number | undefined>,
): number {
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  let dot = 0;
  let normLeft = 0;
  let normRight = 0;
  for (const key of keys) {
    const a = left[key] ?? 0;
    const b = right[key] ?? 0;
    dot += a * b;
    normLeft += a * a;
    normRight += b * b;
  }
  if (!normLeft && !normRight) return 1;
  if (!normLeft || !normRight) return 0;
  return Math.max(0, Math.min(1, dot / Math.sqrt(normLeft * normRight)));
}

function keywordScore(text: string, positive: RegExp, negative?: RegExp): number {
  if (positive.test(text)) return 1;
  if (negative?.test(text)) return -1;
  return 0;
}

function eventText(event: DomainEvent): string {
  return [
    event.title,
    event.description,
    ...event.interpretations.map((item) => (typeof item === "string" ? item : item.statement)),
    ...(event.policyDomains ?? []),
    ...(event.tradeDomains ?? []),
  ].join(" ");
}

function graphPathTokens(event: DomainEvent, relationTypes: string[]): string[] {
  const derived = [
    ...event.riskTypes.map((risk) => `AFFECTS:${risk}`),
    ...event.currencies.map((currency) => `CURRENCY:${currency}`),
    ...(event.policyDomains ?? []).map((domain) => `POLICY:${domain}`),
    ...(event.tradeDomains ?? []).map((domain) => `TRADE:${domain}`),
  ];
  return [...new Set([...relationTypes, ...derived])];
}

export async function contextVector(event: DomainEvent): Promise<EventContextVector> {
  const state = await graphState();
  const relationTypes = state.base.relations
    .filter((relation) => relation.fromEntityId === event.eventId)
    .map((relation) => relation.relationType);
  const text = eventText(event);
  const lower = text.toLowerCase();
  const propertyRegime = Array.isArray(event.properties.regime)
    ? event.properties.regime.map(String).join(" ").toLowerCase()
    : "";
  const full = `${lower} ${propertyRegime}`;
  return {
    ontologyTypes: [event.eventType, CATEGORY[event.eventType] ?? "unknown"],
    graphPathTokens: graphPathTokens(event, relationTypes),
    countries: event.countries,
    currencies: event.currencies,
    indicators: event.indicators ?? [],
    riskTypes: event.riskTypes,
    regimeVector: {
      inflationPressure: keywordScore(full, /inflation|임금|물가|hawk|긴축/),
      growthPressure: keywordScore(full, /growth|employment|고용|수요/, /recession|침체/),
      riskOff: keywordScore(full, /risk.?off|stress|disruption|war|차질|위험회피/),
      liquidityStress: keywordScore(full, /liquidity|funding|유동성|자금/),
      carryUnwind: keywordScore(full, /carry|yen|엔화|unwind/),
    },
    policyVector: {
      hawkishPressure: keywordScore(full, /hawk|hike|tighten|매파|인상/),
      dovishPressure: keywordScore(full, /dove|cut|ease|비둘기|인하/),
      policyUncertainty: keywordScore(full, /uncertain|tariff|sanction|관세|제재|예고/),
    },
    sourceReliability: event.confidence,
  };
}

function ontologyTypeSimilarity(currentType: string, candidateType: string): number {
  if (currentType === candidateType) return 1;
  const left = CATEGORY[currentType];
  const right = CATEGORY[candidateType];
  if (left && left === right) return 0.68;
  if (
    (left === "trade_policy" && right === "regulation") ||
    (left === "regulation" && right === "trade_policy")
  ) {
    return 0.45;
  }
  return 0.12;
}

function ontologySimilarity(current: DomainEvent, candidate: DomainEvent): number {
  return ontologyTypeSimilarity(current.eventType, candidate.eventType);
}

function temporalSimilarity(current: DomainEvent, candidate: DomainEvent): number {
  const distanceYears =
    Math.abs(Date.parse(current.releasedAt) - Date.parse(candidate.releasedAt)) /
    (365.25 * 24 * 60 * 60 * 1_000);
  return Math.exp(-distanceYears / 4);
}

function commonPaths(current: EventContextVector, candidate: EventContextVector): GraphPath[] {
  const shared = current.graphPathTokens
    .filter((token) => candidate.graphPathTokens.includes(token))
    .slice(0, 4);
  return shared.map((token) => {
    const [relation, target = "Context"] = token.split(":");
    return { nodes: ["CurrentEvent", target, "HistoricalAnalog"], relations: [relation] };
  });
}

function differences(current: DomainEvent, candidate: DomainEvent): string[] {
  const output: string[] = [];
  const countryOnlyCurrent = current.countries.filter((value) => !candidate.countries.includes(value));
  const countryOnlyCandidate = candidate.countries.filter((value) => !current.countries.includes(value));
  if (current.eventType !== candidate.eventType) {
    output.push(`사건 유형: 현재 ${current.eventType}, 과거 ${candidate.eventType}`);
  }
  if (countryOnlyCurrent.length || countryOnlyCandidate.length) {
    output.push(
      `국가 범위 차이: 현재 고유 ${countryOnlyCurrent.join(", ") || "없음"} / 과거 고유 ${
        countryOnlyCandidate.join(", ") || "없음"
      }`,
    );
  }
  const currentPolicy = current.policyDomains ?? [];
  const candidatePolicy = candidate.policyDomains ?? [];
  if (jaccard(currentPolicy, candidatePolicy) < 0.5) {
    output.push("정책·시장 국면이 완전히 같지 않습니다.");
  }
  if (Date.parse(current.releasedAt) - Date.parse(candidate.releasedAt) > 3 * 365 * 86_400_000) {
    output.push("3년 이상 시차가 있어 시장 구조 차이를 고려해야 합니다.");
  }
  if (!output.length) output.push("발표 전 가격 반영과 동시 시장 신호는 별도 확인이 필요합니다.");
  return output;
}

function hardFilter(current: DomainEvent, candidate: DomainEvent): boolean {
  if (candidate.graphLayer !== "historical_domain") return false;
  if (candidate.reviewStatus === "abstained") return false;
  if (!candidate.evidenceIds.length) return false;
  if (Date.parse(candidate.releasedAt) >= Date.parse(current.releasedAt)) return false;
  const sameCategory = CATEGORY[current.eventType] === CATEGORY[candidate.eventType];
  const sameType = current.eventType === candidate.eventType;
  if (!sameCategory && !sameType) return false;
  const currencyOverlap = current.currencies.some((value) => candidate.currencies.includes(value));
  const countryOverlap = current.countries.some((value) => candidate.countries.includes(value));
  const riskOverlap = current.riskTypes.some((value) => candidate.riskTypes.includes(value));
  return (currencyOverlap || countryOverlap) && riskOverlap;
}

export async function findHistoricalAnalogs(
  current: DomainEvent,
  limit = tradeGraphConfig.analogLimit,
): Promise<HistoricalAnalog[]> {
  const state = await graphState();
  const currentVector = await contextVector(current);
  const candidates = [...state.events.values()].filter((event) => hardFilter(current, event));

  const scored = await Promise.all(
    candidates.map(async (candidate) => {
      const vector = await contextVector(candidate);
      const sourceEvidence = candidate.evidenceIds
        .map((id) => state.evidence.get(id))
        .filter((item) => item !== undefined);
      const authority =
        sourceEvidence.length > 0
          ? sourceEvidence.reduce((sum, item) => sum + (item.authorityTier <= 1 ? 1 : 0.6), 0) /
            sourceEvidence.length
          : 0;
      const entity =
        (jaccard(currentVector.countries, vector.countries) +
          jaccard(currentVector.currencies, vector.currencies) +
          jaccard(currentVector.indicators, vector.indicators)) /
        3;
      const breakdown: SimilarityBreakdown = {
        ontology: ontologySimilarity(current, candidate),
        graphPath: jaccard(currentVector.graphPathTokens, vector.graphPathTokens),
        regime: cosineObject(currentVector.regimeVector, vector.regimeVector),
        policy: cosineObject(currentVector.policyVector, vector.policyVector),
        semantic: jaccard(normalizedTokens(eventText(current)), normalizedTokens(eventText(candidate))),
        entity,
        temporal: temporalSimilarity(current, candidate),
        evidence: Math.min(currentVector.sourceReliability, vector.sourceReliability, authority),
      };
      const totalSimilarity = (Object.keys(breakdown) as SimilarityKey[]).reduce(
        (sum, key) => sum + breakdown[key] * tradeGraphConfig.similarityWeights[key],
        0,
      );
      const analog: HistoricalAnalog = {
        eventId: candidate.eventId,
        title: candidate.title,
        eventTime: candidate.eventTime,
        totalSimilarity: Number(totalSimilarity.toFixed(4)),
        retrievalTier:
          totalSimilarity >= tradeGraphConfig.similarityThreshold
            ? "eligible"
            : "partial_candidate",
        similarityThreshold: tradeGraphConfig.similarityThreshold,
        similarityBreakdown: Object.fromEntries(
          Object.entries(breakdown).map(([key, value]) => [key, Number(value.toFixed(4))]),
        ) as unknown as SimilarityBreakdown,
        commonGraphPaths: commonPaths(currentVector, vector),
        differences: differences(current, candidate),
        evidenceIds: candidate.evidenceIds,
        // Base Graph에는 시장 outcome registry가 없으므로 live series 연결 전에는 partial이다.
        outcomeAvailability: "partial",
      };
      return analog;
    }),
  );

  return scored
    .filter((item) => item.totalSimilarity >= tradeGraphConfig.similarityThreshold * 0.65)
    .sort((a, b) => b.totalSimilarity - a.totalSimilarity)
    .slice(0, limit);
}

export function assessNovelty(
  event: DomainEvent | null,
  analogs: HistoricalAnalog[],
  options: { outOfOntology?: boolean; unseenEntities?: string[]; unseenRelations?: string[] } = {},
): NoveltyAssessment {
  const nearestSimilarity = analogs[0]?.totalSimilarity ?? 0;
  const eligibleAnalogs = analogs.filter(
    (analog) =>
      analog.totalSimilarity >= tradeGraphConfig.similarityThreshold &&
      analog.retrievalTier !== "partial_candidate",
  );
  const analogCoverage = Math.min(
    1,
    eligibleAnalogs.length / Math.max(3, tradeGraphConfig.analogLimit),
  );
  const ontologyCoverage = options.outOfOntology ? 0 : event ? 1 : 0;
  let status: NoveltyAssessment["status"];
  if (options.outOfOntology) status = "out_of_ontology";
  else if (nearestSimilarity < tradeGraphConfig.similarityThreshold) status = "novel";
  else if (nearestSimilarity >= tradeGraphConfig.wellCoveredThreshold && analogCoverage >= 0.6) {
    status = "well_covered";
  } else if (nearestSimilarity >= tradeGraphConfig.partiallyCoveredThreshold || analogs.length >= 2) {
    status = "partially_covered";
  } else {
    status = "novel";
  }
  return {
    nearestSimilarity,
    analogCoverage: Number(analogCoverage.toFixed(4)),
    ontologyCoverage,
    unseenEntities: options.unseenEntities ?? [],
    unseenRelations: options.unseenRelations ?? [],
    status,
  };
}

const PARTIAL_AXES: PartialAnalogAxis[] = [
  "actor",
  "event_type",
  "country",
  "currency",
  "policy_domain",
  "indicator",
  "supply_chain",
  "risk_mechanism",
  "temporal",
  "market_confirmation",
];

const CONCEPT_PATTERNS: Array<[string, RegExp]> = [
  [
    "logistics",
    /\b(?:logistics|shipping|maritime|route|port|supply[\s_-]?chain)\b|물류|해상|항만|항로|공급망/iu,
  ],
  [
    "regulation",
    /\b(?:regulation|rule|control|mandate|compliance)\b|의무|규정|규제|통제|준법/iu,
  ],
  ["settlement", /\b(?:settlement|payment|account)\b|결제|지급|계좌/iu],
  [
    "certification",
    /\b(?:certification|authentication|identity|quantum)\b|인증|신원|양자/iu,
  ],
  ["carbon", /\b(?:carbon|emission|cbam)\b|탄소|배출/iu],
  ["energy", /\b(?:energy|oil|gas|commodity)\b|에너지|유가|원자재/iu],
  [
    "geopolitical",
    /\b(?:geopolit\w*|sanction|conflict|attack|war)\b|지정학|제재|분쟁|공격/iu,
  ],
  ["risk_off", /\b(?:risk.?off|stress|volatility)\b|위험회피|스트레스|변동성/iu],
  [
    "monetary",
    /\b(?:central.?bank|rate|hawk|dove)\b|금리|긴축|완화|매파|비둘기/iu,
  ],
  ["trade", /\b(?:tariff|export|import|customs|trade)\b|관세|수출|수입|통상/iu],
];

function candidateText(candidate: IncomingEventCandidate): string {
  return [
    candidate.eventType,
    candidate.title,
    candidate.description,
    ...candidate.policyDomains,
    ...candidate.tradeDomains,
    ...candidate.riskTypes,
    ...candidate.interpretations.map((item) => item.statement),
  ].join(" ");
}

function concepts(text: string): string[] {
  return CONCEPT_PATTERNS.filter(([, pattern]) => pattern.test(text)).map(([name]) => name);
}

function conceptsForAxis(values: string[], allowed: string[]): string[] {
  return values.filter((value) => allowed.includes(value));
}

function overlapAxis(current: string[], candidate: string[]): number | null {
  if (!current.length) return null;
  if (!candidate.length) return 0;
  return jaccard(current, candidate);
}

function numericProperty(
  properties: Record<string, unknown> | undefined,
  name: string,
): number | null {
  const value = properties?.[name];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function partialAxisScores(
  current: IncomingEventCandidate,
  candidate: DomainEvent,
): Record<PartialAnalogAxis, number | null> {
  const currentConcepts = concepts(candidateText(current));
  const historicalConcepts = concepts(eventText(candidate));
  const policyConcepts = ["regulation", "certification", "carbon", "trade"];
  const supplyChainConcepts = ["logistics", "energy"];
  const riskConcepts = [
    "logistics",
    "regulation",
    "settlement",
    "certification",
    "carbon",
    "energy",
    "geopolitical",
    "risk_off",
    "monetary",
    "trade",
  ];
  const currentMarketConfirmation = numericProperty(current.properties, "marketConfirmation");
  const historicalMarketConfirmation = numericProperty(
    candidate.properties,
    "marketConfirmation",
  );
  const distanceYears =
    Math.abs(Date.parse(current.releasedAt) - Date.parse(candidate.releasedAt)) /
    (365.25 * 24 * 60 * 60 * 1_000);
  return {
    actor: overlapAxis(current.participants ?? [], candidate.participants),
    event_type:
      CATEGORY[current.eventType] || current.eventType === candidate.eventType
        ? ontologyTypeSimilarity(current.eventType, candidate.eventType)
        : 0,
    country: overlapAxis(current.countries, candidate.countries),
    currency: overlapAxis(current.currencies, candidate.currencies),
    policy_domain: overlapAxis(
      [...current.policyDomains, ...conceptsForAxis(currentConcepts, policyConcepts)],
      [
        ...(candidate.policyDomains ?? []),
        ...conceptsForAxis(historicalConcepts, policyConcepts),
      ],
    ),
    indicator: overlapAxis(current.indicators, candidate.indicators ?? []),
    supply_chain: overlapAxis(
      [
        ...current.tradeDomains,
        ...conceptsForAxis(currentConcepts, supplyChainConcepts),
      ],
      [
        ...(candidate.tradeDomains ?? []),
        ...conceptsForAxis(historicalConcepts, supplyChainConcepts),
      ],
    ),
    risk_mechanism: overlapAxis(
      [...current.riskTypes, ...conceptsForAxis(currentConcepts, riskConcepts)],
      [...candidate.riskTypes, ...conceptsForAxis(historicalConcepts, riskConcepts)],
    ),
    temporal: Number.isFinite(distanceYears) ? Math.exp(-distanceYears / 4) : null,
    market_confirmation:
      currentMarketConfirmation === null
        ? null
        : historicalMarketConfirmation === null
          ? 0
          : Math.max(
              0,
              1 -
                Math.min(
                  1,
                  Math.abs(currentMarketConfirmation - historicalMarketConfirmation) / 2,
                ),
            ),
  };
}

/**
 * 온톨로지 밖의 입력을 DomainEvent로 위조하거나 commit하지 않고, 원본 candidate의
 * 축을 기존 사건과 직접 비교한다. 결과는 설명용 partial evidence이며 예측 gate를
 * 통과한 historical analog로 사용해서는 안 된다.
 */
export async function findPartialAnalogsForCandidate(
  current: IncomingEventCandidate,
  limit = tradeGraphConfig.analogLimit,
): Promise<PartialAnalogSearchResult> {
  const state = await graphState();
  const candidates: PartialAnalogCandidate[] = [...state.events.values()]
    .filter(
      (candidate) =>
        candidate.graphLayer === "historical_domain" &&
        candidate.reviewStatus !== "abstained" &&
        candidate.evidenceIds.length > 0 &&
        Date.parse(candidate.releasedAt) < Date.parse(current.releasedAt),
    )
    .map((candidate) => {
      const axisScores = partialAxisScores(current, candidate);
      const availableScores = PARTIAL_AXES.flatMap((axis) => {
        const score = axisScores[axis];
        return score === null ? [] : [score];
      });
      const partialSimilarity = availableScores.length
        ? availableScores.reduce((sum, score) => sum + score, 0) /
          availableScores.length
        : 0;
      const matchedAxes = PARTIAL_AXES.filter((axis) => (axisScores[axis] ?? 0) > 0);
      return {
        eventId: candidate.eventId,
        title: candidate.title,
        eventTime: candidate.eventTime,
        partialSimilarity: Number(partialSimilarity.toFixed(4)),
        axisScores: Object.fromEntries(
          PARTIAL_AXES.map((axis) => [
            axis,
            axisScores[axis] === null ? null : Number(axisScores[axis].toFixed(4)),
          ]),
        ) as Record<PartialAnalogAxis, number | null>,
        matchedAxes,
        evidenceIds: candidate.evidenceIds,
      };
    })
    .filter((candidate) => candidate.matchedAxes.length > 0)
    .sort(
      (left, right) =>
        right.matchedAxes.length - left.matchedAxes.length ||
        right.partialSimilarity - left.partialSimilarity,
    )
    .slice(0, Math.max(1, limit));

  const axisCoverage = Object.fromEntries(
    PARTIAL_AXES.map((axis) => [
      axis,
      Number(
        Math.max(
          0,
          ...candidates.map((candidate) => candidate.axisScores[axis] ?? 0),
        ).toFixed(4),
      ),
    ]),
  ) as Record<PartialAnalogAxis, number>;
  const coveredAxes = PARTIAL_AXES.filter((axis) => axisCoverage[axis] > 0);
  const knownEntityIds = new Set(state.base.entities.map((entity) => entity.entityId));
  const knownRisks = new Set(state.base.events.flatMap((event) => event.riskTypes));
  const evidenceIds = [
    ...new Set([
      ...current.evidenceIds,
      ...candidates.flatMap((candidate) => candidate.evidenceIds),
    ]),
  ];

  return {
    candidates,
    axisCoverage,
    novelty: {
      nearestSimilarity: candidates[0]?.partialSimilarity ?? 0,
      analogCoverage: Number((coveredAxes.length / PARTIAL_AXES.length).toFixed(4)),
      ontologyCoverage: 0,
      unseenEntities: (current.participants ?? []).filter(
        (entity) => !knownEntityIds.has(entity),
      ),
      unseenRelations: [
        ...current.riskTypes
          .filter((risk) => !knownRisks.has(risk))
          .map((risk) => `risk:${risk}`),
        ...current.policyDomains
          .filter(
            (domain) =>
              !state.base.events.some((event) => event.policyDomains?.includes(domain)),
          )
          .map((domain) => `policy:${domain}`),
        ...current.tradeDomains
          .filter(
            (domain) =>
              !state.base.events.some((event) => event.tradeDomains?.includes(domain)),
          )
          .map((domain) => `trade:${domain}`),
      ],
      status: "out_of_ontology",
    },
    evidenceIds,
    rationale: coveredAxes.map(
      (axis) => `${axis} 축에서 기존 사건 근거가 부분적으로 발견됐습니다.`,
    ),
    limitations: [
      "축별 후보를 하나의 합성 역사 사건으로 결합하지 않습니다.",
      "partialSimilarity는 설명용 정렬 점수이며 최종 analog similarity 임계치를 통과하지 않습니다.",
      "out_of_ontology 상태에서는 위험 방향과 거래 행동을 단정하지 않습니다.",
    ],
  };
}
