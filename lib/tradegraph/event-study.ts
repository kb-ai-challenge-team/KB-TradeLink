import type {
  DomainEvent,
  HistoricalAnalog,
  HistoricalOutcomeDistribution,
  TradeGraphDataMode,
} from "@/lib/tradegraph/types";

interface MarketPoint {
  date: string;
  rate: number;
}

const DAY = 86_400_000;

function seededNoise(dayIndex: number): number {
  const raw = Math.sin(dayIndex * 12.9898 + 78.233) * 43_758.5453;
  return (raw - Math.floor(raw) - 0.5) * 0.011;
}

/**
 * Base Graph에는 일별 FX 결과 시계열이 없다. 무자격증명 demo에서 event-study의
 * 시간·window 로직을 실행하기 위한 명시적 합성 fixture이며 실제 USD/KRW 이력이 아니다.
 */
export function fixtureUsdKrwSeries(): MarketPoint[] {
  const start = Date.parse("2020-12-01T00:00:00Z");
  const end = Date.parse("2026-08-31T00:00:00Z");
  const points: MarketPoint[] = [];
  let rate = 1_105;
  let businessIndex = 0;
  for (let time = start; time <= end; time += DAY) {
    const date = new Date(time);
    const weekday = date.getUTCDay();
    if (weekday === 0 || weekday === 6) continue;
    const drift = 0.00008 + Math.sin(businessIndex / 83) * 0.00012;
    const volatilityRegime = businessIndex > 330 && businessIndex < 600 ? 1.45 : 1;
    rate *= Math.exp(drift + seededNoise(businessIndex) * volatilityRegime);
    points.push({ date: date.toISOString().slice(0, 10), rate: Number(rate.toFixed(4)) });
    businessIndex += 1;
  }
  return points;
}

function quantile(values: number[], probability: number): number {
  if (!values.length) return 0;
  const ordered = [...values].sort((a, b) => a - b);
  const index = (ordered.length - 1) * probability;
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  if (lower === upper) return ordered[lower];
  return ordered[lower] + (ordered[upper] - ordered[lower]) * (index - lower);
}

function median(values: number[]): number {
  return quantile(values, 0.5);
}

function annualizedVol(points: MarketPoint[]): number {
  if (points.length < 3) return 0;
  const returns = points.slice(1).map((point, index) => Math.log(point.rate / points[index].rate));
  const mean = returns.reduce((sum, value) => sum + value, 0) / returns.length;
  const variance =
    returns.reduce((sum, value) => sum + (value - mean) ** 2, 0) /
    Math.max(1, returns.length - 1);
  return Math.sqrt(variance * 252);
}

function kstParts(timestamp: string): { date: string; minutes: number } {
  const date = new Date(timestamp);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const value = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "";
  return {
    date: `${value("year")}-${value("month")}-${value("day")}`,
    minutes: Number(value("hour")) * 60 + Number(value("minute")),
  };
}

/**
 * 일별 종가만 있을 때의 cut-off:
 * - 서울 15:30 이전 발표: 직전 영업일 종가가 미반응 기준
 * - 15:30 이후 발표: 당일 종가가 미반응 기준
 * 휴일 캘린더는 demo에서 주말만 반영하며 한계에 명시한다.
 */
function anchorIndex(series: MarketPoint[], releasedAt: string): number {
  const released = kstParts(releasedAt);
  const sameOrBefore = series.findLastIndex((point) => point.date <= released.date);
  if (sameOrBefore < 0) return -1;
  if (released.minutes < 15 * 60 + 30) {
    const sameDate = series[sameOrBefore]?.date === released.date;
    return sameDate ? sameOrBefore - 1 : sameOrBefore;
  }
  return sameOrBefore;
}

interface EventOutcome {
  eventId: string;
  weight: number;
  fxReturn: number;
  beforeVol: number;
  afterVol: number;
  adverse: number;
  favorable: number;
}

function outcomeFor(
  event: DomainEvent,
  analog: HistoricalAnalog,
  horizon: number,
  series: MarketPoint[],
  knowledgeCutoff?: string,
): EventOutcome | null {
  const anchor = anchorIndex(series, event.releasedAt);
  const target = anchor + horizon;
  // afterVol은 horizon과 무관하게 발표 후 20영업일 window다. 따라서 1일
  // 수익률만 이미 알려졌더라도 20일 window가 기준시점 밖이면 sample 전체를
  // 제외한다. 일부 미래 window를 읽어 KG2TS analog_volatility에 섞지 않는다.
  const afterVolTarget = anchor + 20;
  const lastRequired = Math.max(target, afterVolTarget);
  if (anchor < 20 || lastRequired >= series.length) return null;
  if (
    knowledgeCutoff &&
    series[lastRequired].date > new Date(knowledgeCutoff).toISOString().slice(0, 10)
  ) {
    return null;
  }
  const base = series[anchor].rate;
  const path = series.slice(anchor + 1, target + 1).map((point) => point.rate / base - 1);
  const fxReturn = series[target].rate / base - 1;
  return {
    eventId: event.eventId,
    weight: analog.totalSimilarity,
    fxReturn,
    beforeVol: annualizedVol(series.slice(anchor - 20, anchor + 1)),
    afterVol: annualizedVol(series.slice(anchor, afterVolTarget + 1)),
    adverse: Math.min(0, ...path),
    favorable: Math.max(0, ...path),
  };
}

export function calculateHistoricalOutcomes(
  analogs: HistoricalAnalog[],
  eventsById: Map<string, DomainEvent>,
  options: {
    horizons?: number[];
    series?: MarketPoint[];
    dataMode?: TradeGraphDataMode;
    /** 현재 사건이 알려진 시점. 이 날짜 이후 outcome은 미래정보라 제외한다. */
    knowledgeCutoff?: string;
  } = {},
): HistoricalOutcomeDistribution[] {
  const horizons = options.horizons ?? [1, 5, 10, 20];
  const dataMode = options.dataMode ?? "fixture";
  const series =
    options.series ?? (dataMode === "fixture" ? fixtureUsdKrwSeries() : []);
  if (!series.length) {
    return horizons.map((horizonBusinessDays) => ({
      horizonBusinessDays,
      sampleCount: 0,
      weightedSampleCount: 0,
      fxReturn: { p10: 0, p50: 0, p90: 0 },
      realizedVolatility: { beforeMedian: 0, afterMedian: 0, deltaMedian: 0 },
      maxAdverseExcursion: { p50: 0, p90: 0 },
      maxFavorableExcursion: { p50: 0, p90: 0 },
      confidence: 0,
      status: "missing",
      dataMode,
      limitations: [
        "해당 기간의 승인된 일별 시장 시계열이 연결되지 않아 결과분포를 계산하지 않았습니다.",
        "Base Graph 자체에는 event-study용 일별 USD/KRW 이력이 없습니다.",
      ],
    }));
  }
  return horizons.map((horizonBusinessDays) => {
    const samples = analogs
      .map((analog) => {
        const event = eventsById.get(analog.eventId);
        return event
          ? outcomeFor(
              event,
              analog,
              horizonBusinessDays,
              series,
              options.knowledgeCutoff,
            )
          : null;
      })
      .filter((sample): sample is EventOutcome => sample !== null);
    const returns = samples.map((sample) => sample.fxReturn);
    const before = samples.map((sample) => sample.beforeVol);
    const after = samples.map((sample) => sample.afterVol);
    const adverse = samples.map((sample) => Math.abs(sample.adverse));
    const favorable = samples.map((sample) => sample.favorable);
    const sampleCount = samples.length;
    const status =
      sampleCount === 0 ? ("missing" as const)
      : sampleCount < 3 ? ("low_sample" as const)
      : ("available" as const);
    const confidence =
      status === "available"
        ? Math.min(0.7, (samples.reduce((sum, sample) => sum + sample.weight, 0) / sampleCount) * 0.8)
        : status === "low_sample"
          ? 0.2
          : 0;
    return {
      horizonBusinessDays,
      sampleCount,
      weightedSampleCount: Number(
        samples.reduce((sum, sample) => sum + sample.weight, 0).toFixed(3),
      ),
      fxReturn: {
        p10: quantile(returns, 0.1),
        p50: quantile(returns, 0.5),
        p90: quantile(returns, 0.9),
      },
      realizedVolatility: {
        beforeMedian: median(before),
        afterMedian: median(after),
        deltaMedian: median(after.map((value, index) => value - before[index])),
      },
      maxAdverseExcursion: { p50: quantile(adverse, 0.5), p90: quantile(adverse, 0.9) },
      maxFavorableExcursion: {
        p50: quantile(favorable, 0.5),
        p90: quantile(favorable, 0.9),
      },
      confidence,
      status,
      dataMode,
      limitations: [
        ...(sampleCount < 3 ? ["표본 3건 미만으로 방향성 해석을 보류합니다."] : []),
        ...(dataMode === "fixture"
          ? ["시장 결과는 파이프라인 검증용 합성 USD/KRW fixture이며 실제 역사 성과가 아닙니다."]
          : []),
        "일별 종가 cut-off를 사용하며 장중 반응을 분리하지 못합니다.",
        "Demo 영업일 계산은 주말만 제외하며 한국·미국 공휴일 캘린더는 미연결입니다.",
        "Historical analog는 인과 선례가 아니며 동일 결과를 의미하지 않습니다.",
      ],
    };
  });
}
