import type {
  AgentRun,
  ContextualDealRiskAssessment,
  DealReassessment,
  DomainEvent,
  ForecastDistribution,
  HistoricalAnalog,
  NoveltyAssessment,
  TradeGraphDataMode,
} from "@/lib/tradegraph/types";

/**
 * 유사사건이 실제로 한 일을 문장으로 만든다.
 *
 * 유사사건은 예측 **분포에 기여하지 않는다** — ensembleForecast 에서 analog
 * 성분의 가중치는 0이다. 쓰이는 곳은 두 군데뿐이다: 예측구간을 넓히는 것과
 * 보류 여부를 정하는 것. 화면에서 이 구분이 흐려지면 사용자는 "과거에 이랬으니
 * 이번에도 이렇게 된다"로 읽는다.
 */
export function intervalEffectOf(
  forecast: Pick<ForecastDistribution, "intervalExpansionFactor" | "status">,
  novelty: Pick<NoveltyAssessment, "status">,
): DealReassessment["intervalEffect"] {
  const factor = Number.isFinite(forecast.intervalExpansionFactor)
    ? forecast.intervalExpansionFactor
    : 1;
  const widenedPct = Number(((factor - 1) * 100).toFixed(1));
  const abstained =
    forecast.status === "abstained" ||
    novelty.status === "novel" ||
    novelty.status === "out_of_ontology";

  if (abstained) {
    return {
      widenedPct,
      abstained: true,
      note:
        "유사한 과거사건이 충분하지 않아 판단을 보류했습니다. 이 사례들은 예측 분포를 " +
        "만들지 않으며, 여기서는 보류 판정의 근거로만 쓰였습니다.",
    };
  }
  return {
    widenedPct,
    abstained: false,
    note:
      `유사사건은 예측 분포를 만들지 않았습니다. 예측구간을 ${widenedPct}% 넓히고 ` +
      "보류 여부를 정하는 데만 쓰였습니다.",
  };
}

/**
 * 재평가 id 는 저장·SSE·스냅샷 trigger 세 군데에서 쓰인다. 손으로 세 번 만들면
 * 한 곳만 바뀌어도 조용히 어긋나고, 어긋난 것을 잡아낼 테스트가 없다.
 */
export function reassessmentIdOf(dealId: string, distributionId: string): string {
  return `RA-${dealId}-${distributionId}`;
}

export interface BuildReassessmentInput {
  event: Pick<
    DomainEvent,
    | "eventId"
    | "eventType"
    | "title"
    | "sourceIds"
    | "releasedAt"
    | "facts"
    | "interpretations"
    | "evidenceIds"
    | "confidence"
    | "reviewStatus"
  >;
  analogs: HistoricalAnalog[];
  novelty: NoveltyAssessment;
  forecast: Pick<
    ForecastDistribution,
    | "distributionId"
    | "asOf"
    | "status"
    | "confidence"
    | "disagreementScore"
    | "intervalExpansionFactor"
    | "evidenceIds"
  >;
  provider: string;
  isMock: boolean;
  leakageCheck: { passed: boolean; violations: string[] };
  assessment: ContextualDealRiskAssessment;
  contextRunId: string;
  run: AgentRun | null;
  ruleScore: DealReassessment["ruleScore"];
  dataMode: TradeGraphDataMode;
  triggeredAt: string;
}

/**
 * 재평가 1회의 정본 레코드를 조립한다. 순수 함수다 — 저장도, 조회도 하지 않는다.
 *
 * id 를 dealId + distributionId 로 만드는 것이 멱등성의 전부다. distributionId 가
 * 결정적 해시(FCD-{sha256(frameId+weights+status+abstainReasons)})라, 같은 상황이
 * 다시 오면 같은 id 가 나와 저장 계층이 걸러낸다.
 */
export function buildReassessment(input: BuildReassessmentInput): DealReassessment {
  const proposal = input.run?.proposals.find(
    (item) => item.validationStatus === "valid",
  ) ?? input.run?.proposals[0] ?? null;

  // 저장하는 analog 과 evidenceIds 가 같은 목록에서 나와야 한다. 잘라내기 전
  // 목록으로 근거를 모으면 레코드에 없는 사례의 근거를 인용하게 된다.
  const analogs = input.analogs.slice(0, 5);

  return {
    reassessmentId: reassessmentIdOf(input.assessment.dealId, input.forecast.distributionId),
    dealId: input.assessment.dealId,
    eventId: input.event.eventId,
    contextRunId: input.contextRunId,
    forecastDistributionId: input.forecast.distributionId,
    triggeredAt: input.triggeredAt,

    event: {
      eventId: input.event.eventId,
      eventType: input.event.eventType,
      title: input.event.title,
      publisher: input.event.sourceIds.join(", "),
      releasedAt: input.event.releasedAt,
      facts: structuredClone(input.event.facts),
      interpretations: structuredClone(input.event.interpretations),
      evidenceIds: [...input.event.evidenceIds],
      confidence: input.event.confidence,
      reviewStatus: input.event.reviewStatus,
    },

    analogs: structuredClone(analogs),
    novelty: structuredClone(input.novelty),
    intervalEffect: intervalEffectOf(input.forecast, input.novelty),

    assessment: structuredClone(input.assessment),
    forecastSummary: {
      distributionId: input.forecast.distributionId,
      asOf: input.forecast.asOf,
      status: input.forecast.status,
      confidence: input.forecast.confidence,
      provider: input.provider,
      isMock: input.isMock,
      disagreementScore: input.forecast.disagreementScore,
    },

    harness: input.run
      ? {
          runId: input.run.runId,
          artifactId: input.run.artifactId,
          startedAt: input.run.startedAt,
          completedAt: input.run.completedAt,
          status: input.run.status,
          abstainReason: input.run.abstainReason,
          stages: structuredClone(input.run.stages),
          ontology: {
            status: input.run.mapping.status,
            concept:
              input.run.mapping.status === "schema_extension_proposed"
                ? input.run.mapping.proposal.concept
                : null,
          },
          validationChecks: proposal?.validationChecks ?? null,
          approvalStatus: proposal?.approvalStatus ?? null,
          riskLevel: proposal?.riskLevel ?? null,
          leakageCheck: input.leakageCheck,
        }
      : null,

    ruleScore: { ...input.ruleScore },

    evidenceIds: [
      ...new Set([
        ...input.event.evidenceIds,
        ...input.forecast.evidenceIds,
        ...input.assessment.evidenceIds,
        ...analogs.flatMap((analog) => analog.evidenceIds),
      ]),
    ],
    dataMode: input.dataMode,
  };
}
