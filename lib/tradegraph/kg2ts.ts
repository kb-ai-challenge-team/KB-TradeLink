import { createHash } from "node:crypto";

import type {
  CompileCovariateFrameInput,
  CovariateFrame,
  DomainEvent,
  HistoricalAnalog,
  HistoricalOutcomeDistribution,
  NoveltyAssessment,
  TimeSeriesColumn,
} from "@/lib/tradegraph/types";
import { tradeGraphConfig } from "@/lib/tradegraph/config";

const FORBIDDEN_FUTURE_PATTERNS = [
  /actual/i,
  /realized/i,
  /surprise/i,
  /future_(rate|level|value)/i,
  /forecast_actual/i,
];
const KNOWN_FUTURE_ALLOWLIST = new Set([
  "employment_surprise_z",
  "wage_surprise_z",
  "inflation_surprise_z",
  "growth_surprise_z",
  "revision_effect_z",
  "hawkish_pressure_score",
  "dovish_pressure_score",
  "policy_uncertainty_score",
  "market_confirmation_score",
  "risk_off_score",
  "carry_unwind_score",
  "liquidity_stress_score",
  "analog_volatility_score",
  "analog_tail_risk_score",
  "novelty_score",
  "event_conflict_score",
  "event_recency_score",
  "source_reliability_score",
  "analog_coverage_score",
  "regulation_activation",
  "deal_payment_date",
  "month_end",
  "quarter_end",
]);

/**
 * 프레임의 과거 구간 날짜. 호출자가 시장 시계열을 **같은 grid 로** 정렬해
 * 넣어야 하므로 밖으로 연다 — 길이가 어긋나면 열이 조용히 버려진다.
 */
export /** 프레임 과거 구간(영업일). 공변량 정렬 grid 와 반드시 같아야 한다. */
const FRAME_HISTORY_DAYS = 90;

export function businessDatesForFrame(asOf: string): string[] {
  return businessDates(asOf, FRAME_HISTORY_DAYS);
}

function businessDates(endIso: string, count: number): string[] {
  const output: string[] = [];
  const cursor = new Date(`${endIso.slice(0, 10)}T00:00:00Z`);
  while (output.length < count) {
    const day = cursor.getUTCDay();
    if (day !== 0 && day !== 6) output.unshift(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() - 1);
  }
  return output;
}

function futureBusinessDates(asOf: string, count: number): string[] {
  const output: string[] = [];
  const cursor = new Date(`${asOf.slice(0, 10)}T00:00:00Z`);
  while (output.length < count) {
    cursor.setUTCDate(cursor.getUTCDate() + 1);
    const day = cursor.getUTCDay();
    if (day !== 0 && day !== 6) output.push(cursor.toISOString().slice(0, 10));
  }
  return output;
}

function historicalColumn(
  name: string,
  dates: string[],
  terminalValue: number,
  metadata: Record<string, unknown> = {},
): TimeSeriesColumn {
  const knownAt = String(metadata.knownAt ?? "");
  const observedAt = String(metadata.observedAt ?? "");
  const availabilityAt = Math.max(Date.parse(knownAt), Date.parse(observedAt));
  const releaseDate = Number.isFinite(availabilityAt)
    ? new Date(availabilityAt).toISOString().slice(0, 10)
    : "";
  // 현재 사건에서 추출한 값을 발표 전 날짜에 역채움하지 않는다.
  const values = dates.map((date) => (date === releaseDate ? terminalValue : 0));
  return {
    name,
    timestamps: dates,
    values,
    availability: "historical",
    metadata: {
      ...metadata,
      currentValue: terminalValue,
      materialization: "release_time_impulse_no_backfill",
    },
  };
}

function numericProperty(event: DomainEvent, name: string): number {
  const value = event.properties[name];
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function text(event: DomainEvent): string {
  return [
    event.title,
    event.description,
    ...event.interpretations.map((item) => (typeof item === "string" ? item : item.statement)),
  ]
    .join(" ")
    .toLowerCase();
}

function historicalFeatures(
  event: DomainEvent,
  analogs: HistoricalAnalog[],
  outcomes: HistoricalOutcomeDistribution[],
  novelty: NoveltyAssessment,
  dates: string[],
  analysisAsOf: string,
): TimeSeriesColumn[] {
  const sourceText = text(event);
  const outcome20 = outcomes.find((item) => item.horizonBusinessDays === 20) ?? outcomes.at(-1);
  const eventProvenance = {
    knownAt: event.releasedAt,
    observedAt: event.releasedAt,
    sourceEvidenceIds: event.evidenceIds,
  };
  const analogEvidenceIds = [
    ...new Set(analogs.flatMap((analog) => analog.evidenceIds)),
  ];
  const features: Array<[string, number, Record<string, unknown>?]> = [
    ["employment_surprise_z", numericProperty(event, "employmentSurpriseZ")],
    ["wage_surprise_z", numericProperty(event, "wageSurpriseZ")],
    ["inflation_surprise_z", numericProperty(event, "inflationSurpriseZ")],
    ["growth_surprise_z", numericProperty(event, "growthSurpriseZ")],
    ["revision_effect_z", numericProperty(event, "revisionEffectZ")],
    ["hawkish_pressure_score", /hawk|hike|임금|고용|매파|긴축/.test(sourceText) ? 0.7 : 0],
    ["dovish_pressure_score", /dove|cut|비둘기|인하|완화/.test(sourceText) ? 0.7 : 0],
    [
      "policy_uncertainty_score",
      /tariff|sanction|관세|제재|예고|consultation/.test(sourceText) ? 0.8 : 0.15,
    ],
    ["risk_off_score", /risk.?off|stress|차질|분쟁|disruption/.test(sourceText) ? 0.75 : 0],
    ["carry_unwind_score", /carry|unwind|엔화/.test(sourceText) ? 0.6 : 0],
    ["liquidity_stress_score", /liquidity|funding|유동성/.test(sourceText) ? 0.6 : 0],
    [
      "analog_volatility_score",
      outcome20 ? Math.min(1, Math.abs(outcome20.realizedVolatility.deltaMedian) * 10) : 0,
      {
        semantics: "유사사건 집합의 fixture/관측 분포 요약이며 확정 효과가 아닙니다.",
        sourceEvidenceIds: analogEvidenceIds.length ? analogEvidenceIds : event.evidenceIds,
      },
    ],
    [
      "analog_tail_risk_score",
      outcome20 ? Math.min(1, outcome20.maxAdverseExcursion.p90 * 8) : 0,
      {
        semantics: "유사사건 집합의 조건부 분포 요약이며 인과 추정값이 아닙니다.",
        sourceEvidenceIds: analogEvidenceIds.length ? analogEvidenceIds : event.evidenceIds,
      },
    ],
    ["novelty_score", 1 - novelty.nearestSimilarity],
    ["event_conflict_score", 0],
    ["event_recency_score", 1],
    ["source_reliability_score", event.confidence],
    ["analog_coverage_score", Math.min(1, analogs.length / 5)],
  ];
  const marketConfirmationObservedAt = event.properties.marketConfirmationObservedAt;
  const marketConfirmationKnownAt =
    event.properties.marketConfirmationKnownAt ?? marketConfirmationObservedAt;
  const marketConfirmationEvidenceIds = Array.isArray(
    event.properties.marketConfirmationEvidenceIds,
  )
    ? event.properties.marketConfirmationEvidenceIds.filter(
        (value): value is string => typeof value === "string" && value.trim().length > 0,
      )
    : event.evidenceIds.filter((value) => value.trim().length > 0);
  const marketConfirmation = event.properties.marketConfirmation;
  if (
    typeof marketConfirmation === "number" &&
    Number.isFinite(marketConfirmation) &&
    typeof marketConfirmationObservedAt === "string" &&
    typeof marketConfirmationKnownAt === "string" &&
    Number.isFinite(Date.parse(marketConfirmationObservedAt)) &&
    Number.isFinite(Date.parse(marketConfirmationKnownAt)) &&
    Date.parse(marketConfirmationObservedAt) <= Date.parse(analysisAsOf) &&
    Date.parse(marketConfirmationKnownAt) <= Date.parse(analysisAsOf) &&
    marketConfirmationEvidenceIds.length > 0
  ) {
    features.push([
      "market_confirmation_score",
      marketConfirmation,
      {
        knownAt: marketConfirmationKnownAt,
        observedAt: marketConfirmationObservedAt,
        sourceEvidenceIds: marketConfirmationEvidenceIds,
      },
    ]);
  }
  return features.map(([name, value, metadata]) =>
    historicalColumn(name, dates, value, {
      ...eventProvenance,
      ...(metadata ?? {}),
    }),
  );
}

function knownFutureFeatures(
  event: DomainEvent,
  asOf: string,
  dates: string[],
  historical: TimeSeriesColumn[],
  dueDate?: string,
  dueDateKnownAt?: string,
  dueDateEvidenceIds: string[] = [],
): TimeSeriesColumn[] {
  const columns: TimeSeriesColumn[] = historical
    // 관측 시계열은 미래를 모른다. 과거 공변량으로만 남긴다.
    .filter((column) => column.metadata.futureAvailability !== "past_only")
    .map((column) => ({
    name: column.name,
    timestamps: dates,
    values: dates.map(() => Number(column.metadata.currentValue ?? 0)),
    availability: "known_future",
    metadata: {
      ...column.metadata,
      carriedForwardAt: asOf,
      materialization: "as_of_state_carried_forward",
      semantics: "기준시점에 이미 알려진 사건 상태만 미래 구간에 유지합니다.",
    },
  }));
  const scheduled: Array<{
    name: string;
    active: Set<string>;
    knownAt: string;
    sourceEvidenceIds: string[];
    semantics: string;
    computedBy?: string;
  }> = [
    ...(event.validFrom
      ? [{
          name: "regulation_activation",
          active: new Set([event.validFrom.slice(0, 10)]),
          knownAt: event.releasedAt,
          sourceEvidenceIds: event.evidenceIds,
          semantics: "공식 발표에 명시된 효력 시작일",
        }]
      : []),
    ...(dueDate &&
    dueDateKnownAt &&
    dueDateEvidenceIds.length > 0 &&
    Number.isFinite(Date.parse(dueDateKnownAt)) &&
    Date.parse(dueDateKnownAt) <= Date.parse(asOf) &&
    Number.isFinite(Date.parse(`${dueDate.slice(0, 10)}T00:00:00Z`)) &&
    dueDate.slice(0, 10) > asOf.slice(0, 10)
      ? [{
          name: "deal_payment_date",
          active: new Set([dueDate.slice(0, 10)]),
          knownAt: dueDateKnownAt,
          sourceEvidenceIds: dueDateEvidenceIds,
          semantics: "기준시점 전에 기록된 DealTwin의 계약상 결제 예정일",
        }]
      : []),
    {
      name: "month_end",
      active: new Set(
        dates.filter((date, index) => {
          const next = dates[index + 1];
          return !next || next.slice(0, 7) !== date.slice(0, 7);
        }),
      ),
      knownAt: "1970-01-01T00:00:00Z",
      sourceEvidenceIds: [],
      semantics: "결정적 달력 계산",
      computedBy: "weekday_calendar_v1",
    },
    {
      name: "quarter_end",
      active: new Set(
        dates.filter((date) => {
          const month = Number(date.slice(5, 7));
          return [3, 6, 9, 12].includes(month) && Number(date.slice(8, 10)) >= 25;
        }),
      ),
      knownAt: "1970-01-01T00:00:00Z",
      sourceEvidenceIds: [],
      semantics: "결정적 달력 계산",
      computedBy: "weekday_calendar_v1",
    },
  ];
  for (const item of scheduled) {
    columns.push({
      name: item.name,
      timestamps: dates,
      values: dates.map((date) => (item.active.has(date) ? 1 : 0)),
      availability: "known_future",
      metadata: {
        knownAt: item.knownAt,
        observedAt: item.knownAt,
        sourceEvidenceIds: item.sourceEvidenceIds,
        semantics: item.semantics,
        ...(item.computedBy ? { computedBy: item.computedBy } : {}),
      },
    });
  }
  return columns;
}

export function validateCovariateLeakage(frame: CovariateFrame): string[] {
  const violations: string[] = [];
  const asOfDate = frame.asOf.slice(0, 10);
  for (const column of frame.historicalCovariates) {
    if (column.timestamps.length !== column.values.length) {
      violations.push(`${column.name}: timestamp/value 길이가 다릅니다.`);
    }
    if (column.timestamps.some((timestamp) => timestamp.slice(0, 10) > asOfDate)) {
      violations.push(`${column.name}: historical covariate에 asOf 이후 timestamp가 있습니다.`);
    }
    const knownAt = String(column.metadata.knownAt ?? "");
    const observedAt = String(column.metadata.observedAt ?? "");
    if (!Number.isFinite(Date.parse(knownAt)) || !Number.isFinite(Date.parse(observedAt))) {
      violations.push(`${column.name}: knownAt/observedAt provenance가 필요합니다.`);
    } else {
      if (Date.parse(knownAt) > Date.parse(frame.asOf)) {
        violations.push(`${column.name}: asOf 시점에 알려지지 않은 historical 값입니다.`);
      }
      if (Date.parse(observedAt) > Date.parse(frame.asOf)) {
        violations.push(`${column.name}: asOf 이후에 관측된 historical 값입니다.`);
      }
      const availableDate = new Date(
        Math.max(Date.parse(knownAt), Date.parse(observedAt)),
      )
        .toISOString()
        .slice(0, 10);
      if (
        column.values.some(
          (value, index) =>
            column.timestamps[index]?.slice(0, 10) < availableDate &&
            typeof value === "number" &&
            value !== 0,
        )
      ) {
        violations.push(`${column.name}: 발표 전 날짜에 현재 사건 값이 역채움되었습니다.`);
      }
    }
    if (
      !Array.isArray(column.metadata.sourceEvidenceIds) &&
      typeof column.metadata.computedBy !== "string"
    ) {
      violations.push(`${column.name}: sourceEvidenceIds 또는 computedBy가 필요합니다.`);
    }
  }
  for (const column of frame.knownFutureCovariates) {
    if (!KNOWN_FUTURE_ALLOWLIST.has(column.name)) {
      violations.push(`${column.name}: known-future feature registry에 없습니다.`);
    }
    if (
      !KNOWN_FUTURE_ALLOWLIST.has(column.name) &&
      FORBIDDEN_FUTURE_PATTERNS.some((pattern) => pattern.test(column.name))
    ) {
      violations.push(`${column.name}: 미래 실제값/서프라이즈로 의심되는 feature명입니다.`);
    }
    if (column.timestamps.length !== column.values.length) {
      violations.push(`${column.name}: timestamp/value 길이가 다릅니다.`);
    }
    if (column.timestamps.some((timestamp) => timestamp.slice(0, 10) <= asOfDate)) {
      violations.push(`${column.name}: known-future timestamp가 asOf 이후가 아닙니다.`);
    }
    const knownAt = String(column.metadata.knownAt ?? "");
    const observedAt = String(column.metadata.observedAt ?? "");
    if (!Number.isFinite(Date.parse(knownAt)) || !Number.isFinite(Date.parse(observedAt))) {
      violations.push(`${column.name}: knownAt/observedAt provenance가 필요합니다.`);
    } else {
      if (Date.parse(knownAt) > Date.parse(frame.asOf)) {
        violations.push(`${column.name}: asOf 시점에 알려지지 않은 메타데이터입니다.`);
      }
      if (Date.parse(observedAt) > Date.parse(frame.asOf)) {
        violations.push(`${column.name}: asOf 이후에 관측된 메타데이터입니다.`);
      }
    }
    if (
      !Array.isArray(column.metadata.sourceEvidenceIds) &&
      typeof column.metadata.computedBy !== "string"
    ) {
      violations.push(`${column.name}: sourceEvidenceIds 또는 computedBy가 필요합니다.`);
    }
    if (
      column.name === "deal_payment_date" &&
      (!Array.isArray(column.metadata.sourceEvidenceIds) ||
        !column.metadata.sourceEvidenceIds.some(
          (value) => typeof value === "string" && value.trim().length > 0,
        ))
    ) {
      violations.push(`${column.name}: 비어 있지 않은 계약 근거 evidence가 필요합니다.`);
    }
  }
  return violations;
}

function resolveAnalysisAsOf(input: CompileCovariateFrameInput): string {
  const releasedAt = Date.parse(input.event.releasedAt);
  if (!Number.isFinite(releasedAt)) {
    throw new TypeError("event.releasedAt은 유효한 시각이어야 합니다.");
  }
  const requested = input.analysisAsOf ?? input.event.releasedAt;
  const requestedAt = Date.parse(requested);
  if (!Number.isFinite(requestedAt)) {
    throw new TypeError("analysisAsOf는 유효한 시각이어야 합니다.");
  }
  if (requestedAt < releasedAt) {
    throw new RangeError("analysisAsOf는 event.releasedAt보다 이를 수 없습니다.");
  }
  return new Date(requestedAt).toISOString();
}

function dueDateInputViolations(
  input: CompileCovariateFrameInput,
  asOf: string,
): string[] {
  if (!input.dueDate) return [];
  const violations: string[] = [];
  const dueAt = Date.parse(`${input.dueDate.slice(0, 10)}T00:00:00Z`);
  const knownAt = Date.parse(input.dueDateKnownAt ?? "");
  const evidenceIds = (input.dueDateEvidenceIds ?? []).filter(
    (value) => typeof value === "string" && value.trim().length > 0,
  );
  if (!Number.isFinite(dueAt)) {
    violations.push("deal_payment_date: 유효한 dueDate가 필요합니다.");
  } else if (input.dueDate.slice(0, 10) <= asOf.slice(0, 10)) {
    violations.push("deal_payment_date: dueDate는 analysisAsOf 이후여야 합니다.");
  }
  if (!Number.isFinite(knownAt)) {
    violations.push("deal_payment_date: 유효한 dueDateKnownAt이 필요합니다.");
  } else if (knownAt > Date.parse(asOf)) {
    violations.push("deal_payment_date: dueDateKnownAt이 analysisAsOf 이후입니다.");
  }
  if (evidenceIds.length === 0) {
    violations.push("deal_payment_date: 비어 있지 않은 계약 근거 evidence가 필요합니다.");
  }
  return violations;
}

export function compileCovariateFrame(
  input: CompileCovariateFrameInput,
): CovariateFrame {
  const asOf = resolveAnalysisAsOf(input);
  const historyDates = businessDates(asOf, FRAME_HISTORY_DAYS);
  const futureDates = futureBusinessDates(asOf, input.horizonBusinessDays ?? 90);
  const fingerprint = createHash("sha256")
    .update(
      JSON.stringify({
        eventId: input.event.eventId,
        eventRecordedAt: input.event.recordedAt,
        analogs: input.analogs.map((analog) => analog.eventId),
        asOf,
        marketConfirmation: input.event.properties.marketConfirmation,
        marketConfirmationObservedAt:
          input.event.properties.marketConfirmationObservedAt,
        marketConfirmationKnownAt:
          input.event.properties.marketConfirmationKnownAt,
        dueDate: input.dueDate,
        dueDateKnownAt: input.dueDateKnownAt,
        dueDateEvidenceIds: [...(input.dueDateEvidenceIds ?? [])].sort(),
      }),
    )
    .digest("hex")
    .slice(0, 16);
  const historical = historicalFeatures(
    input.event,
    input.analogs,
    input.outcomes,
    input.novelty,
    historyDates,
    asOf,
  );
  // 관련 시장 시계열을 과거 공변량으로 얹는다.
  // historicalColumn 은 "발표일 하루에만 값, 나머지 0" 인 이벤트 더미용이라
  // 수준변수인 금리·변동성지수에는 쓸 수 없다. 실제 관측 궤적을 그대로 넣는다.
  for (const [seriesId, values] of Object.entries(input.marketSeries ?? {})) {
    if (values.length !== historyDates.length) continue; // 길이가 다르면 조용히 버린다
    historical.push({
      name: seriesId.toLowerCase(),
      timestamps: historyDates,
      values,
      availability: "historical",
      metadata: {
        currentValue: values.at(-1) ?? 0,
        semantics: "공식 관측 시계열 (결측일은 직전 관측 유지)",
        materialization: "observed_series",
        // 이벤트 더미가 아니라 관측 궤적이다. 각 날짜의 값은 그 날짜에 이미
        // 알려져 있었으므로 가용시점은 구간의 **첫 날**이다. asOf 로 두면
        // 누수 검증기가 "발표 전 역채움"으로 읽는다 — 실제로는 역채움이 아니다.
        knownAt: `${historyDates[0]}T00:00:00Z`,
        observedAt: `${historyDates[0]}T00:00:00Z`,
        computedBy: "market_series_observed_v1",
        // ★ 미래값을 알지 못한다. known-future 로 옮기지 않는다 —
        //   옮기면 "다음 90일의 UST2Y·VIX를 안다"고 주장하는 셈이다.
        futureAvailability: "past_only",
      },
    });
  }

  const dueDateEvidenceIds = (input.dueDateEvidenceIds ?? []).filter(
    (value) => typeof value === "string" && value.trim().length > 0,
  );
  const knownFuture = knownFutureFeatures(
    input.event,
    asOf,
    futureDates,
    historical,
    input.dueDate,
    input.dueDateKnownAt,
    dueDateEvidenceIds,
  );
  for (const futureColumn of knownFuture) {
    if (historical.some((column) => column.name === futureColumn.name)) continue;
    historical.push({
      name: futureColumn.name,
      timestamps: historyDates,
      values: historyDates.map(() => 0),
      availability: "historical",
      metadata: {
        ...futureColumn.metadata,
        materialization: "pre_activation_zero",
      },
    });
  }
  const frame: CovariateFrame = {
    frameId: `CVF-${fingerprint}`,
    asOf,
    analysisClock: {
      eventReleasedAt: input.event.releasedAt,
      requestedAnalysisAsOf: input.analysisAsOf ?? null,
      policy: input.analysisAsOf
        ? "explicit_analysis_as_of"
        : "event_release_default",
      forecastStartsAt: futureDates[0] ?? null,
    },
    targetSeries: ["USDKRW"],
    historicalCovariates: historical,
    knownFutureCovariates: knownFuture,
    sourceEventIds: [input.event.eventId, ...input.analogs.map((analog) => analog.eventId)],
    evidenceIds: [
      ...new Set([
        ...input.event.evidenceIds,
        ...input.analogs.flatMap((analog) => analog.evidenceIds),
        ...dueDateEvidenceIds,
      ]),
    ],
    featureRegistryVersion: tradeGraphConfig.featureRegistryVersion,
    leakageCheck: { passed: true, violations: [] },
  };
  const violations = [
    ...dueDateInputViolations(input, asOf),
    ...validateCovariateLeakage(frame),
  ];
  frame.leakageCheck = { passed: violations.length === 0, violations };
  return frame;
}
