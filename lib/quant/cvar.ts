/**
 * 헤지 비율 최적화 — CVaR 기반 다목적.
 * design/06-quant-spec §3
 *
 *   min_h  CVaR_α[L(h)] + λ·HedgeCost(h) + μ·LiquidityPenalty(h) + ν·MaturityMismatch(h)
 *   s.t.   0 ≤ h ≤ 1, 사용자 최대비용 제약
 *
 * cvxpy 대신 grid search 를 쓰는 이유: 1차원 문제이므로 21점 완전탐색이 전역최적을 준다.
 * 최적성은 동일하고 코드는 30줄이며, 각 후보의 값을 그대로 UI 에 보여줄 수 있다.
 *
 * ⚠️ 이 모듈은 환율 방향을 예측하지 않는다.
 *    목적은 원화 기준 미래 현금흐름의 하방 변동을 줄이는 것이다.
 *
 * ── 부호 규약 ────────────────────────────────────────────────────────────
 * 모든 원화 값은 **좋을수록 큰** 부호로 통일한다.
 *
 *   수출: V = +(헤지분×선도 + 미헤지분×만기환율) − 비용   … 원화 수취액
 *   수입: V = −(헤지분×선도 + 미헤지분×만기환율) − 비용   … 원화 지급액의 음수
 *
 * 수출은 환율 하락이, 수입은 환율 상승이 불리한데 부호를 뒤집어 두면 양쪽 다
 * "V 가 작을수록 나쁨"이 된다. 덕분에 정렬·CVaR·목적함수·격자탐색이 방향과
 * 무관하게 같은 코드를 탄다. 비용은 방향과 무관한 확정 지출이라 항상 뺀다.
 *
 * 화면에 수입 거래를 표시할 때는 부호를 되돌려 "지급액"으로 보여준다.
 */
import type { Direction } from "@/lib/models/deal-twin";

export interface HedgeInputs {
  /** 만기 시점 환율 분포 (오름차순 정렬된 시뮬레이션 결과) */
  terminalRates: Float64Array;
  /** 헤지 대상 순노출 (외화). 방향과 무관하게 항상 양수다. */
  netExposure: number;
  /** 거래 방향. 생략하면 수출로 본다 (기존 호출부 호환). */
  direction?: Direction;
  /** 현물환율 */
  spot: number;
  /** 선도환율 */
  forward: number;
  /** 헤지 비용률 (스프레드·수수료, 명목 대비) */
  costRate: number;
  /** 상계된 현금흐름의 만기 불일치 (일) */
  maturityMismatchDays: number;
  /** 목표 원화 값(부호 규약 적용). 미지정 시 현물 환산액을 목표로 둔다 */
  targetKrw?: number;
  /**
   * 실제 이행 시나리오.
   *
   * 헤지는 **예상** 노출에 대해 체결하는데 실제 금액이 줄면(일부 선적·미이행)
   * 헤지분이 과다해져 반대 포지션이 남는다.
   * 이 위험을 목적함수에 넣지 않으면 최적 비율이 항상 100%로 붙는다.
   *
   * 방향과 무관하게 구조가 같다 — 수출은 받을 돈이, 수입은 낼 돈이 함께 줄어든다.
   */
  fulfillmentScenarios?: { factor: number; probability: number }[];
  alpha?: number;
  lambdaCost?: number;
  muLiquidity?: number;
  nuMaturity?: number;
  /** over-hedge 위험 가중치 */
  xiOverHedge?: number;
}

export interface HedgeOutcome {
  hedgeRatio: number;
  hedgedNotional: number;
  openNotional: number;
  /** 원화 값 분위수 (부호 규약 — 수입은 지급액의 음수) */
  krwP05: number;
  krwP50: number;
  krwP95: number;
  krwMean: number;
  /** 최악 α% 시나리오의 평균 원화 값 (높을수록 안전) */
  cvarKrw: number;
  /** 목표 대비 부족액의 최악 α% 평균 (낮을수록 안전) */
  cvarShortfall: number;
  variance: number;
  costKrw: number;
  liquidityPenalty: number;
  maturityMismatchDays: number;
  /** 실제 금액이 예상보다 적을 때 초과 헤지분을 되사는 기대 손실 */
  overHedgeRisk: number;
  /** 최악 이행 시나리오에서의 초과 헤지 금액 */
  overHedgedNotional: number;
  /** 비용을 뺀 위험만의 합 — 보수안 선택 기준 */
  riskOnly: number;
  /** 목적함수 값 (낮을수록 좋음) */
  objective: number;
}

/**
 * 기본 이행 시나리오.
 * 대부분은 계약대로 이행되지만 일부 선적·미이행 가능성이 남는다.
 * 이 확률이 0 이면 최적 헤지비율은 항상 100% 가 된다.
 *
 * ⚠️ 수출·수입에 같은 값을 쓴다. 구조는 같지만 실제 확률은 다를 수 있다 —
 *    L/C 가 이미 개설된 수입 거래는 지급 확정성이 더 높아 이 가정이 보수적이다.
 *    방향별로 나눌 근거(실적 데이터)가 생기면 그때 분리한다.
 */
const DEFAULT_FULFILLMENT_SCENARIOS = [
  { factor: 1.0, probability: 0.9 },
  { factor: 0.7, probability: 0.1 },
];

function quantile(sorted: Float64Array | number[], q: number): number {
  const n = sorted.length;
  if (n === 0) return Number.NaN;
  const pos = (n - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return lo === hi ? sorted[lo] : sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

/**
 * 특정 헤지비율의 결과를 계산한다.
 *
 * 헤지분은 선도환율로 확정되고, 미헤지분만 만기 환율 분포에 노출된다.
 */
export function evaluateHedge(h: number, inputs: HedgeInputs): HedgeOutcome {
  const {
    terminalRates,
    netExposure,
    spot,
    forward,
    costRate,
    maturityMismatchDays,
    alpha = 0.05,
    lambdaCost = 1,
    muLiquidity = 0.5,
    nuMaturity = 0.3,
    xiOverHedge = 1,
    direction = "export",
    fulfillmentScenarios = DEFAULT_FULFILLMENT_SCENARIOS,
  } = inputs;

  // 부호 규약: 수출은 받는 돈(+), 수입은 내는 돈(−). 양쪽 다 "작을수록 나쁨"이 된다.
  const s = direction === "import" ? -1 : 1;

  const target = inputs.targetKrw ?? s * netExposure * spot;
  const hedged = netExposure * h;
  const open = netExposure - hedged;
  const costKrw = hedged * spot * costRate;

  // ── 분포는 **정상 이행** 기준으로 계산한다 ──────────────────────────────
  // 일부 선적 확률까지 한 분포에 섞으면 CVaR 하위 구간이 전부 "선적이 됐는가"로 채워져
  // 환위험 지표가 아니게 된다. 선적 위험은 아래 overHedgeRisk 로 따로 반영한다.
  const n = terminalRates.length;
  const krw = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    krw[i] = s * (hedged * forward + open * terminalRates[i]) - costKrw;
  }
  krw.sort();

  let sum = 0;
  for (let i = 0; i < n; i += 1) sum += krw[i];
  const mean = sum / n;

  let sq = 0;
  for (let i = 0; i < n; i += 1) sq += (krw[i] - mean) ** 2;
  const variance = sq / Math.max(1, n - 1);

  const tail = Math.max(1, Math.floor(n * alpha));
  let tailSum = 0;
  for (let i = 0; i < tail; i += 1) tailSum += krw[i];
  const cvarKrw = tailSum / tail;
  const cvarShortfall = Math.max(0, target - cvarKrw);

  // ── over-hedge 위험 ────────────────────────────────────────────────────
  // 실제 이행금액이 헤지금액보다 적으면 초과분을 만기 환율로 되사야 한다.
  // 기대 손실 = Σ 확률 × 초과분 × E|만기환율 − 선도환율|
  // 되사는 손실은 방향과 무관한 절대손실이라 부호 s 가 붙지 않는다.
  let meanAbsGap = 0;
  for (let i = 0; i < n; i += 1) meanAbsGap += Math.abs(terminalRates[i] - forward);
  meanAbsGap /= n;

  let overHedgeRisk = 0;
  let overHedgedNotional = 0;
  for (const scenario of fulfillmentScenarios) {
    const fulfilled = netExposure * scenario.factor;
    const excess = Math.max(0, hedged - fulfilled);
    if (excess <= 0) continue;
    overHedgeRisk += scenario.probability * excess * meanAbsGap;
    overHedgedNotional = Math.max(overHedgedNotional, excess);
  }

  // 유동성 부담: 증거금으로 묶이는 현금의 기회비용
  //   증거금률 10% × 조달금리 3% × 기간/365
  const marginRate = 0.1;
  const fundingRate = 0.03;
  const tenorYears = Math.max(maturityMismatchDays, 90) / 365;
  const liquidityPenalty = hedged * spot * marginRate * fundingRate * tenorYears;

  // 만기 불일치: 헤지 만기와 실제 현금흐름이 어긋난 기간만큼 롤오버 비용이 생긴다
  const maturityPenalty = (maturityMismatchDays / 365) * hedged * spot * fundingRate;

  // 순수 위험 (보수안 선택 기준) — 비용을 보지 않는다
  const riskOnly = cvarShortfall + xiOverHedge * overHedgeRisk;

  // ⚠️ 목적함수는 **기대손실 단위**로 맞춘다.
  //    CVaR 부족액은 최악 α 구간에서만 발생하는 값이고 비용은 확정 지출이다.
  //    둘을 1:1 로 더하면 꼬리 위험을 α 배만큼 과대평가해 최적 비율이 항상 100% 로 붙는다.
  const expectedShortfall = alpha * cvarShortfall;
  const objective =
    expectedShortfall +
    xiOverHedge * overHedgeRisk +
    lambdaCost * costKrw +
    muLiquidity * liquidityPenalty +
    nuMaturity * maturityPenalty;

  return {
    hedgeRatio: h,
    hedgedNotional: hedged,
    openNotional: open,
    krwP05: quantile(krw, 0.05),
    krwP50: quantile(krw, 0.5),
    krwP95: quantile(krw, 0.95),
    krwMean: mean,
    cvarKrw,
    cvarShortfall,
    variance,
    costKrw,
    liquidityPenalty,
    maturityMismatchDays,
    overHedgeRisk,
    overHedgedNotional,
    riskOnly,
    objective,
  };
}

export interface OptimizeResult {
  /** 21점 격자 전체 — UI 의 슬라이더·곡선에 쓴다 */
  grid: HedgeOutcome[];
  unhedged: HedgeOutcome;
  /** CVaR 최소화 (비용 무시) */
  conservative: HedgeOutcome;
  /** 목적함수 최소화 */
  base: HedgeOutcome;
  /** 비용 제약 하 CVaR 최소화 */
  flexible: HedgeOutcome;
}

/**
 * 격자 탐색과 시나리오 선택.
 *
 * ⚠️ 설계 노트 — 왜 목적함수 최소화로 기준안을 고르지 않는가
 *
 * 원화 수취액은 헤지비율 h 에 대해 **선형**이다(헤지분은 선도가, 미헤지분은 만기 환율).
 * 따라서 CVaR 도 비용도 h 의 선형함수이고, 선형계획의 해는 항상 코너(0% 또는 100%)다.
 * λ·μ·ν 를 어떻게 잡아도 두 코너 사이를 오갈 뿐 내부해가 안정적으로 나오지 않는다.
 * (실제로 λ=1 이면 100%, 기대손실 단위로 맞추면 0% 로 튀었다.)
 *
 * 내부해를 만드는 유일한 비선형 항은 over-hedge 위험이다 —
 * 실제 수취가 예상보다 적으면 초과 헤지분을 되사야 하므로, 확실한 수취분을 넘어서면
 * 위험이 다시 증가한다. 이건 실무 원칙과도 일치한다: **확실한 만큼만 헤지한다.**
 *
 * 그래서 가중치를 튜닝하는 대신 설명 가능한 기준으로 고른다.
 * 목적함수 값은 격자의 모든 점에 대해 계산되어 UI 에 그대로 노출된다.
 */
export function optimizeHedge(inputs: HedgeInputs, step = 0.05): OptimizeResult {
  const grid: HedgeOutcome[] = [];
  for (let h = 0; h <= 1.0001; h += step) {
    grid.push(evaluateHedge(Math.min(1, Math.round(h * 1000) / 1000), inputs));
  }

  const unhedged = grid[0];

  // 보수안: 순수 위험(하방 + over-hedge) 최소화. 비용을 보지 않는다.
  const conservative = grid.reduce((best, o) => (o.riskOnly < best.riskOnly ? o : best));

  // 기준안: over-hedge 위험이 0 인 최대 헤지비율
  //         = 수취가 확실한 부분까지만 헤지한다
  const safe = grid.filter((o) => o.overHedgeRisk === 0);
  const base = safe.length ? safe[safe.length - 1] : grid[0];

  // 유연안: 기준안의 절반 — 비용을 아끼고 상방 여지를 남긴다
  const halfRatio = base.hedgeRatio / 2;
  const flexible = grid.reduce((best, o) =>
    Math.abs(o.hedgeRatio - halfRatio) < Math.abs(best.hedgeRatio - halfRatio) ? o : best,
  );

  return { grid, unhedged, conservative, base, flexible };
}

export interface StressScenario {
  id: string;
  label: string;
  description: string;
  /** 해당 시나리오에서의 원화 수취액 */
  krw: number;
  /** 미헤지 대비 차이 */
  deltaVsUnhedged: number;
}

/**
 * 결정적 스트레스 시나리오.
 * 부트스트랩 분포와 별개로 "이런 일이 나면 얼마인가"를 직접 보여준다.
 */
export function runStress(
  h: number,
  inputs: HedgeInputs,
): StressScenario[] {
  const { netExposure, spot, forward, costRate, direction = "export" } = inputs;
  const s = direction === "import" ? -1 : 1;
  const hedged = netExposure * h;
  const open = netExposure - hedged;
  const cost = hedged * spot * costRate;

  const at = (rate: number) => s * (hedged * forward + open * rate) - cost;
  const unhedgedAt = (rate: number) => s * netExposure * rate;

  /**
   * 불리한 쪽으로 3단계, 유리한 쪽으로 1단계(헤지 기회비용)를 본다.
   * 불리한 방향은 거래 방향에 따라 반대다 — 수출은 하락, 수입은 상승.
   * 수출 기준 충격만 보여주면 수입자는 자기 위험이 없는 표를 보게 된다.
   */
  const adverse = direction === "import" ? 1 : -1;
  const move = (pct: number) => {
    const signed = adverse * pct;
    return {
      id: `fx_${signed > 0 ? "+" : "-"}${pct}`,
      label: `환율 ${signed > 0 ? "+" : "-"}${pct}%`,
      rate: spot * (1 + signed / 100),
    };
  };
  const opposite = -adverse;
  const shocks: { id: string; label: string; description: string; rate: number }[] = [
    { ...move(3), description: `만기 환율이 현재 대비 3% ${adverse > 0 ? "상승" : "하락"}` },
    { ...move(5), description: `만기 환율이 현재 대비 5% ${adverse > 0 ? "상승" : "하락"}` },
    { ...move(10), description: `만기 환율이 현재 대비 10% ${adverse > 0 ? "상승" : "하락"}` },
    {
      id: `fx_${opposite > 0 ? "+" : "-"}5`,
      label: `환율 ${opposite > 0 ? "+" : "-"}5%`,
      description: `만기 환율이 현재 대비 5% ${opposite > 0 ? "상승" : "하락"} (헤지 기회비용)`,
      rate: spot * (1 + (opposite * 5) / 100),
    },
  ];

  const scenarios: StressScenario[] = shocks.map((s) => ({
    id: s.id,
    label: s.label,
    description: s.description,
    krw: at(s.rate),
    deltaVsUnhedged: at(s.rate) - unhedgedAt(s.rate),
  }));

  // 일부 선적: 실제 금액이 70%로 줄면 헤지분이 과다해져 반대 포지션이 남는다.
  // 되사는 손실(overHedged 항)은 방향과 무관한 절대손실이라 부호를 붙이지 않는다.
  const partialRate = spot * (1 + (adverse * -3) / 100);
  const partialAmount = netExposure * 0.7;
  const overHedged = Math.max(0, hedged - partialAmount);
  const partialKrw =
    s *
      (Math.min(hedged, partialAmount) * forward +
        Math.max(0, partialAmount - hedged) * partialRate) -
    cost -
    overHedged * Math.abs(partialRate - forward);
  scenarios.push({
    id: "partial_shipment",
    label: "일부 선적 (70%)",
    description: "실제 금액이 줄어 헤지분이 과다해지는 경우 (over-hedge)",
    krw: partialKrw,
    deltaVsUnhedged: partialKrw - s * partialAmount * partialRate,
  });

  return scenarios;
}
