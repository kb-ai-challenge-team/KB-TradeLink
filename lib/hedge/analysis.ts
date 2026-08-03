/**
 * Hedge Lab 분석 — 노출 → 분포 → 최적화 → 시나리오.
 *
 * 화면과 챗이 같은 함수를 쓴다. 두 곳이 다른 계산을 하면
 * "챗이 화면과 다른 숫자를 말하는" 문제가 반드시 생긴다.
 */
import { cached } from "@/lib/cache";
import { env } from "@/lib/env";
import { currencySpec, fxPair } from "@/lib/fx/currencies";
import type { DealTwin, Direction, Provenance } from "@/lib/models/deal-twin";
import { evaluateHedge, optimizeHedge, runStress, type HedgeInputs, type HedgeOutcome, type StressScenario } from "@/lib/quant/cvar";
import { buildExposure, type ExposureLedger } from "@/lib/quant/exposure";
import { simulatePaths } from "@/lib/quant/simulate";
import { getDailySeries, getSpot } from "@/lib/sources/fx";
import { FORECAST_COMPONENT_META } from "@/lib/tradegraph/forecast";
import { getForecast } from "@/lib/tradegraph/repository";
import type { ForecastDistribution, TradeGraphDataMode } from "@/lib/tradegraph/types";

/** ECOS 금리 연동 전 시연 캐리. 화면과 근거에 그대로 표시된다. */
export const DEMO_CARRY = -0.0041;
/** 헤지 비용률 (스프레드·수수료) — 설계 예시 */
export const DEMO_COST_RATE = 0.0031;

export interface ScenarioView extends HedgeOutcome {
  id: "unhedged" | "conservative" | "base" | "flexible";
  label: string;
  suitedFor: string;
  /** 이 비율이 어떻게 정해졌는가 — 랭킹처럼 선택 기준도 설명 가능해야 한다 */
  basis: string;
  /** 미헤지 대비 CVaR 개선액 */
  cvarImprovement: number;
  cvarImprovementPct: number;
}

export interface HedgeAnalysisResult {
  available: boolean;
  reason?: string;

  spot: number;
  forward: number;
  spotProvenance: Provenance;
  horizonDays: number;

  exposure: ExposureLedger;
  scenarios: ScenarioView[];
  /** 슬라이더용 21점 격자 */
  grid: { hedgeRatio: number; krwP05: number; krwP50: number; krwP95: number; cvarKrw: number; costKrw: number }[];
  stress: StressScenario[];
  /** 사용자가 지정한 비율의 결과 (슬라이더) */
  custom?: HedgeOutcome;

  simulation: {
    nSimulations: number;
    seed: number;
    blockSize: number;
    observations: number;
    volAnnualizedPct: number;
  };
  /** 화면에 반드시 노출할 가정 */
  assumptions: string[];
  /**
   * 기존 부트스트랩과 섞어 숨기지 않고 별도 overlay 로 표시한다.
   * 이 값은 헤지비율을 자동으로 바꾸지 않는다 — 판단 근거로만 노출된다.
   */
  tradeGraphContext: {
    eventId: string;
    asOf: string;
    updatedAt: string;
    dataMode: TradeGraphDataMode;
    status: "confirmed" | "conditional" | "abstained";
    abstainReason: string | null;
    forecast: { p10: number; p50: number; p90: number } | null;
    currentScore: number | null;
    severity: "low" | "watch" | "caution" | "critical";
    tail: "lower_receipt" | "upper_payment";
    evidenceIds: string[];
    /**
     * 앙상블 분포를 만든 성분과 가중치. 가중치 0 인 성분도 그대로 남긴다 —
     * "봤는데 안 썼다"와 "안 봤다"는 다르고, 심사에서 구분되어야 한다.
     * 분포를 조회하지 못하면 빈 배열이 아니라 null 이다(= 모른다).
     */
    components: ForecastComponentView[] | null;
  } | null;
  /** 4안이 서로 다른 비율을 갖는가 — 같으면 억지로 벌리지 않고 그대로 알린다 */
  scenariosDistinct: boolean;
}

/** 성분 막대 한 칸. weight 는 0~1. */
export interface ForecastComponentView {
  name: ForecastDistribution["components"][number]["name"];
  label: string;
  weight: number;
  confidence: number;
  /** 가중치가 이렇게 정해진 이유 — 특히 0 일 때 반드시 채운다. */
  note: string;
}

/**
 * 대안 라벨. 기준안의 근거 문구만 방향에 따라 달라진다 —
 * 수출자는 "받을 것이 확실한 만큼", 수입자는 "낼 것이 확실한 만큼" 헤지한다.
 */
function labelsFor(
  direction: Direction,
): Record<ScenarioView["id"], { label: string; suitedFor: string; basis: string }> {
  const certain = direction === "import" ? "지급이 확실한" : "수취가 확실한";
  return {
    unhedged: {
      label: "미헤지",
      suitedFor: "비교 기준",
      basis: "헤지하지 않은 경우",
    },
    conservative: {
      label: "보수안",
      suitedFor: "현금흐름 확실성이 최우선일 때",
      basis: "하방 위험을 가장 많이 줄이는 비율 (비용 미고려)",
    },
    base: {
      label: "기준안",
      suitedFor: "일반 운영",
      basis: `${certain} 부분까지만 헤지 — 초과 헤지 위험이 0인 최대 비율`,
    },
    flexible: {
      label: "유연안",
      suitedFor: "마진 여력이 있고 비용을 아끼고 싶을 때",
      basis: "기준안의 절반 — 비용을 줄이고 상방 여지를 남김",
    },
  };
}

export interface HedgeOptions {
  /** 분석 대상 거래. 캐시 키가 되므로 updatedAt 을 함께 넘긴다 */
  twin: DealTwin;
  updatedAt?: string;
  customRatio?: number;
  horizonDays?: number;
  now?: Date;
}

/**
 * 결제예정일까지의 일수를 헤지 기간으로 쓴다.
 * 고정 90일을 쓰면 결제일이 6개월 뒤인 거래도 90일 변동성으로 계산된다.
 */
function horizonOf(twin: DealTwin, now: Date, override?: number): number {
  if (override !== undefined) return override;
  const pay = twin.commercial.expectedPaymentDate;
  if (!pay) return 90;
  const days = Math.round((new Date(pay).getTime() - now.getTime()) / 86_400_000);
  return Number.isFinite(days) && days > 0 ? days : 90;
}

export async function analyzeHedge(options: HedgeOptions): Promise<HedgeAnalysisResult> {
  // seed 가 고정이므로 같은 입력이면 결과도 같다 — 짧게 캐시해도 안전하다.
  // ★ 캐시 키에 거래와 갱신시각이 들어간다. 없으면 A 거래 결과가 B 거래에 나온다.
  const key = `hedge:${options.twin.identity.dealId}:${options.updatedAt ?? "na"}:${options.customRatio ?? "none"}:${options.horizonDays ?? "auto"}`;
  return cached(key, 10_000, () => computeHedge(options));
}

/**
 * 거래에 붙어 있는 TradeGraph 스냅샷을 화면용으로 펴 준다.
 *
 * 스냅샷에는 판정 결과만 들어 있고 분포 성분은 없다. 성분은 저장소에서
 * 따로 읽는다. 읽지 못하면 빈 배열이 아니라 null 을 넣는다 —
 * "성분이 없다"와 "성분을 모른다"를 섞으면 화면이 거짓말을 한다.
 */
async function buildTradeGraphContext(
  twin: DealTwin,
): Promise<HedgeAnalysisResult["tradeGraphContext"]> {
  const snapshot = twin.tradeGraph;
  if (!snapshot) return null;

  let components: ForecastComponentView[] | null = null;
  try {
    const distribution = await getForecast(snapshot.eventId);
    if (distribution) components = toComponentViews(distribution);
  } catch {
    // 저장소를 못 읽어도 헤지 분석 자체는 계속되어야 한다. 성분만 "모름"으로 남긴다.
    components = null;
  }

  return {
    eventId: snapshot.eventId,
    asOf: snapshot.assessment.asOf,
    updatedAt: snapshot.updatedAt,
    dataMode: snapshot.dataMode,
    status: snapshot.assessment.status,
    abstainReason: snapshot.assessment.abstainReason ?? null,
    forecast: snapshot.assessment.forecast,
    currentScore: snapshot.assessment.risk.currentScore,
    severity: snapshot.assessment.risk.severity,
    tail: snapshot.assessment.risk.tail,
    evidenceIds: snapshot.assessment.evidenceIds,
    components,
  };
}

/** 가중치 큰 순으로 정렬하되 0 인 성분도 버리지 않는다. */
function toComponentViews(distribution: ForecastDistribution): ForecastComponentView[] {
  const views = distribution.components
    .map((component) => ({
      name: component.name,
      label: FORECAST_COMPONENT_META[component.name].label,
      weight: component.weight,
      confidence: component.confidence,
      note: FORECAST_COMPONENT_META[component.name].note,
    }))
    .sort((a, b) => b.weight - a.weight);

  /**
   * 유사사건 성분이 아예 없는 경우가 있다. ensembleForecast 는 유사도 임계치를
   * 넘는 후보가 하나도 없으면 곡선 자체를 만들지 않기 때문이다(hasEligibleAnalog).
   *
   * 그때 막대에서 조용히 사라지면 화면이 "유사사건을 고려한 적 없다"로 읽힌다.
   * 실제로는 후보를 찾아봤고 기준에 못 미쳐 못 들어온 것이다. 두 상태를 구분해
   * 표시한다. 분포 자체(해시 검증 아티팩트)는 건드리지 않는 표시 전용 행이다.
   */
  if (!views.some((view) => view.name === "analog")) {
    views.push({
      name: "analog",
      label: FORECAST_COMPONENT_META.analog.label,
      weight: 0,
      confidence: 0,
      note:
        "이 시점에는 유사도 임계치를 넘는 후보 사건이 없어 곡선이 생성되지 않았습니다. " +
        "후보가 있었더라도 분포 가중치는 0입니다 — gold set 측정에서 분포 기여가 " +
        "반증되었습니다(Pinball +33.5%). 구간 확대와 보류 판정에만 씁니다.",
    });
  }
  return views;
}

async function computeHedge(options: HedgeOptions): Promise<HedgeAnalysisResult> {
  const now = options.now ?? new Date();
  const twin = options.twin;
  const currency = twin.commercial.contractAmount.currency;
  const horizonDays = horizonOf(twin, now, options.horizonDays);
  const tradeGraphContext = await buildTradeGraphContext(twin);

  // 계약통화의 시계열을 읽는다. 원화·미지원 통화는 아래 blockedReason 이 잡는다.
  const pair = fxPair(currency);
  const [spot, series] = await Promise.all([getSpot(pair), getDailySeries(pair)]);
  const direction = twin.identity.direction;
  const exposure = buildExposure(twin.cashflows ?? [], currency, { now, direction });

  const base: Omit<HedgeAnalysisResult, "scenarios" | "grid" | "stress" | "simulation"> = {
    available: true,
    spot: spot.rate,
    forward: spot.rate * (1 + DEMO_CARRY),
    spotProvenance: spot.provenance,
    horizonDays,
    exposure,
    // TradeGraph 관련 가정은 화면에 표시하지 않기로 해서 넣지 않는다.
    // 컨텍스트 자체는 응답에 남아 있으므로 다시 표시하려면 여기서 되살리면 된다.
    assumptions: [],
    tradeGraphContext,
    scenariosDistinct: true,
  };

  // 통화별 사유를 구분한다. "분석 불가"만 띄우면 왜인지 알 수 없다.
  const blockedReason =
    currency === "KRW"
      ? "원화 거래라 환헤지 대상이 아닙니다."
      : !currencySpec(currency)
        ? `${currency}/KRW 는 환율 시계열을 확보할 수 없는 통화입니다. ` +
          "한국은행 ECOS 고시 대상 통화에 한해 지원됩니다."
        : (twin.cashflows ?? []).length === 0
          ? "결제예정일이 없어 캐시플로를 만들지 못했습니다. 거래 조건을 먼저 입력하세요."
          : exposure.netExposure <= 0
            ? direction === "import"
              ? "자연헤지 상계 후 순지급 노출이 없습니다. 추가 헤지가 필요하지 않습니다."
              : "자연헤지 상계 후 순노출이 없습니다. 추가 헤지가 필요하지 않습니다."
            : series.logReturns.length < 250
              ? `${currency}/KRW 시계열이 부족합니다 (관측 ${series.logReturns.length}일). ` +
                "pnpm run fx:backfill:ecos 를 실행하세요."
              : spot.rate <= 0
                ? "현재 환율을 읽지 못했습니다."
                : null;

  if (blockedReason) {
    return {
      ...base,
      available: false,
      reason: blockedReason,
      scenarios: [],
      grid: [],
      stress: [],
      simulation: {
        nSimulations: 0,
        seed: env.quant.seed,
        blockSize: env.quant.blockSize,
        observations: series.logReturns.length,
        volAnnualizedPct: 0,
      },
    };
  }

  const sim = simulatePaths(
    {
      spot: spot.rate,
      logReturns: series.logReturns,
      horizonDays,
      nSims: env.quant.nSimulations,
      blockSize: env.quant.blockSize,
      seed: env.quant.seed,
      ewmaLambda: env.quant.ewmaLambda,
    },
    [horizonDays],
  );

  const inputs: HedgeInputs = {
    terminalRates: sim.terminal,
    netExposure: exposure.netExposure,
    direction,
    spot: spot.rate,
    forward: base.forward,
    costRate: DEMO_COST_RATE,
    maturityMismatchDays: exposure.maturityMismatchDays,
    alpha: env.quant.cvarAlpha,
    lambdaCost: env.quant.lambdaCost,
    muLiquidity: env.quant.muLiquidity,
    nuMaturity: env.quant.nuMaturity,
  };

  const opt = optimizeHedge(inputs, env.quant.hedgeGridStep);
  const unhedgedCvar = opt.unhedged.cvarKrw;
  const labels = labelsFor(direction);

  const toView = (o: HedgeOutcome, id: ScenarioView["id"]): ScenarioView => ({
    ...o,
    id,
    label: labels[id].label,
    suitedFor: labels[id].suitedFor,
    basis: labels[id].basis,
    cvarImprovement: o.cvarKrw - unhedgedCvar,
    // 수입은 CVaR 이 음수(지급액의 음수)다. 분모에 부호를 그대로 두면
    // 개선인데 −%로 표시된다. 크기로 나눠 "얼마나 나아졌나"만 남긴다.
    cvarImprovementPct:
      unhedgedCvar !== 0 ? ((o.cvarKrw - unhedgedCvar) / Math.abs(unhedgedCvar)) * 100 : 0,
  });

  const scenarios = [
    toView(opt.unhedged, "unhedged"),
    toView(opt.conservative, "conservative"),
    toView(opt.base, "base"),
    toView(opt.flexible, "flexible"),
  ];

  const ratios = new Set(scenarios.map((s) => s.hedgeRatio));
  const scenariosDistinct = ratios.size === scenarios.length;

  return {
    ...base,
    scenarios,
    scenariosDistinct,
    grid: opt.grid.map((o) => ({
      hedgeRatio: o.hedgeRatio,
      krwP05: o.krwP05,
      krwP50: o.krwP50,
      krwP95: o.krwP95,
      cvarKrw: o.cvarKrw,
      costKrw: o.costKrw,
    })),
    stress: runStress(opt.base.hedgeRatio, inputs),
    custom:
      options.customRatio !== undefined
        ? evaluateHedge(Math.min(Math.max(options.customRatio, 0), 1), inputs)
        : undefined,
    simulation: {
      nSimulations: sim.nSims,
      seed: sim.seed,
      blockSize: env.quant.blockSize,
      observations: sim.observations,
      volAnnualizedPct: Math.round(sim.volAnnualized * 10000) / 100,
    },
    assumptions: [
      ...base.assumptions,
      `순노출 ${Math.round(exposure.netExposure).toLocaleString("en-US")} ${exposure.currency} ` +
        `(기대 ${direction === "import" ? "지급" : "수취"} ` +
        `${Math.round(direction === "import" ? exposure.grossPayable : exposure.grossReceivable).toLocaleString("en-US")} ` +
        `− 자연헤지 ${Math.round(exposure.naturalHedge).toLocaleString("en-US")}). ` +
        `기대 ${direction === "import" ? "지급" : "수취"}은 계약금액에 결제방식별 이행확률을 반영한 값입니다.`,
      `자연헤지 만기 불일치 ${Math.round(exposure.maturityMismatchDays)}일 — 완전 상계가 아니라 부분 상계로 처리`,
      `선도환율은 ECOS 금리 연동 전이라 시연 캐리 ${(DEMO_CARRY * 100).toFixed(2)}% 적용` +
        // 캐리는 양국 금리차에서 나온다. USD 기준값을 엔·위안에 그대로 쓰면 방향까지
        // 틀릴 수 있다 (엔은 금리가 낮아 원화 대비 선물 프리미엄이 붙는다).
        (currency === "USD"
          ? ""
          : ` — ${currency} 는 금리차가 달라 이 값이 실제 선도와 다를 수 있습니다`),
      `헤지비용률 ${(DEMO_COST_RATE * 100).toFixed(2)}% 는 설계 예시이며 실제 가격은 KB 외환 상담에서 확인`,
      `이동블록 부트스트랩 ${sim.nSims.toLocaleString("en-US")}회 · 난수 시드 ${sim.seed} (같은 입력이면 같은 결과)`,
      direction === "import"
        ? "환율 방향을 예측하지 않습니다. 목적은 원화 기준 지급 부담의 상방 변동 축소입니다."
        : "환율 방향을 예측하지 않습니다. 목적은 원화 기준 현금흐름의 하방 변동 축소입니다.",
    ],
  };
}
