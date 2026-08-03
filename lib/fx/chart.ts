/**
 * FxChart 가 그리는 데이터. 서버에서 만들어 props 로 내려보낸다.
 *
 * 관측 구간은 적재된 일별 시계열, 현재가는 ECOS 공식고시(없으면 적재분),
 * 예측 구간은 부트스트랩 분위수다.
 * 어느 쪽도 하드코딩이 아니며, 각각 Provenance 를 들고 다닌다.
 */
import { env } from "@/lib/env";
import { isOfficialSource } from "@/lib/evidence/source-labels";
import type { Provenance } from "@/lib/models/deal-twin";
import { simulatePaths } from "@/lib/quant/simulate";
import { getEcosHistory } from "@/lib/sources/ecos";
import { getDailySeries, getSpot } from "@/lib/sources/fx";
import { currencySpec, evidenceCurrency, fxPair, type CurrencySpec } from "./currencies";

export interface FxPoint {
  date: string;
  rate: number;
}

export interface FxForecastPoint {
  day: number;
  date: string;
  p05: number;
  p50: number;
  p95: number;
}

export interface FxChartData {
  pair: string;
  /** ISO 4217 계약통화. 화면의 통화 선택기가 이 키로 고른다 */
  currency: string;
  /** 사람이 읽는 통화 이름 — "일본 엔" */
  currencyLabel: string;
  /**
   * 고시 단위. 엔·동·루피아는 100단위로 고시된다.
   * 축과 현재가 옆에 반드시 붙인다 — 없으면 엔 환율이 9.27원으로 읽힌다.
   */
  unitLabel: string;
  /**
   * 예측 구간을 그리지 못한 이유. null 이면 정상적으로 그렸다는 뜻이다.
   * 빈 예측을 이유 없이 두면 화면이 "예측이 없는 통화"인지 "계산에 실패한 통화"인지 말하지 못한다.
   */
  forecastOmitted: string | null;
  spot: number;
  /** 직전 관측 대비 변화 */
  change: { absolute: number; percent: number; direction: "up" | "down" | "flat" } | null;
  history: FxPoint[];
  forecast: FxForecastPoint[];
  horizonDays: number;
  volAnnualized: number;
  nSimulations: number;
  seed: number;
  observations: number;
  spotProvenance: Provenance;
  seriesProvenance: Provenance;
  /** 시뮬레이션 자체의 근거 — Evidence Drawer 에서 수식으로 렌더 */
  simulation: {
    method: string;
    formula: string;
    inputs: Record<string, number>;
  } | null;
  /** 실데이터가 없어 그릴 수 없는 상태 */
  unavailable: boolean;
}

function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * 통화 1개의 환율 차트 데이터.
 *
 * ⚠️ **표시는 고시 단위, 계산은 원/1단위.**
 * `fx_rates` 는 원/1통화단위로 정규화해 적재하지만(엔 9.0213), 화면은 고시 단위로
 * 읽어야 한다(902.13원/100엔). 그래서 DB 에서 읽은 값에 `perUnits` 를 곱해 내보낸다.
 * 곱셈을 빠뜨리면 엔 환율이 9.02원으로 표시되고, 두 번 곱하면 90,213원이 된다.
 *
 * 로그수익률은 배율에 불변이라 시뮬레이션은 어느 축에서 돌려도 같다 —
 * 표시 단위 현재가를 넣어 분위수가 곧바로 표시 단위로 나오게 한다.
 *
 * 실패하면 예외를 던지지 않고 `unavailable` 로 표시한다 —
 * 통화 하나가 죽어도 나머지 탭은 그려져야 한다.
 *
 * @param historyDays 화면에 표시할 과거 일수 (시뮬레이션은 전체 시계열을 쓴다)
 * @param horizonDays 예측 구간 — 기본 90일(데모 거래의 Usance 만기)
 */
export async function getCurrencyChartData(
  spec: CurrencySpec,
  historyDays = 90,
  horizonDays = 90,
): Promise<FxChartData> {
  const pair = fxPair(spec.code);
  const [spot, series] = await Promise.all([getSpot(pair), getDailySeries(pair)]);

  /** 원/1단위 → 고시 단위 */
  const toDisplay = (rate: number) => rate * spec.perUnits;
  const spotDisplay = toDisplay(spot.rate);

  const history = series.dates
    .map((date, i) => ({ date, rate: toDisplay(series.rates[i]) }))
    .slice(-historyDays);

  /**
   * 전일 대비는 **반드시 같은 소스 안에서** 계산한다.
   *
   * spot 이 ECOS 공식고시인데 비교 대상이 DB(토스) 적재분이면, 두 기관의 값 차이가
   * '전일 변동'으로 둔갑한다. 실제로 ECOS 1450.1 vs 토스 1449.6 이라
   * 진짜 변동 -16.10원(-1.10%)이 화면에는 +0.50원(+0.03%)으로 표시됐다.
   */
  const officialSpot = isOfficialSource(spot.provenance.sourceId);
  // ECOS 고시는 이미 고시 단위다 — 여기에 perUnits 를 다시 곱하면 안 된다
  const officialHistory = officialSpot ? await getEcosHistory(62, 31, spec.ecosItemCode) : null;
  const baseline = officialHistory?.at(-2)?.rate ?? history.at(-1)?.rate ?? null;

  const change =
    baseline && baseline > 0 && spotDisplay > 0
      ? {
          absolute: spotDisplay - baseline,
          percent: ((spotDisplay - baseline) / baseline) * 100,
          direction:
            spotDisplay > baseline ? ("up" as const)
            : spotDisplay < baseline ? ("down" as const)
            : ("flat" as const),
        }
      : null;

  const canSimulate = series.logReturns.length >= 250 && spotDisplay > 0;

  const sim = canSimulate
    ? simulatePaths({
        spot: spotDisplay,
        logReturns: series.logReturns,
        horizonDays,
        nSims: env.quant.nSimulations,
        blockSize: env.quant.blockSize,
        seed: env.quant.seed,
        ewmaLambda: env.quant.ewmaLambda,
      })
    : null;

  // 예측 구간의 시작점은 관측 시계열의 마지막 날짜다 (spot 의 공표일이 아니라)
  const anchorDate = history.at(-1)?.date ?? new Date().toISOString().slice(0, 10);

  const forecast: FxForecastPoint[] =
    sim?.quantilesByDay.map((q) => ({
      day: q.day,
      date: addDays(anchorDate, q.day),
      p05: q.p05,
      p50: q.p50,
      p95: q.p95,
    })) ?? [];

  return {
    pair: spot.pair,
    currency: spec.code,
    currencyLabel: spec.label,
    unitLabel: spec.unitLabel,
    forecastOmitted: sim
      ? null
      : `${spec.label} 관측치가 ${series.logReturns.length}건(250건 미만)이라 ` +
        "시나리오 범위를 계산하지 않았습니다.",
    spot: spotDisplay,
    change,
    history,
    forecast,
    horizonDays,
    volAnnualized: sim?.volAnnualized ?? 0,
    nSimulations: sim?.nSims ?? 0,
    seed: sim?.seed ?? env.quant.seed,
    observations: series.logReturns.length,
    spotProvenance: spot.provenance,
    seriesProvenance: series.provenance,
    simulation: sim
      ? {
          // 이 페이로드는 브라우저까지 내려간다 — 근거 카드와 같은 표현을 쓴다.
          method: "이동블록 부트스트랩 + EWMA 변동성 스케일링",
          formula:
            `만기환율 = 현재환율 × exp(일별 로그수익률의 합 × 변동성 스케일), ` +
            `일별 로그수익률은 연속 ${env.quant.blockSize}일 구간 재샘플링, ` +
            "변동성 스케일 = 최근 변동성(EWMA, λ=0.94) ÷ 전체 표본 변동성",
          inputs: {
            spot: spotDisplay,
            observations: sim.observations,
            horizonDays,
            nSimulations: sim.nSims,
            blockSize: env.quant.blockSize,
            seed: sim.seed,
            volScale: Number(sim.volScale.toFixed(4)),
            volAnnualizedPct: Number((sim.volAnnualized * 100).toFixed(2)),
          },
        }
      : null,
    unavailable: history.length === 0 || spotDisplay <= 0,
  };
}

/**
 * 거래 화면이 쓰는 진입점. 계약통화를 주면 그 통화의 차트를 만든다.
 *
 * 원화 거래·ECOS 고시 밖 통화는 `evidenceCurrency()` 가 USD 로 내린다 —
 * 이 화면은 '시장 기준값'을 보여주는 자리라 빈 카드보다 낫다.
 */
export async function getFxChartData(
  currency = "USD",
  historyDays = 90,
  horizonDays = 90,
): Promise<FxChartData> {
  const spec = currencySpec(evidenceCurrency(currency));
  // evidenceCurrency 가 USD 로 보정하므로 여기서 null 이 나올 수 없다
  return getCurrencyChartData(spec!, historyDays, horizonDays);
}

