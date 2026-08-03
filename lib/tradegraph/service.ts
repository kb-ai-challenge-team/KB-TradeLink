import { createHash } from "node:crypto";

import { recomputeDeal } from "@/lib/deal/recompute";
import { getDeal, listDeals } from "@/lib/deal/repository";
import { runAgentHarness } from "@/lib/tradegraph/agent-harness";
import {
  assessNovelty,
  findHistoricalAnalogs,
  findPartialAnalogsForCandidate,
} from "@/lib/tradegraph/analog";
import { tradeGraphDataMode } from "@/lib/tradegraph/config";
import {
  createDemoArtifact,
  isDemoScenario,
} from "@/lib/tradegraph/demo-fixtures";
import { assessDealRisk, dealInputFromTwin } from "@/lib/tradegraph/deal-risk";
import { buildEvidencePath } from "@/lib/tradegraph/evidence-path";
import { calculateHistoricalOutcomes } from "@/lib/tradegraph/event-study";
import {
  buildBaselineForecast,
  ensembleForecast,
  requestConditionalForecast,
} from "@/lib/tradegraph/forecast";
import { businessDatesForFrame, compileCovariateFrame } from "@/lib/tradegraph/kg2ts";
import { env } from "@/lib/env";
import { alignToDates, loadMarketSeries } from "@/lib/sources/market-series";
import { tradeGraphEventBus } from "@/lib/tradegraph/event-bus";
import { buildReassessment, reassessmentIdOf } from "@/lib/tradegraph/reassessment";
import {
  getDomainEvent,
  graphState,
  saveDealContext,
  saveDealReassessment,
  saveEvidence,
  saveForecast,
  saveSignal,
} from "@/lib/tradegraph/repository";
import {
  dealRiskSignal,
  eventSignal,
  ontologyAbstentionSignal,
} from "@/lib/tradegraph/signals";
import type {
  AgentRun,
  ContextualDealInput,
  DealReassessment,
  DemoIngestResult,
  DemoScenarioSummary,
  DomainEvent,
  EventAnalysis,
  ForecastDistribution,
  SourceArtifact,
  TradeGraphSignal,
  GraphEvidence,
} from "@/lib/tradegraph/types";

export const demoDealInputs: ContextualDealInput[] = [
  {
    dealId: "DEMO-EXPORT-USDKRW",
    direction: "export",
    currency: "USD",
    dueDate: "2026-10-28",
    netAmount: 170_000,
    exposureDirection: "receivable",
    dueDateKnownAt: "2026-07-30T00:00:00Z",
    dueDateEvidenceIds: ["EVD-DEMO-DEAL-EXPORT-SCHEDULE"],
    budgetRate: 1_320,
    targetKrwReceipt: 224_400_000,
  },
  {
    dealId: "DEMO-IMPORT-USDKRW",
    direction: "import",
    currency: "USD",
    dueDate: "2026-10-28",
    netAmount: 170_000,
    exposureDirection: "payable",
    dueDateKnownAt: "2026-07-30T00:00:00Z",
    dueDateEvidenceIds: ["EVD-DEMO-DEAL-IMPORT-SCHEDULE"],
    budgetRate: 1_450,
    maximumKrwPayment: 246_500_000,
  },
];

async function registerDemoDealScheduleEvidence(): Promise<void> {
  for (const deal of demoDealInputs) {
    const evidenceId = deal.dueDateEvidenceIds?.[0];
    if (!evidenceId) continue;
    const evidence: GraphEvidence = {
      evidenceId,
      sourceId: "SRC-DEMO-FIXTURE",
      title: `${deal.dealId} 결제일 fixture`,
      publisher: "TradeGraph Demo",
      publishedAt: deal.dueDateKnownAt ?? "2026-07-30T00:00:00Z",
      accessedAt: deal.dueDateKnownAt ?? "2026-07-30T00:00:00Z",
      sourceType: "internal_demo",
      authorityTier: 0,
      locator: `fixture://tradegraph/deals/${deal.dealId}`,
      summary: "DealTwin 결제 예정일 공변량을 검증하기 위한 명시적 fixture입니다.",
      supports: [deal.dealId],
      contentHash: createHash("sha256")
        .update(`${deal.dealId}:${deal.dueDate}`)
        .digest("hex"),
    };
    await saveEvidence(evidence);
  }
}

function providerLabel(forecast: EventAnalysis["conditionalForecast"]): string {
  return forecast.diagnostics.isMock
    ? "명시적 Mock(FIXTURE, Chronos-2 아님)"
    : `${forecast.modelName} ${forecast.modelVersion}`;
}

async function computeEventAnalysis(
  eventId: string,
  deals: ContextualDealInput[] = [],
  options: { persist?: boolean } = {},
): Promise<EventAnalysis> {
  const persist = options.persist ?? true;
  const event = await getDomainEvent(eventId);
  if (!event) throw new Error(`Domain event를 찾을 수 없습니다: ${eventId}`);
  if (event.graphLayer !== "historical_domain") {
    throw new Error("System provenance event는 분석 입력으로 사용할 수 없습니다.");
  }

  const searchStarted = Date.now();
  const analogs = await findHistoricalAnalogs(event);
  const analogLatency = Date.now() - searchStarted;
  const state = await graphState();
  const analysisAsOf =
    event.eventId.startsWith("EVT-LIVE-") &&
    Number.isFinite(Date.parse(event.recordedAt)) &&
    Date.parse(event.recordedAt) >= Date.parse(event.releasedAt)
      ? event.recordedAt
      : event.releasedAt;
  const outcomes = calculateHistoricalOutcomes(analogs, state.events, {
    dataMode: tradeGraphDataMode(),
    knowledgeCutoff: analysisAsOf,
  });
  const novelty = assessNovelty(event, analogs, {
    unseenEntities: event.participants.filter(
      (id) => !state.base.entities.some((entity) => entity.entityId === id),
    ),
  });
  if (persist) {
    tradeGraphEventBus.publish("historical_analogs_ready", {
      eventId,
      count: analogs.length,
      latencyMs: analogLatency,
      noveltyStatus: novelty.status,
      evidenceIds: analogs.flatMap((analog) => analog.evidenceIds),
      confidence: analogs[0]?.totalSimilarity ?? 0,
    });
  }

  // 관련 시장 시계열(UST2Y·VIX). **기본값 OFF 다.**
  //
  // 수준변수(금리·지수)를 그대로 넣으면 비정상성 잡음이 들어가고, 예측구간이
  // 좁아지면 **꼬리위험을 과소평가**한다 — 위험 서비스에서 이 방향의 오류가
  // 가장 위험하다. 변화율·표준화 서프라이즈로 바꿔 개선을 입증하기 전까지는
  // 켜지 않는다. 배선은 남겨둔다 — 껐다 켜며 비교할 수 있어야 한다.
  const marketSeries: Record<string, number[]> = {};
  try {
    if (!env.tradeGraph.marketCovariates) throw new Error("disabled_by_default");
    const loaded = await loadMarketSeries();
    const frameDates = businessDatesForFrame(analysisAsOf ?? event.releasedAt);
    for (const [seriesId, points] of loaded) {
      const aligned = alignToDates(points, frameDates, analysisAsOf ?? event.releasedAt);
      if (aligned) marketSeries[seriesId] = aligned;
    }
  } catch {
    // 시장 시계열을 못 읽어도 예측은 진행한다. 공변량은 보조지 필수가 아니다.
  }

  const frame = compileCovariateFrame({
    event,
    analogs,
    outcomes,
    novelty,
    analysisAsOf,
    marketSeries,
    // 여러 거래의 서로 다른 결제일을 한 시장예측에 임의로 대표시키지 않는다.
    // 단일 거래 조회에서만 그 거래의 확정 일정을 known-future marker로 사용한다.
    dueDate: deals.length === 1 ? deals[0]?.dueDate : undefined,
    dueDateKnownAt: deals.length === 1 ? deals[0]?.dueDateKnownAt : undefined,
    dueDateEvidenceIds: deals.length === 1 ? deals[0]?.dueDateEvidenceIds : undefined,
  });
  if (!frame.leakageCheck.passed) {
    throw new Error(`Covariate leakage: ${frame.leakageCheck.violations.join("; ")}`);
  }
  const conditionalForecast = await requestConditionalForecast(frame);
  const baselineForecast = await buildBaselineForecast(frame);
  const forecast = await ensembleForecast({
    frame,
    conditional: conditionalForecast,
    outcomes,
    analogs,
    novelty,
  });
  if (persist) {
    await saveForecast(eventId, forecast);
    tradeGraphEventBus.publish("forecast_updated", {
      eventId,
      distributionId: forecast.distributionId,
      status: forecast.status,
      confidence: forecast.confidence,
      provider: conditionalForecast.diagnostics.provider,
      isMock: conditionalForecast.diagnostics.isMock,
      evidenceIds: forecast.evidenceIds,
    });
  }

  const dealRisks = deals.map((deal) => assessDealRisk({ deal, forecast, analogs, novelty }));
  // deal_risk_updated 는 여기서 publish 하지 않는다. reassessmentId 가 가리키는
  // 레코드는 recordReassessments 가 저장한 뒤에야 존재한다 — publish 를
  // 저장보다 먼저 하면 클라이언트가 아직 없는 레코드를 읽으러 온다.
  const signals: TradeGraphSignal[] = [
    eventSignal(event, forecast, providerLabel(conditionalForecast)),
    ...dealRisks.map((assessment) =>
      dealRiskSignal(event, forecast, assessment, providerLabel(conditionalForecast)),
    ),
  ].filter((signal) => signal.evidenceIds.length > 0);
  for (const signal of persist ? signals : []) {
    await saveSignal(signal);
    tradeGraphEventBus.publish("risk_signal_created", {
      eventId,
      signalId: signal.signalId,
      dealId: signal.dealId,
      status: signal.status,
      severity: signal.severity,
      evidenceIds: signal.evidenceIds,
      confidence: signal.confidence,
    });
  }
  for (const assessment of persist ? dealRisks : []) {
    await saveDealContext({
      contextRunId: `CTX-RUN-${forecast.distributionId}-${assessment.dealId}`,
      eventId,
      forecastDistributionId: forecast.distributionId,
      assessment,
      activeSignalIds: signals
        .filter((signal) => signal.dealId === assessment.dealId || signal.dealId === null)
        .map((signal) => signal.signalId),
      dataMode: tradeGraphDataMode(),
      updatedAt: new Date().toISOString(),
    });
  }
  const evidencePath = buildEvidencePath({
    event,
    analogs,
    frame,
    forecast,
    dealRisks,
    evidenceById: state.evidence,
  });
  return {
    event,
    analogs,
    outcomes,
    novelty,
    covariateFrame: frame,
    baselineForecast,
    conditionalForecast,
    forecast,
    dealRisks,
    signals,
    evidencePath,
    metrics: {
      analogSearchLatencyMs: analogLatency,
      analogCount: analogs.length,
      noAnalog: analogs.length === 0,
      abstained:
        forecast.status !== "calibrated" ||
        dealRisks.some((assessment) => assessment.status === "abstained"),
      evidenceMissingRate:
        signals.length === 0
          ? 1
          : signals.filter((signal) => signal.evidenceIds.length === 0).length / signals.length,
    },
  };
}

/**
 * 재평가 레코드를 거래별로 남긴다.
 *
 * 기준은 하나다: **이 거래에 대해 판단을 시도했으면 쓴다. 보류했어도 쓴다.**
 * analysis 가 null 인 경우(온톨로지 밖이라 커밋 자체가 안 된 사건)는 호출되지
 * 않는다 — 어느 거래에 걸리는지 판정을 못 했는데 거래별 행을 만들면
 * "이 거래와 관련 있다"는 주장이 된다.
 */
async function recordReassessments(input: {
  analysis: EventAnalysis;
  run: AgentRun | null;
  ruleScoreOf: (dealId: string) => DealReassessment["ruleScore"];
}): Promise<{ failedDealIds: string[]; reason: string | null }> {
  const triggeredAt = new Date().toISOString();
  const eventId = input.analysis.event.eventId;
  const failedDealIds: string[] = [];
  for (const assessment of input.analysis.dealRisks) {
    const record = buildReassessment({
      event: input.analysis.event,
      analogs: input.analysis.analogs,
      novelty: input.analysis.novelty,
      forecast: input.analysis.forecast,
      provider: providerLabel(input.analysis.conditionalForecast),
      // diagnostics.isMock 은 optional 이다. 알 수 없을 때 false 로 두면 화면이
      // "실제 예측 모델"이라고 주장하게 된다 — 모르는 것을 안다고 말하는 쪽이
      // 위험 서비스에서 더 나쁜 오류라, 출처 미상은 mock 쪽으로 넘긴다.
      isMock: input.analysis.conditionalForecast.diagnostics.isMock ?? true,
      leakageCheck: input.analysis.covariateFrame.leakageCheck,
      assessment,
      contextRunId: `CTX-RUN-${input.analysis.forecast.distributionId}-${assessment.dealId}`,
      run: input.run,
      ruleScore: input.ruleScoreOf(assessment.dealId),
      dataMode: tradeGraphDataMode(),
      triggeredAt,
    });
    try {
      await saveDealReassessment(record);
    } catch {
      // 감사 레코드 하나를 못 쓴다고 나머지 거래까지 통째로 실패시키지 않는다
      // (recomputeDeal 배치가 Promise.allSettled 로 지키는 것과 같은 이유).
      // 대신 조용히 삼키면 "재평가가 일어났는데 흔적이 없다"는 위험 상품에서
      // 가장 나쁜 상태가 되므로, 실패는 호출자에게 반드시 알린다.
      failedDealIds.push(assessment.dealId);
      continue;
    }
    // 저장이 끝난 뒤에 알린다. 먼저 알리면 클라이언트가 아직 없는 레코드를
    // 읽으러 온다 — 특히 영속 거래 경로는 publish 와 저장 사이에 재계산 배치가
    // 통째로 들어간다.
    tradeGraphEventBus.publish("deal_risk_updated", {
      eventId,
      dealId: assessment.dealId,
      reassessmentId: record.reassessmentId,
      direction: assessment.exposure.direction,
      tail: assessment.risk.tail,
      status: assessment.status,
      evidenceIds: assessment.evidenceIds,
      confidence: input.analysis.forecast.confidence,
    });
  }
  return {
    failedDealIds,
    reason: failedDealIds.length
      ? `재평가 감사 레코드 ${failedDealIds.length}건을 저장하지 못했습니다.`
      : null,
  };
}

const analysisCacheKey = Symbol.for("kb-tradelink.tradegraph.analysis-cache");
type AnalysisCache = Map<
  string,
  { expiresAt: number; value: Promise<EventAnalysis> }
>;
const globalWithAnalysisCache = globalThis as typeof globalThis & {
  [analysisCacheKey]?: AnalysisCache;
};
const readAnalysisCache =
  globalWithAnalysisCache[analysisCacheKey] ??
  (globalWithAnalysisCache[analysisCacheKey] = new Map());

/**
 * 조회 API는 같은 event/deal 조합의 Chronos 호출을 짧게 공유한다.
 * 수집 pipeline(persist=true)은 항상 새 run을 만들고 이 cache를 사용하지 않는다.
 */
export async function analyzeEvent(
  eventId: string,
  deals: ContextualDealInput[] = [],
  options: { persist?: boolean } = {},
): Promise<EventAnalysis> {
  if (options.persist ?? true) {
    readAnalysisCache.clear();
    return computeEventAnalysis(eventId, deals, options);
  }
  const fingerprint = createHash("sha256")
    .update(JSON.stringify({ eventId, deals }))
    .digest("hex");
  const cached = readAnalysisCache.get(fingerprint);
  if (cached && cached.expiresAt > Date.now()) return cached.value;

  const value = computeEventAnalysis(eventId, deals, { persist: false });
  readAnalysisCache.set(fingerprint, {
    expiresAt: Date.now() + 30_000,
    value,
  });
  value.catch(() => readAnalysisCache.delete(fingerprint));
  if (readAnalysisCache.size > 100) {
    for (const [key, item] of readAnalysisCache) {
      if (item.expiresAt <= Date.now()) readAnalysisCache.delete(key);
    }
  }
  return value;
}

function mappedEventId(run: DemoIngestResult["run"]): string | null {
  if (run.eventId) return run.eventId;
  if (run.mapping.status !== "mapped") return null;
  const event = run.mapping.mutations
    .map((mutation) => mutation.payload.event as DomainEvent | undefined)
    .find(Boolean);
  return event?.eventId ?? null;
}

export async function ingestDemoScenario(
  scenario: DemoScenarioSummary["id"],
): Promise<DemoIngestResult> {
  const artifact = createDemoArtifact(scenario);
  const run = await runAgentHarness(artifact);
  const candidateId = mappedEventId(run);
  const committedEvent = candidateId ? await getDomainEvent(candidateId) : null;
  const reusedCommittedEvent = Boolean(committedEvent && !run.eventId);

  if (!committedEvent) {
    const unseenEntities = run.resolutions
      .filter((resolution) => resolution.decision === "DISTINCT")
      .map((resolution) => resolution.mention);
    const partialAnalogSearch =
      run.mapping.status === "schema_extension_proposed"
        ? await findPartialAnalogsForCandidate(run.candidate)
        : null;
    const novelty = partialAnalogSearch
      ? {
          ...partialAnalogSearch.novelty,
          unseenEntities: [
            ...new Set([...partialAnalogSearch.novelty.unseenEntities, ...unseenEntities]),
          ],
          unseenRelations: [
            ...new Set([
              ...partialAnalogSearch.novelty.unseenRelations,
              `requires_schema:${run.mapping.status === "schema_extension_proposed" ? run.mapping.proposal.concept : run.candidate.eventType}`,
            ]),
          ],
        }
      : assessNovelty(null, [], {
          unseenEntities,
        });
    const signal = ontologyAbstentionSignal({
      title: run.candidate.title,
      asOf: run.candidate.releasedAt,
      artifactId: artifact.artifactId,
      evidenceIds: run.candidate.evidenceIds,
      reason: run.abstainReason ?? "ontology_mapping_abstained",
    });
    await saveSignal(signal);
    tradeGraphEventBus.publish("risk_signal_created", {
      signalId: signal.signalId,
      status: signal.status,
      noveltyStatus: novelty.status,
      evidenceIds: signal.evidenceIds,
      confidence: signal.confidence,
    });
    return {
      scenario,
      run,
      analysis: null,
      novelty,
      partialAnalogSearch,
      signals: [signal],
      reusedCommittedEvent,
    };
  }

  await registerDemoDealScheduleEvidence();
  const analysis = await analyzeEvent(committedEvent.eventId, demoDealInputs);
  // demo 경로의 반환 타입에는 감사 쓰기 실패를 담을 자리가 없다. 여기서는
  // recordReassessments 내부의 건별 격리가 실패를 삼켜 ingest 를 막지 않게
  // 하는 것으로 충분하다 — 별도로 로그를 남기거나 새 필드를 만들지 않는다.
  await recordReassessments({
    analysis,
    run,
    // demo 입력은 영속 DealTwin 이 아니라 recomputeDeal 을 부를 대상이 없다.
    // 숫자를 지어내지 않고 그 사실을 그대로 남긴다.
    ruleScoreOf: () => ({
      before: null,
      after: null,
      recomputed: false,
      reason: "demo 거래는 영속 DealTwin 이 없어 규칙 7축 점수를 재계산하지 않았습니다.",
    }),
  });
  return {
    scenario,
    run,
    analysis,
    novelty: analysis.novelty,
    partialAnalogSearch: null,
    signals: analysis.signals,
    reusedCommittedEvent,
  };
}

export interface DealRefreshSummary {
  eligibleDeals: number;
  recomputedDeals: number;
  failedDealIds: string[];
  status: "completed" | "partial" | "abstained";
  reason: string | null;
}

export async function analyzeCommittedEventForPersistedDeals(
  eventId: string,
  run: AgentRun | null = null,
): Promise<{ analysis: EventAnalysis; dealRefresh: DealRefreshSummary }> {
  const event = await getDomainEvent(eventId);
  if (!event) throw new Error(`Domain event를 찾을 수 없습니다: ${eventId}`);

  let deals: ContextualDealInput[] = [];
  let loadReason: string | null = null;
  // 재계산 **전** 규칙 점수. 나중에 다시 읽으면 이미 덮어써진 값이라 늦다.
  const ruleScoreBefore = new Map<string, number | null>();
  try {
    const summaries = await listDeals(50);
    const records = await Promise.all(summaries.map((summary) => getDeal(summary.dealId)));
    for (const record of records) {
      if (record) {
        ruleScoreBefore.set(record.twin.identity.dealId, record.twin.risk?.overallScore ?? null);
      }
    }
    deals = records
      .map((record) => (record ? dealInputFromTwin(record.twin) : null))
      .filter((deal): deal is ContextualDealInput => deal !== null);
  } catch (error) {
    loadReason =
      `DealTwin 목록을 읽지 못해 사건·시장 분석만 완료했습니다: ` +
      `${error instanceof Error ? error.message : String(error)}`;
  }

  const analysis = await analyzeEvent(event.eventId, deals);
  const failedDealIds: string[] = [];
  const ruleScoreAfter = new Map<string, number | null>();
  const failureReason = new Map<string, string>();
  let recomputedDeals = 0;
  // DB·환율 공급사에 순간 부하를 주지 않도록 최대 4건씩 재계산한다.
  for (let start = 0; start < deals.length; start += 4) {
    const batch = deals.slice(start, start + 4);
    const outcomes = await Promise.allSettled(
      batch.map((deal) =>
        recomputeDeal(deal.dealId, {
          snapshotTrigger: `reassess:${reassessmentIdOf(deal.dealId, analysis.forecast.distributionId)}`,
        }),
      ),
    );
    outcomes.forEach((outcome, index) => {
      const dealId = batch[index].dealId;
      if (outcome.status === "fulfilled" && outcome.value) {
        recomputedDeals += 1;
        ruleScoreAfter.set(dealId, outcome.value.record.twin.risk?.overallScore ?? null);
      } else {
        failedDealIds.push(dealId);
        failureReason.set(
          dealId,
          outcome.status === "rejected"
            ? `재계산에 실패했습니다: ${
                outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason)
              }`
            : "거래를 찾지 못해 재계산하지 않았습니다.",
        );
      }
    });
  }

  const auditWrite = await recordReassessments({
    analysis,
    run,
    ruleScoreOf: (dealId) => {
      const recomputed = ruleScoreAfter.has(dealId);
      return {
        before: ruleScoreBefore.get(dealId) ?? null,
        // 실패했으면 after 에 before 를 복사하지 않는다. 복사하면 화면에서
        // "변화 없음"으로 읽히는데 사실은 "갱신하지 못했다"이다.
        after: recomputed ? ruleScoreAfter.get(dealId) ?? null : null,
        recomputed,
        // deal 을 못 읽었으면 deals 가 비어 dealRisks 도 비므로 이 클로저는
        // 아예 호출되지 않는다 — loadReason 을 여기서 다시 참조할 이유가 없다.
        reason: recomputed ? null : failureReason.get(dealId) ?? null,
      };
    },
  });

  const status =
    loadReason || failedDealIds.length > 0
      ? recomputedDeals > 0
        ? ("partial" as const)
        : ("abstained" as const)
      : ("completed" as const);
  return {
    analysis,
    dealRefresh: {
      eligibleDeals: deals.length,
      recomputedDeals,
      failedDealIds,
      status,
      reason:
        [
          loadReason,
          failedDealIds.length
            ? `${failedDealIds.length}건은 재계산에 실패해 기존 DealTwin snapshot을 유지했습니다.`
            : null,
          auditWrite.reason,
        ]
          .filter((part): part is string => Boolean(part))
          .join(" ") || null,
    },
  };
}

export async function ingestArtifact(artifact: SourceArtifact): Promise<{
  run: Awaited<ReturnType<typeof runAgentHarness>>;
  analysis: EventAnalysis | null;
  dealRefresh: DealRefreshSummary;
}> {
  const run = await runAgentHarness(artifact);
  const eventId = mappedEventId(run);
  const event = eventId ? await getDomainEvent(eventId) : null;
  if (!event) {
    return {
      run,
      analysis: null,
      dealRefresh: {
        eligibleDeals: 0,
        recomputedDeals: 0,
        failedDealIds: [],
        status: "abstained",
        reason: run.abstainReason ?? "committed domain event가 없어 거래 재평가를 실행하지 않았습니다.",
      },
    };
  }
  const refreshed = await analyzeCommittedEventForPersistedDeals(event.eventId, run);
  return {
    run,
    ...refreshed,
  };
}

export async function scenarioForecasts(input: {
  eventId: string;
  scenarios: Array<{ scenarioId: string; intervalScale?: number; medianShiftPct?: number }>;
}): Promise<Array<{ scenarioId: string; forecast: ForecastDistribution }>> {
  const analysis = await analyzeEvent(input.eventId, [], { persist: false });
  return input.scenarios.map((scenario) => {
    const intervalScale = Math.max(0.5, Math.min(2.5, scenario.intervalScale ?? 1));
    const medianShift = Math.max(-0.15, Math.min(0.15, (scenario.medianShiftPct ?? 0) / 100));
    const quantiles = analysis.forecast.quantiles.map((point) => {
      const p50 = point.p50 * (1 + medianShift);
      return {
        timestamp: point.timestamp,
        p10: p50 - (point.p50 - point.p10) * intervalScale,
        p50,
        p90: p50 + (point.p90 - point.p50) * intervalScale,
      };
    });
    const digest = createHash("sha256")
      .update(`${analysis.forecast.distributionId}:${scenario.scenarioId}:${intervalScale}:${medianShift}`)
      .digest("hex")
      .slice(0, 12);
    return {
      scenarioId: scenario.scenarioId,
      forecast: {
        ...analysis.forecast,
        distributionId: `FCD-SCENARIO-${digest}`,
        quantiles,
        // 사용자가 지정한 가정은 기존 모델의 보류 결정을 해제할 수 없다.
        status: analysis.forecast.status,
        abstainReason: analysis.forecast.abstainReason,
        confidence: Math.min(analysis.forecast.confidence, 0.55),
        calibration: {
          ...analysis.forecast.calibration,
          method: "explicit_user_scenario_not_observed_future",
        },
      },
    };
  });
}

export function assertDemoScenario(value: string): DemoScenarioSummary["id"] {
  if (!isDemoScenario(value)) {
    throw new Error(`지원하지 않는 demo scenario: ${value}`);
  }
  return value;
}
