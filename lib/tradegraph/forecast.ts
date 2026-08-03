import { createHash } from "node:crypto";

import { tradeGraphConfig, mockChronosAllowed, tradeGraphDataMode } from "@/lib/tradegraph/config";
import { fixtureUsdKrwSeries } from "@/lib/tradegraph/event-study";
import type {
  CovariateFrame,
  ForecastDistribution,
  HistoricalAnalog,
  HistoricalOutcomeDistribution,
  NoveltyAssessment,
  ProbabilisticForecast,
} from "@/lib/tradegraph/types";
import { getDailySeries } from "@/lib/sources/fx";

const HORIZONS = [1, 5, 10, 20, 30, 60, 90];

/**
 * Chronos-2 에 넘길 과거 구간(영업일).
 *
 * 90 이었는데 504(약 2년)로 올렸다. 이유는 셋이다.
 *   · 모델 상한은 8,192 스텝이라 90 은 능력을 한참 남긴다.
 *   · fx_rates 에 3년 백필(실측 782행, 2023-08-01~)이 이미 적재돼 있다.
 *   · 90 영업일은 직전 4개월 국면만 본다. 통계 기준모델이 rolling 504 를 쓰는데
 *     조건부 모델만 90 을 보면 두 계층이 서로 다른 국면을 근거로 말하게 된다.
 *
 * 서버는 min(CHRONOS_CONTEXT_LENGTH, 실제 길이) 로 다시 자르므로 상한은 서비스가 지킨다.
 */
const CONTEXT_BUSINESS_DAYS = 504;
const Z90 = 1.281551565545;
const FIXTURE_DAILY_VOL = 0.0062;

interface ModelCurve {
  name: ForecastDistribution["components"][number]["name"];
  confidence: number;
  points: ProbabilisticForecast["quantiles"];
}

function futureBusinessDate(asOf: string, businessDays: number): string {
  const cursor = new Date(`${asOf.slice(0, 10)}T00:00:00Z`);
  let remaining = businessDays;
  while (remaining > 0) {
    cursor.setUTCDate(cursor.getUTCDate() + 1);
    const weekday = cursor.getUTCDay();
    if (weekday !== 0 && weekday !== 6) remaining -= 1;
  }
  return cursor.toISOString().slice(0, 10);
}

function businessDatesEnding(endDate: string, count: number): string[] {
  const dates: string[] = [];
  const cursor = new Date(`${endDate}T00:00:00Z`);
  while (dates.length < count) {
    const weekday = cursor.getUTCDay();
    if (weekday !== 0 && weekday !== 6) dates.unshift(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() - 1);
  }
  return dates;
}

function businessDatesAfter(startDate: string, count: number): string[] {
  return Array.from({ length: count }, (_, index) =>
    futureBusinessDate(startDate, index + 1),
  );
}

/**
 * 일별 source에 장중 availability timestamp가 없으므로 당일 종가는 보수적으로
 * 미확정으로 취급한다. 기준일보다 앞선 날짜만 승인된 history로 사용한다.
 */
function marketDateKnownAt(date: string, asOf: string): boolean {
  return date < asOf.slice(0, 10);
}

function currentDemoSpot(asOf: string): number {
  const series = fixtureUsdKrwSeries();
  return (
    series.findLast((point) => marketDateKnownAt(point.date, asOf))?.rate ??
    series.at(-1)?.rate ??
    1_371.8
  );
}

function baselineCurve(
  name: ModelCurve["name"],
  asOf: string,
  spot: number,
  dailyVolatility: number,
  medianDrift = 0,
): ModelCurve {
  return {
    name,
    confidence: name === "moving_block_bootstrap" ? 0.48 : name === "ewma" ? 0.45 : 0.4,
    points: HORIZONS.map((horizon) => {
      const sigma = dailyVolatility * Math.sqrt(horizon);
      const p50 = spot * Math.exp(medianDrift * horizon);
      return {
        timestamp: futureBusinessDate(asOf, horizon),
        p10: p50 * Math.exp(-Z90 * sigma),
        p50,
        p90: p50 * Math.exp(Z90 * sigma),
      };
    }),
  };
}

function quantile(values: number[], probability: number): number {
  if (!values.length) return 0;
  const ordered = [...values].sort((a, b) => a - b);
  const position = (ordered.length - 1) * probability;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  if (lower === upper) return ordered[lower];
  return ordered[lower] + (ordered[upper] - ordered[lower]) * (position - lower);
}

function standardDeviation(values: number[]): number {
  if (values.length < 2) return 0;
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const variance =
    values.reduce((sum, value) => sum + (value - mean) ** 2, 0) /
    (values.length - 1);
  return Math.sqrt(Math.max(0, variance));
}

function seededRandom(seedText: string): () => number {
  let state = Number.parseInt(
    createHash("sha256").update(seedText).digest("hex").slice(0, 8),
    16,
  ) >>> 0;
  return () => {
    state = (1_664_525 * state + 1_013_904_223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

async function approvedRateHistory(
  asOf: string,
): Promise<Array<{ date: string; rate: number }>> {
  const points =
    tradeGraphDataMode() === "fixture"
      ? fixtureUsdKrwSeries()
      : await getDailySeries().then((series) =>
          series.dates.map((date, index) => ({ date, rate: series.rates[index] })),
        );
  const approved = points.filter(
    (point) =>
      marketDateKnownAt(point.date, asOf) &&
      typeof point.rate === "number" &&
      Number.isFinite(point.rate) &&
      point.rate > 0,
  );
  if (approved.length < 20) {
    throw new Error("통계 기준모델에 필요한 승인된 USD/KRW 이력이 20건 미만입니다.");
  }
  return approved.slice(-504);
}

function movingBlockBootstrapCurve(
  asOf: string,
  spot: number,
  returns: number[],
  seed: string,
): ModelCurve {
  const random = seededRandom(seed);
  const blockLength = Math.max(2, Math.min(10, Math.round(Math.sqrt(returns.length))));
  const simulations = 800;
  const terminalReturns = new Map<number, number[]>(
    HORIZONS.map((horizon) => [horizon, []]),
  );
  for (let simulation = 0; simulation < simulations; simulation += 1) {
    const path: number[] = [];
    while (path.length < Math.max(...HORIZONS)) {
      const maxStart = Math.max(0, returns.length - blockLength);
      const start = Math.floor(random() * (maxStart + 1));
      path.push(...returns.slice(start, start + blockLength));
    }
    let cumulative = 0;
    for (let day = 1; day <= Math.max(...HORIZONS); day += 1) {
      cumulative += path[day - 1] ?? 0;
      if (terminalReturns.has(day)) terminalReturns.get(day)!.push(cumulative);
    }
  }
  return {
    name: "moving_block_bootstrap",
    confidence: Math.min(0.62, 0.35 + returns.length / 2_000),
    points: HORIZONS.map((horizon) => {
      const distribution = terminalReturns.get(horizon) ?? [];
      return {
        timestamp: futureBusinessDate(asOf, horizon),
        p10: spot * Math.exp(quantile(distribution, 0.1)),
        p50: spot * Math.exp(quantile(distribution, 0.5)),
        p90: spot * Math.exp(quantile(distribution, 0.9)),
      };
    }),
  };
}

async function statisticalCurves(
  asOf: string,
  seed: string,
): Promise<{ spot: number; curves: ModelCurve[] }> {
  const history = await approvedRateHistory(asOf);
  const spot = history.at(-1)!.rate;
  const returns = history
    .slice(1)
    .map((point, index) => Math.log(point.rate / history[index].rate))
    .filter(Number.isFinite);
  if (returns.length < 19) {
    throw new Error("통계 기준모델의 유효 수익률 이력이 부족합니다.");
  }
  const dailyVolatility = Math.max(1e-6, standardDeviation(returns));
  const lambda = 0.94;
  let ewmaVariance = returns[0] ** 2;
  for (const value of returns.slice(1)) {
    ewmaVariance = lambda * ewmaVariance + (1 - lambda) * value ** 2;
  }
  return {
    spot,
    curves: [
      baselineCurve("random_walk", asOf, spot, dailyVolatility),
      movingBlockBootstrapCurve(asOf, spot, returns, seed),
      baselineCurve("ewma", asOf, spot, Math.sqrt(Math.max(1e-12, ewmaVariance))),
    ],
  };
}

function conditionalScore(frame: CovariateFrame): number {
  const terminal = new Map(
    frame.historicalCovariates.map((column) => [
      column.name,
      Number(column.values.at(-1) ?? 0),
    ]),
  );
  for (const column of frame.knownFutureCovariates) {
    const currentKnownValue = Number(column.values[0] ?? 0);
    if (Number.isFinite(currentKnownValue)) terminal.set(column.name, currentKnownValue);
  }
  return (
    (terminal.get("hawkish_pressure_score") ?? 0) * 0.35 -
    (terminal.get("dovish_pressure_score") ?? 0) * 0.3 +
    (terminal.get("risk_off_score") ?? 0) * 0.25 +
    (terminal.get("market_confirmation_score") ?? 0) * 0.15
  );
}

function deterministicMockForecast(
  frame: CovariateFrame,
  spot: number,
): ProbabilisticForecast {
  if (!mockChronosAllowed()) {
    throw new Error("CHRONOS_PROVIDER=mock은 TRADEGRAPH_MODE=demo|test에서만 허용됩니다.");
  }
  const score = conditionalScore(frame);
  const points = HORIZONS.map((horizon) => {
    const scale = Math.sqrt(horizon);
    const median = spot * Math.exp(score * 0.00012 * horizon);
    const sigma = FIXTURE_DAILY_VOL * 1.12 * scale;
    return {
      timestamp: futureBusinessDate(frame.asOf, horizon),
      p10: median * Math.exp(-Z90 * sigma),
      p50: median,
      p90: median * Math.exp(Z90 * sigma),
    };
  });
  return {
    modelName: "mock-random-walk",
    modelVersion: "fixture-v1",
    generatedAt: new Date().toISOString(),
    asOf: frame.asOf,
    horizonDays: HORIZONS,
    quantiles: points,
    diagnostics: {
      inputCompleteness: frame.leakageCheck.passed ? 1 : 0,
      modelConfidence: 0,
      outOfDistributionScore: 0.5,
      provider: "mock",
      isMock: true,
    },
    evidenceIds: frame.evidenceIds,
    covariateFrameId: frame.frameId,
  };
}

interface ForecastServiceResponse {
  data?: ProbabilisticForecast;
  modelName?: string;
  modelVersion?: string;
  generatedAt?: string;
  asOf?: string;
  horizonDays?: number[];
  quantiles?: ProbabilisticForecast["quantiles"];
  diagnostics?: ProbabilisticForecast["diagnostics"];
  evidenceIds?: string[];
  covariateFrameId?: string;
}

async function localChronosForecast(
  frame: CovariateFrame,
  spot: number,
): Promise<ProbabilisticForecast> {
  const sourceSeries =
    tradeGraphDataMode() === "fixture"
      ? fixtureUsdKrwSeries().filter((point) => marketDateKnownAt(point.date, frame.asOf))
      : await getDailySeries().then((series) =>
          series.dates
            .map((date, index) => ({ date, rate: series.rates[index] }))
            .filter(
              (point) =>
                marketDateKnownAt(point.date, frame.asOf) &&
                Number.isFinite(point.rate),
            ),
        );
  const observed = sourceSeries.filter((point) => Number.isFinite(point.rate));
  const lastObserved = observed.at(-1);
  if (!lastObserved || observed.length < 20) {
    throw new Error(
      "Chronos local provider에 필요한 승인된 USD/KRW 이력이 부족합니다. mock으로 자동 전환하지 않습니다.",
    );
  }
  const historyDates = businessDatesEnding(lastObserved.date, CONTEXT_BUSINESS_DAYS);
  const rateByDate = new Map(observed.map((point) => [point.date, point.rate]));
  const target = historyDates.map((date) => rateByDate.get(date) ?? null);
  const observedInWindow = target.filter(
    (value): value is number => typeof value === "number" && Number.isFinite(value),
  ).length;
  if (observedInWindow < 20 || target.at(-1) === null) {
    throw new Error(
      "정규 영업일 grid에서 승인된 USD/KRW 관측치가 부족합니다. 누락값을 fixture로 채우지 않습니다.",
    );
  }
  const latestAgeDays =
    (Date.parse(`${frame.asOf.slice(0, 10)}T00:00:00Z`) -
      Date.parse(`${lastObserved.date}T00:00:00Z`)) /
    86_400_000;
  if (latestAgeDays > 4) {
    throw new Error("USD/KRW 최신 관측이 기준시점보다 4일 이상 오래되어 예측을 보류합니다.");
  }
  const series = historyDates.map((date, index) => ({ date, rate: target[index] }));
  const historyLength = series.length;
  const predictionLength = Math.max(...HORIZONS);
  const pastCovariates = Object.fromEntries(
    frame.historicalCovariates.map((column) => {
      const valuesByDate = new Map(
        column.timestamps.map((timestamp, index) => [
          timestamp.slice(0, 10),
          column.values[index],
        ]),
      );
      return [column.name, historyDates.map((date) => valuesByDate.get(date) ?? 0)];
    }),
  ) as Record<string, Array<number | string | null>>;
  for (const column of frame.knownFutureCovariates) {
    if (!(column.name in pastCovariates)) {
      pastCovariates[column.name] = Array.from({ length: historyLength }, () => 0);
    }
  }
  const serviceFutureDates = businessDatesAfter(lastObserved.date, predictionLength);
  const futureCovariates = Object.fromEntries(
    frame.knownFutureCovariates.map((column) => {
      const valuesByDate = new Map(
        column.timestamps.map((timestamp, index) => [
          timestamp.slice(0, 10),
          column.values[index],
        ]),
      );
      // 프레임이 덮지 못한 미래 날짜를 무엇으로 채울지는 **열의 의미**가 정한다.
      // 한 규칙을 전부에 적용하면 반드시 한쪽이 틀린다.
      //   zero      — 특정일에만 1인 일정 더미(FOMC·CPI·시행일·결제일·월말)
      //   hold_last — 기준시점에 알려진 상태가 유지되는 수준변수(정책압력 등)
      // kg2ts 가 metadata.futureFill 로 선언하고, 선언이 없으면 열의 생성 방식으로
      // 추론한다 — 달력/일정 더미는 zero, 나머지는 hold_last 다.
      const declared = column.metadata.futureFill;
      const isScheduleDummy =
        column.metadata.computedBy === "weekday_calendar_v1" ||
        column.metadata.materialization !== "as_of_state_carried_forward";
      const fill: "zero" | "hold_last" =
        declared === "zero" || declared === "hold_last"
          ? declared
          : isScheduleDummy
            ? "zero"
            : "hold_last";
      const currentValue = column.metadata.currentValue;
      return [
        column.name,
        serviceFutureDates.map((date) =>
          valuesByDate.has(date)
            ? valuesByDate.get(date) ?? 0
            : fill === "hold_last" && typeof currentValue === "number"
              ? currentValue
              : 0,
        ),
      ];
    }),
  );
  const futureTimestamps = serviceFutureDates.map((date) => `${date}T00:00:00Z`);
  const response = await fetch(`${tradeGraphConfig.forecastServiceUrl}/forecast`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      itemId: "USDKRW",
      timestamps: series.map((point) => `${point.date}T00:00:00Z`),
      target: series.map((point, index) =>
        index === series.length - 1 ? spot : point.rate,
      ),
      pastCovariates,
      futureTimestamps,
      futureCovariates,
      predictionLength,
      frequency: "B",
      evidenceIds: frame.evidenceIds,
      covariateFrameId: frame.frameId,
    }),
    signal: AbortSignal.timeout(120_000),
  });
  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`Chronos service ${response.status}: ${detail.slice(0, 300)}`);
  }
  const body = (await response.json()) as ForecastServiceResponse;
  const raw = body.data ?? (body as ProbabilisticForecast);
  const forecast: ProbabilisticForecast = {
    ...raw,
    horizonDays: HORIZONS,
    quantiles: HORIZONS.map((horizon) => raw.quantiles[horizon - 1]).filter(
      (point): point is ProbabilisticForecast["quantiles"][number] => Boolean(point),
    ),
  };
  if (!forecast.quantiles?.length || forecast.modelName === "mock-random-walk") {
    throw new Error("local provider가 유효한 Chronos-2 quantile을 반환하지 않았습니다.");
  }
  return forecast;
}

export async function requestConditionalForecast(
  frame: CovariateFrame,
): Promise<ProbabilisticForecast> {
  if (!frame.leakageCheck.passed) {
    throw new Error(`KG2TS leakage check 실패: ${frame.leakageCheck.violations.join("; ")}`);
  }
  const spot =
    tradeGraphDataMode() === "fixture"
      ? currentDemoSpot(frame.asOf)
      : await getDailySeries().then((series) => {
          const approvedHistory = series.dates
            .map((date, index) => ({ date, rate: series.rates[index] }))
            .filter(
              (point) =>
                marketDateKnownAt(point.date, frame.asOf) &&
                Number.isFinite(point.rate),
            );
          const value = approvedHistory.at(-1)?.rate;
          if (!value || approvedHistory.length < 20) {
            throw new Error("승인된 live USD/KRW 시계열이 부족합니다.");
          }
          return value;
        });
  if (tradeGraphConfig.chronosProvider === "mock") {
    return deterministicMockForecast(frame, spot);
  }
  // local 실패를 mock으로 조용히 강등하지 않는다.
  return localChronosForecast(frame, spot);
}

export async function buildBaselineForecast(
  frame: CovariateFrame,
): Promise<ProbabilisticForecast> {
  const { curves } = await statisticalCurves(frame.asOf, frame.frameId);
  const curve = curves[0];
  return {
    modelName: "random-walk",
    modelVersion: "baseline-v1",
    generatedAt: new Date().toISOString(),
    asOf: frame.asOf,
    horizonDays: HORIZONS,
    quantiles: curve.points,
    diagnostics: {
      inputCompleteness: 1,
      modelConfidence: curve.confidence,
      provider: tradeGraphConfig.chronosProvider,
      isMock: tradeGraphDataMode() === "fixture",
    },
    evidenceIds: frame.evidenceIds,
    covariateFrameId: frame.frameId,
  };
}

function analogCurve(
  asOf: string,
  spot: number,
  outcomes: HistoricalOutcomeDistribution[],
  analogs: HistoricalAnalog[],
): ModelCurve | null {
  const usable = outcomes.filter((item) => item.sampleCount > 0);
  if (!usable.length) return null;
  const nearest = (horizon: number) =>
    usable.reduce((best, item) =>
      Math.abs(item.horizonBusinessDays - horizon) <
      Math.abs(best.horizonBusinessDays - horizon)
        ? item
        : best,
    );
  return {
    name: "analog",
    confidence: Math.min(
      0.6,
      (analogs[0]?.totalSimilarity ?? 0) *
        Math.min(1, Math.max(...usable.map((item) => item.sampleCount)) / 5),
    ),
    points: HORIZONS.map((horizon) => {
      const outcome = nearest(horizon);
      return {
        timestamp: futureBusinessDate(asOf, horizon),
        p10: spot * (1 + outcome.fxReturn.p10),
        p50: spot * (1 + outcome.fxReturn.p50),
        p90: spot * (1 + outcome.fxReturn.p90),
      };
    }),
  };
}

function curveAt(curve: ModelCurve, index: number) {
  return curve.points[Math.min(index, curve.points.length - 1)];
}

/**
 * 성분별 표시 이름과 "가중치가 왜 이 값인가"의 근거.
 *
 * ★ 바로 아래 normalizeWeights 의 바닥값과 짝을 이룬다. 한쪽만 고치면
 *   화면이 실제 계산과 다른 사유를 말하게 된다. 반드시 같이 고칠 것.
 */
export const FORECAST_COMPONENT_META: Record<
  ForecastDistribution["components"][number]["name"],
  { label: string; note: string }
> = {
  moving_block_bootstrap: {
    label: "이동블록 부트스트랩",
    note: "실측 수익률을 블록 단위로 재샘플링해 fat tail 을 보존하는 성분입니다.",
  },
  random_walk: {
    label: "Random Walk",
    note: "비교 기준선. 다른 성분은 이것을 이겨야 가중치를 얻습니다.",
  },
  ewma: {
    label: "EWMA",
    note: "최근 변동성에 가중을 둔 기준모델입니다.",
  },
  chronos: {
    label: "Chronos-2",
    note: "기준모델 대비 우위를 주장하지 않고 바닥 가중치만 유지합니다.",
  },
  analog: {
    label: "유사사건",
    note:
      "gold set 측정에서 분포 기여가 반증되어(Pinball +33.5%) 가중치 0입니다. " +
      "계산은 그대로 돌리되 구간 확대와 보류 판정에만 씁니다 — 안 본 것이 아니라 보고 뺀 것입니다.",
  },
  mock: {
    label: "Mock",
    note: "실모델이 없을 때만 생성되는 대체 곡선으로, 분포에 기여시키지 않습니다.",
  },
};

function normalizeWeights(curves: ModelCurve[]): number[] {
  const raw = curves.map((curve) => {
    if (curve.name === "mock") return 0;
    const floor =
      curve.name === "random_walk" ? 0.2
      : curve.name === "moving_block_bootstrap" ? 0.24
      : curve.name === "ewma" ? 0.2
      : curve.name === "chronos" ? 0.08
      : curve.name === "analog" ? 0 // gold set 에서 분포 기여가 반증됨
      : 0;
    return floor + Math.max(0, curve.confidence);
  });
  const total = raw.reduce((sum, value) => sum + value, 0) || 1;
  return raw.map((value) => value / total);
}

export async function ensembleForecast(input: {
  frame: CovariateFrame;
  conditional: ProbabilisticForecast;
  outcomes: HistoricalOutcomeDistribution[];
  analogs: HistoricalAnalog[];
  novelty: NoveltyAssessment;
}): Promise<ForecastDistribution> {
  const asOf = input.frame.asOf;
  const statistical = await statisticalCurves(asOf, input.frame.frameId);
  const spot = statistical.spot;
  const curves: ModelCurve[] = [
    ...statistical.curves,
    {
      name:
        input.conditional.diagnostics.provider === "mock" ||
        input.conditional.diagnostics.isMock
          ? "mock"
          : "chronos",
      confidence: input.conditional.diagnostics.modelConfidence,
      points: input.conditional.quantiles,
    },
  ];
  const hasEligibleAnalog = input.analogs.some(
    (candidate) =>
      candidate.totalSimilarity >= tradeGraphConfig.similarityThreshold &&
      candidate.retrievalTier !== "partial_candidate",
  );
  /**
   * 유사사건을 **분포 성분으로 섞지 않는다.**
   *
   * gold set 측정(scripts/tradegraph-goldset.ts, 사건 원점 16건)에서 유사사건
   * 조건부 분포는 무조건부 분포보다 Pinball 33.5% 나빴고 Coverage 도 0.44 대 0.63
   * 으로 떨어졌다. 분포를 만드는 용도로는 반증된 것이다.
   *
   * 반면 같은 측정의 A 항목(변동성 급등 탐지)에서는 AUROC 0.744 로 무작위보다
   * 뚜렷이 높았다 — 공정 대조군(0.778)에는 못 미쳤지만 방향은 있다.
   *
   * 그래서 역할을 옮긴다: 분포 성분에서 빼고, 구간 확대와 보류 판정에만 쓴다.
   * (아래 responseDirectionConflict·noveltyPenalty 경로는 그대로 살아 있다.)
   * 되돌릴 수 있게 계산 자체는 남겨두고 가중치만 0 으로 만든다.
   */
  const analog = hasEligibleAnalog
    ? analogCurve(asOf, spot, input.outcomes, input.analogs)
    : null;
  if (analog) {
    // 성분 목록에는 남긴다 — 화면에서 "유사사건을 봤고 가중치 0 이다"가 보여야 한다.
    curves.push({ ...analog, confidence: 0 });
  }
  const weights = normalizeWeights(curves);

  const terminalMedians = curves
    .filter((_, index) => weights[index] > 0)
    .map((curve) => curve.points.at(-1)?.p50 ?? spot);
  const medianRange = Math.max(...terminalMedians) - Math.min(...terminalMedians);
  const terminalBaseline = curves[0].points.at(-1)!;
  const baselineWidth = Math.max(1, terminalBaseline.p90 - terminalBaseline.p10);
  const disagreementScore = Math.min(1, medianRange / baselineWidth);
  const responseDirectionConflict = input.outcomes.some(
    (outcome) =>
      outcome.sampleCount >= 2 &&
      outcome.status !== "missing" &&
      outcome.fxReturn.p10 < 0 &&
      outcome.fxReturn.p90 > 0,
  );
  const marketConfirmationColumn = input.frame.historicalCovariates.find(
    (column) => column.name === "market_confirmation_score",
  );
  const marketConfirmationFromValues = marketConfirmationColumn?.values.findLast(
      (value): value is number => typeof value === "number" && Number.isFinite(value),
    );
  const marketConfirmationFromMetadata = marketConfirmationColumn?.metadata.currentValue;
  const marketConfirmation =
    marketConfirmationFromValues ??
    (typeof marketConfirmationFromMetadata === "number" &&
    Number.isFinite(marketConfirmationFromMetadata)
      ? marketConfirmationFromMetadata
      : undefined);
  const directionalOutcomes = input.outcomes.filter(
    (outcome) => outcome.sampleCount > 0 && outcome.status !== "missing",
  );
  const analogDirectionWeight = directionalOutcomes.reduce(
    (sum, outcome) => sum + Math.max(1, outcome.weightedSampleCount),
    0,
  );
  const analogMedianDirection = analogDirectionWeight
    ? directionalOutcomes.reduce(
        (sum, outcome) =>
          sum + outcome.fxReturn.p50 * Math.max(1, outcome.weightedSampleCount),
        0,
      ) / analogDirectionWeight
    : null;
  const marketConfirmationConflict =
    typeof marketConfirmation === "number" &&
    marketConfirmation !== 0 &&
    analogMedianDirection !== null &&
    analogMedianDirection !== 0 &&
    Math.sign(marketConfirmation) !== Math.sign(analogMedianDirection);
  const noveltyPenalty =
    input.novelty.status === "novel" ? 0.35
    : input.novelty.status === "partially_covered" ? 0.15
    : input.novelty.status === "out_of_ontology" ? 0.8
    : 0;
  const conflictPenalty =
    (responseDirectionConflict ? 0.2 : 0) + (marketConfirmationConflict ? 0.2 : 0);
  const intervalExpansionFactor =
    1 + disagreementScore * 0.75 + noveltyPenalty + conflictPenalty;

  const quantiles = HORIZONS.map((horizon, index) => {
    const p10 = curves.reduce((sum, curve, curveIndex) => sum + curveAt(curve, index).p10 * weights[curveIndex], 0);
    const p50 = curves.reduce((sum, curve, curveIndex) => sum + curveAt(curve, index).p50 * weights[curveIndex], 0);
    const p90 = curves.reduce((sum, curve, curveIndex) => sum + curveAt(curve, index).p90 * weights[curveIndex], 0);
    return {
      timestamp: futureBusinessDate(asOf, horizon),
      p10: p50 - Math.max(0, p50 - p10) * intervalExpansionFactor,
      p50,
      p90: p50 + Math.max(0, p90 - p50) * intervalExpansionFactor,
    };
  });
  const modelDisagreement =
    disagreementScore > tradeGraphConfig.modelDisagreementThreshold;
  const nearestAnalog = input.analogs[0];
  const nearestSimilarity = nearestAnalog?.totalSimilarity ?? 0;
  const belowSimilarityThreshold =
    nearestSimilarity < tradeGraphConfig.similarityThreshold ||
    nearestAnalog?.retrievalTier === "partial_candidate";
  const abstentionReasons: string[] = [];
  if (input.novelty.status === "out_of_ontology") {
    abstentionReasons.push("사건이 현재 온톨로지 범위 밖이라 방향 판단을 보류합니다.");
  }
  if (belowSimilarityThreshold) {
    abstentionReasons.push(
      nearestSimilarity < tradeGraphConfig.similarityThreshold
        ? `최고 유사도 ${nearestSimilarity.toFixed(4)}가 설정 임계치 ${tradeGraphConfig.similarityThreshold.toFixed(4)} 미만입니다.`
        : `최고 후보 ${nearestSimilarity.toFixed(4)}는 완화 검색 구간(partial_candidate)으로 최종 유사도 gate를 통과하지 못했습니다.`,
    );
  }
  if (responseDirectionConflict) {
    abstentionReasons.push("관련 과거사례의 시장반응 방향이 서로 반대입니다.");
  }
  if (marketConfirmationConflict) {
    abstentionReasons.push(
      "현재 시장 확인 신호와 과거 유사사건의 중앙 반응 방향이 상충합니다.",
    );
  }
  if (modelDisagreement) {
    abstentionReasons.push("모델 간 중앙값 차이가 기준을 넘었습니다.");
  }
  const hasSafetyAbstention =
    input.novelty.status === "out_of_ontology" ||
    belowSimilarityThreshold ||
    responseDirectionConflict ||
    marketConfirmationConflict;
  const status =
    hasSafetyAbstention ? ("abstained" as const)
    : modelDisagreement ? ("model_disagreement" as const)
    : ("calibrated" as const);
  const confidence = Math.max(
    0.05,
    Math.min(
      0.82,
      weights.reduce((sum, weight, index) => sum + weight * curves[index].confidence, 0) *
        (1 - noveltyPenalty) *
        (1 - disagreementScore * 0.5),
    ),
  );
  const id = createHash("sha256")
    .update(
      `${input.frame.frameId}:${JSON.stringify(weights)}:${status}:${abstentionReasons.join("|")}`,
    )
    .digest("hex")
    .slice(0, 16);
  return {
    distributionId: `FCD-${id}`,
    asOf,
    horizonDays: HORIZONS,
    quantiles,
    components: curves.map((curve, index) => ({
      name: curve.name,
      weight: Number(weights[index].toFixed(4)),
      confidence: curve.confidence,
      dataMode: tradeGraphDataMode(),
    })),
    disagreementScore,
    intervalExpansionFactor,
    calibration: {
      method: "unavailable_until_rolling_gold_set",
      coverage: null,
      sampleCount: 0,
    },
    evidenceIds: [
      ...new Set([...input.frame.evidenceIds, ...input.conditional.evidenceIds]),
    ],
    confidence,
    status,
    abstainReason: abstentionReasons.length
      ? `${abstentionReasons.join(" ")} 강한 방향성 권고를 생성하지 않습니다.`
      : undefined,
  };
}
