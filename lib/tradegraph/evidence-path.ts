import type {
  ContextualDealRiskAssessment,
  CovariateFrame,
  DomainEvent,
  EvidencePath,
  ForecastDistribution,
  GraphEvidence,
  HistoricalAnalog,
} from "@/lib/tradegraph/types";

function evidenceNode(evidence: GraphEvidence, syncedAt: string): EvidencePath["nodes"][number] {
  return {
    id: evidence.evidenceId,
    type: "evidence",
    label: evidence.title,
    source: evidence.publisher,
    releasedAt: evidence.publishedAt,
    locator: evidence.locator,
    confidence: evidence.authorityTier <= 1 ? 1 : 0.65,
    syncedAt,
    evidenceIds: [evidence.evidenceId],
  };
}

export function buildEvidencePath(input: {
  event: DomainEvent;
  analogs: HistoricalAnalog[];
  frame: CovariateFrame;
  forecast: ForecastDistribution;
  dealRisks: ContextualDealRiskAssessment[];
  evidenceById: Map<string, GraphEvidence>;
}): EvidencePath {
  const syncedAt = new Date().toISOString();
  const contextId = `CTX-${input.event.eventId}`;
  const marketId = `MKT-${input.event.eventId}`;
  const marketConfirmation = input.event.properties.marketConfirmation;
  const marketObservedAt = input.event.properties.marketConfirmationObservedAt;
  const hasMarketConfirmation =
    typeof marketConfirmation === "number" &&
    Number.isFinite(marketConfirmation) &&
    typeof marketObservedAt === "string" &&
    Number.isFinite(Date.parse(marketObservedAt)) &&
    Date.parse(marketObservedAt) <= Date.parse(input.forecast.asOf);
  const nodes: EvidencePath["nodes"] = [
    {
      id: input.event.eventId,
      type: "event",
      label: input.event.title,
      source: input.event.sourceIds.join(", "),
      releasedAt: input.event.releasedAt,
      confidence: input.event.confidence,
      syncedAt,
      evidenceIds: input.event.evidenceIds,
    },
    {
      id: contextId,
      type: "context",
      label: [
        ...(input.event.policyDomains ?? []),
        ...(input.event.tradeDomains ?? []),
        ...input.event.riskTypes,
      ].join(" · "),
      confidence: Math.min(0.9, input.event.confidence),
      syncedAt,
      evidenceIds: input.event.evidenceIds,
    },
    ...(hasMarketConfirmation
      ? [{
          id: marketId,
          type: "market_confirmation" as const,
          label: "시장 확인 신호",
          releasedAt: marketObservedAt,
          confidence: marketConfirmation,
          syncedAt,
          evidenceIds: input.event.evidenceIds,
        }]
      : []),
    ...input.analogs.slice(0, 5).map((analog) => ({
      id: analog.eventId,
      type: "analog" as const,
      label: analog.title,
      releasedAt: analog.eventTime,
      confidence: analog.totalSimilarity,
      syncedAt,
      evidenceIds: analog.evidenceIds,
    })),
    {
      id: input.frame.frameId,
      type: "covariate",
      label: `KG2TS CovariateFrame ${input.frame.featureRegistryVersion}`,
      confidence: input.frame.leakageCheck.passed ? 0.85 : 0,
      syncedAt,
      evidenceIds: input.frame.evidenceIds,
    },
    {
      id: input.forecast.distributionId,
      type: "forecast",
      label:
        input.forecast.status === "model_disagreement"
          ? "보정 예측분포 · 모델 불일치"
          : "보정 조건부 예측분포",
      confidence: input.forecast.confidence,
      syncedAt,
      evidenceIds: input.forecast.evidenceIds,
    },
    ...input.dealRisks.flatMap((assessment) => [
      {
        id: assessment.dealId,
        type: "deal" as const,
        label: `${assessment.dealId} · ${assessment.exposure.direction}`,
        confidence: 1,
        syncedAt,
        evidenceIds: assessment.evidenceIds,
      },
      {
        id: `RISK-${assessment.dealId}-${input.forecast.distributionId}`,
        type: "risk" as const,
        label:
          assessment.risk.tail === "lower_receipt"
            ? "순수취액 하단위험"
            : "순지급액 상단위험",
        confidence: assessment.status === "abstained" ? 0 : input.forecast.confidence,
        syncedAt,
        evidenceIds: assessment.evidenceIds,
      },
    ]),
  ];
  const evidenceIds = new Set(nodes.flatMap((node) => node.evidenceIds));
  for (const id of evidenceIds) {
    const evidence = input.evidenceById.get(id);
    if (evidence) nodes.push(evidenceNode(evidence, syncedAt));
  }

  const edges: EvidencePath["edges"] = [
    {
      from: input.event.eventId,
      to: contextId,
      relation: "CONTRIBUTES_TO",
      meaning: "사건은 이 맥락에 기여할 수 있으며 단정적 인과를 뜻하지 않습니다.",
    },
    ...(hasMarketConfirmation
      ? [{
          from: contextId,
          to: marketId,
          relation: "CONFIRMED_BY" as const,
          meaning: "관측시각이 기준시점 이전인 시장 확인값만 연결합니다.",
        }]
      : []),
    ...input.analogs.slice(0, 5).map((analog) => ({
      from: contextId,
      to: analog.eventId,
      relation: "CONDITIONED_BY" as const,
      meaning: "유사 과거사건은 인과 선례가 아닌 조건부 참고 사례입니다.",
    })),
    ...input.analogs.slice(0, 5).map((analog) => ({
      from: analog.eventId,
      to: input.frame.frameId,
      relation: "DERIVED_FROM" as const,
      meaning: "analog_* 피처는 유사사건 집합의 분포 요약입니다.",
    })),
    {
      from: input.frame.frameId,
      to: input.forecast.distributionId,
      relation: "DERIVED_FROM",
      meaning: "그래프를 직접 입력하지 않고 누수 검사를 통과한 공변량을 사용합니다.",
    },
    ...input.dealRisks.flatMap((assessment) => [
      {
        from: input.forecast.distributionId,
        to: `RISK-${assessment.dealId}-${input.forecast.distributionId}`,
        relation: "DERIVED_FROM" as const,
        meaning: "ForecastDistribution은 경제 위험이 아니라 거래 위험 계산 입력입니다.",
      },
      {
        from: assessment.dealId,
        to: `RISK-${assessment.dealId}-${input.forecast.distributionId}`,
        relation: "DERIVED_FROM" as const,
        meaning: "DealTwin의 방향·순노출·결제일과 결합해 거래별 위험을 계산합니다.",
      },
    ]),
    ...input.event.evidenceIds.map((id) => ({
      from: input.event.eventId,
      to: id,
      relation: "SUPPORTED_BY" as const,
      meaning: "원문 Evidence가 사건의 사실 필드를 뒷받침합니다.",
    })),
    ...input.analogs.flatMap((analog) =>
      analog.evidenceIds.map((id) => ({
        from: analog.eventId,
        to: id,
        relation: "SUPPORTED_BY" as const,
        meaning: "이 Evidence는 해당 과거사건의 사실 필드를 뒷받침합니다.",
      })),
    ),
    ...input.frame.evidenceIds.map((id) => ({
      from: input.frame.frameId,
      to: id,
      relation: "SUPPORTED_BY" as const,
      meaning: "이 Evidence는 공변량 계산의 입력 provenance입니다.",
    })),
    ...input.forecast.evidenceIds.map((id) => ({
      from: input.forecast.distributionId,
      to: id,
      relation: "SUPPORTED_BY" as const,
      meaning: "이 Evidence는 예측분포 입력 provenance입니다.",
    })),
    ...input.dealRisks.flatMap((assessment) =>
      assessment.evidenceIds.map((id) => ({
        from: `RISK-${assessment.dealId}-${input.forecast.distributionId}`,
        to: id,
        relation: "SUPPORTED_BY" as const,
        meaning: "이 Evidence는 거래 위험 계산의 입력 provenance입니다.",
      })),
    ),
  ];
  return { eventId: input.event.eventId, nodes, edges };
}
