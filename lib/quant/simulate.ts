/**
 * 환율 분포 시뮬레이션 — 이동블록 부트스트랩 + EWMA 변동성 스케일링.
 * design/06-quant-spec.md §2
 *
 * TFT/PatchTST 대신 부트스트랩을 쓰는 이유:
 *  - 목적은 "예측"이 아니라 의사결정용 구간 생성이다.
 *  - 실측 수익률 재샘플링은 모수 가정이 없고 fat tail 을 그대로 보존한다.
 *  - 과거 데이터로 coverage 를 직접 backtest 할 수 있다 (검증 가능한 범위에서만 쓴다).
 *
 * 재현성: seed 고정. 같은 입력 → 같은 출력. 발표 때마다 숫자가 바뀌면 안 된다.
 */

/** mulberry32 — 작고 결정적인 PRNG. Math.random() 은 seed 를 못 준다. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function sampleStdev(values: number[]): number {
  if (values.length < 2) return 0;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance =
    values.reduce((a, b) => a + (b - mean) ** 2, 0) / (values.length - 1);
  return Math.sqrt(variance);
}

/**
 * EWMA 변동성 (RiskMetrics λ=0.94).
 * 최근 국면의 변동성을 장기 평균 대비 비율로 환산해 부트스트랩 수익률을 스케일링한다.
 */
export function ewmaVolatility(logReturns: number[], lambda = 0.94): number {
  if (logReturns.length === 0) return 0;
  let sigma2 = logReturns.slice(0, Math.min(30, logReturns.length))
    .reduce((a, b) => a + b * b, 0) / Math.min(30, logReturns.length);
  for (const r of logReturns) sigma2 = lambda * sigma2 + (1 - lambda) * r * r;
  return Math.sqrt(sigma2);
}

/** 정렬된 배열에서 선형보간 분위수 */
export function quantileSorted(sorted: Float64Array | number[], q: number): number {
  const n = sorted.length;
  if (n === 0) return Number.NaN;
  if (n === 1) return sorted[0];
  const pos = (n - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

export interface SimulateOptions {
  spot: number;
  logReturns: number[];
  horizonDays: number;
  nSims?: number;
  blockSize?: number;
  seed?: number;
  ewmaLambda?: number;
  /** 스트레스 시나리오용 변동성 배율 */
  volMultiplier?: number;
}

export interface SimulationResult {
  /** 만기 시점 환율 분포 (오름차순 정렬) — CVaR 계산 입력 */
  terminal: Float64Array;
  /** 요청한 날짜별 분위수 */
  quantilesByDay: DayQuantile[];
  horizonDays: number;
  nSims: number;
  seed: number;
  /** 연율 변동성 (EWMA 기준, 스케일 적용 후) */
  volAnnualized: number;
  /** 최근 변동성 / 장기 변동성 */
  volScale: number;
  observations: number;
}

export interface DayQuantile {
  day: number;
  p05: number;
  p25: number;
  p50: number;
  p75: number;
  p95: number;
}

const DEFAULTS = {
  nSims: 20_000,
  blockSize: 10,
  seed: 20260803,
  ewmaLambda: 0.94,
  volMultiplier: 1,
};

/**
 * 이동블록 부트스트랩.
 *
 * blockSize=10 인 이유: iid 재샘플링은 변동성 군집(volatility clustering)을 깨뜨려
 * tail 을 과소평가한다. 연속 블록을 뽑아 자기상관 구조를 보존한다.
 *
 * @param sampleDays 분위수를 계산할 날짜. 미지정 시 전 구간(느림) 대신 균등 샘플링.
 */
export function simulatePaths(
  options: SimulateOptions,
  sampleDays?: number[],
): SimulationResult {
  const {
    spot,
    logReturns,
    horizonDays,
    nSims = DEFAULTS.nSims,
    blockSize = DEFAULTS.blockSize,
    seed = DEFAULTS.seed,
    ewmaLambda = DEFAULTS.ewmaLambda,
    volMultiplier = DEFAULTS.volMultiplier,
  } = options;

  if (logReturns.length < 30 || horizonDays < 1 || spot <= 0) {
    return {
      terminal: new Float64Array(0),
      quantilesByDay: [],
      horizonDays,
      nSims: 0,
      seed,
      volAnnualized: 0,
      volScale: 1,
      observations: logReturns.length,
    };
  }

  const longRunSd = sampleStdev(logReturns);
  const recentSd = ewmaVolatility(logReturns, ewmaLambda);
  const volScale = (longRunSd > 0 ? recentSd / longRunSd : 1) * volMultiplier;

  const days = (sampleDays ?? defaultSampleDays(horizonDays))
    .filter((d) => d >= 1 && d <= horizonDays)
    .sort((a, b) => a - b);
  const dayIndex = new Map(days.map((d, i) => [d, i]));

  // 관측 대상 날짜만 저장한다 (전체 경로 행렬은 메모리 낭비)
  const samples: Float64Array[] = days.map(() => new Float64Array(nSims));
  const terminal = new Float64Array(nSims);

  const rng = mulberry32(seed);
  const maxStart = logReturns.length - blockSize;

  for (let s = 0; s < nSims; s += 1) {
    let level = Math.log(spot);
    let blockPos = blockSize; // 첫 스텝에서 새 블록을 뽑도록
    let blockStart = 0;

    for (let d = 1; d <= horizonDays; d += 1) {
      if (blockPos >= blockSize) {
        blockStart = Math.floor(rng() * (maxStart + 1));
        blockPos = 0;
      }
      level += logReturns[blockStart + blockPos] * volScale;
      blockPos += 1;

      const idx = dayIndex.get(d);
      if (idx !== undefined) samples[idx][s] = Math.exp(level);
    }
    terminal[s] = Math.exp(level);
  }

  for (const arr of samples) arr.sort();
  terminal.sort();

  return {
    terminal,
    quantilesByDay: days.map((day, i) => ({
      day,
      p05: quantileSorted(samples[i], 0.05),
      p25: quantileSorted(samples[i], 0.25),
      p50: quantileSorted(samples[i], 0.5),
      p75: quantileSorted(samples[i], 0.75),
      p95: quantileSorted(samples[i], 0.95),
    })),
    horizonDays,
    nSims,
    seed,
    volAnnualized: recentSd * Math.sqrt(252) * volMultiplier,
    volScale,
    observations: logReturns.length,
  };
}

/** 차트용으로 충분한 해상도 — 균등 간격 + 마지막 날 보장 */
function defaultSampleDays(horizonDays: number, points = 24): number[] {
  const step = Math.max(1, Math.round(horizonDays / points));
  const days: number[] = [];
  for (let d = step; d < horizonDays; d += step) days.push(d);
  days.push(horizonDays);
  return days;
}
