/**
 * 카테고리별 시뮬레이션 어댑터.
 * 설계 §6 — 적격 후보마다 "이 상품을 쓰면 결과가 얼마나 달라지는가"를 계산한다.
 *
 * ⚠️ 카테고리마다 효익의 단위가 다르다. CVaR 감소액(원)·금리 감면(bp)·자금 공백 해소(일)를
 *    하나의 스칼라로 합치지 않는다. `trade_finance`·`policy_fund` 는 CVaR 이 항상 null 이다 —
 *    억지로 채우면 리드 에이전트가 단위가 다른 값을 비교하게 된다.
 *
 * ⚠️ 입력이 없으면 unavailable 로 남긴다. 0 을 넣지 않는다 — 0 은 "위험 감소 없음"이 되어
 *    그 상품이 순위에서 부당하게 밀린다 (`lib/risk/agents/analyst.ts:61` 의 pack.unavailable 교훈).
 *
 * ⚠️ 아래 가정 상수는 전부 원문에서 확인된 값이 아니다. 코드에 명명된 상수로 박아두고
 *    `assumptions` 에 그대로 노출한다 — 화면과 감사에서 "가정임"이 드러나야 한다.
 */
import { evaluateHedge, type HedgeInputs } from "@/lib/quant/cvar";
import { simulatePaths } from "@/lib/quant/simulate";
import type { SimContext, SimOutcome } from "./types";

// ── fx_hedge / fx_loan ──────────────────────────────────────────────────────
/** 헤지 비율 가정 — 전액 헤지 기준으로 CVaR 개선폭을 보여준다. 실제 최적비율은 Hedge Lab 이 따로 계산한다. */
const ASSUMED_FULL_HEDGE_RATIO = 1.0;
/** 헤지 비용률 — lib/hedge/analysis.ts 의 DEMO_COST_RATE 와 같은 시연 가정값 (스프레드·수수료) */
const ASSUMED_HEDGE_COST_RATE = 0.0031;
/** 선도환율 캐리 — ECOS 금리 연동 전 시연 가정값. lib/hedge/analysis.ts 의 DEMO_CARRY 와 동일 */
const ASSUMED_FORWARD_CARRY = -0.0041;

// ── insurance / guarantee ───────────────────────────────────────────────────
/** 부보율 — 원문에 수치가 없어 쓰는 설계 예시값 */
const ASSUMED_COVERAGE_RATIO = 0.9;
/** 무보험 시 최악 손실률 — 확률분포가 아니라 결정적 상한. 원문에 없는 설계 예시값 */
const ASSUMED_WORST_CASE_LOSS_FRACTION = 0.3;

// ── trade_finance ────────────────────────────────────────────────────────────
/** 무역금융 이용 시 조달금리 차 — 원문에 없는 설계 예시값 (연 3.0%p) */
const ASSUMED_TRADE_FINANCE_RATE_SPREAD = 0.03;

// ── policy_fund ──────────────────────────────────────────────────────────────
/** 정책자금 금리 감면 — 원문에 없는 설계 예시값 (연 1.5%p) */
const ASSUMED_POLICY_FUND_RATE_DISCOUNT = 0.015;

export interface SimProduct {
  productId: string;
  category: string;
}

export function simulateForProduct(product: SimProduct, ctx: SimContext): SimOutcome {
  switch (product.category) {
    case "fx_hedge":
    case "fx_loan":
      return simulateFx(product.productId, ctx);
    case "insurance":
    case "guarantee":
      return simulateCoverage(product.productId, ctx);
    case "trade_finance":
      return simulateTradeFinance(product.productId, ctx);
    case "policy_fund":
      return simulatePolicyFund(product.productId, ctx);
    default:
      return unavailable(
        product.productId,
        ctx.horizonDays,
        `알 수 없는 카테고리(${product.category})라 시뮬레이션 방식이 정의되지 않았습니다.`,
      );
  }
}

function unavailable(productId: string, horizonDays: number, reason: string): SimOutcome {
  return {
    productId,
    baselineCVaR: null,
    withProductCVaR: null,
    deltaCVaR: null,
    costEstimate: null,
    netBenefit: null,
    horizonDays,
    assumptions: [],
    unavailable: true,
    unavailableReason: reason,
    unit: null,
    cvarBasis: null,
  };
}

/**
 * fx_hedge · fx_loan — 전액 헤지(h=1.0) 가정 시 CVaR 이 미헤지(h=0) 대비 얼마나 개선되는가.
 * `evaluateHedge` 의 cvarKrw 는 "높을수록 안전"이므로 delta = withProduct − baseline 이 양수면 개선이다.
 */
function simulateFx(productId: string, ctx: SimContext): SimOutcome {
  const { facts, logReturns, spot, horizonDays } = ctx;

  if (facts.currency === "KRW" || facts.netExposureUsd <= 0) {
    return unavailable(productId, horizonDays, "환노출 없음 — 원화 거래이거나 순노출이 0입니다.");
  }
  if (!logReturns || logReturns.length < 30 || !spot || spot <= 0) {
    return unavailable(
      productId,
      horizonDays,
      "환율 시계열 또는 현재 환율을 확보하지 못해 시뮬레이션할 수 없습니다.",
    );
  }

  const sim = simulatePaths({ spot, logReturns, horizonDays }, [horizonDays]);
  if (sim.terminal.length === 0) {
    return unavailable(
      productId,
      horizonDays,
      "환율 시뮬레이션 결과가 비어 있습니다 (관측치 부족 등).",
    );
  }

  const inputs: HedgeInputs = {
    terminalRates: sim.terminal,
    netExposure: facts.netExposureUsd,
    direction: facts.direction,
    spot,
    forward: spot * (1 + ASSUMED_FORWARD_CARRY),
    costRate: ASSUMED_HEDGE_COST_RATE,
    maturityMismatchDays: 0,
  };

  const baseline = evaluateHedge(0, inputs);
  const withProduct = evaluateHedge(ASSUMED_FULL_HEDGE_RATIO, inputs);
  const deltaCVaR = withProduct.cvarKrw - baseline.cvarKrw;

  return {
    productId,
    baselineCVaR: baseline.cvarKrw,
    withProductCVaR: withProduct.cvarKrw,
    // costKrw 는 evaluateHedge 내부의 원화 손익 계산에 이미 반영되어 있다 — 이중으로 빼지 않는다.
    deltaCVaR,
    costEstimate: withProduct.costKrw,
    netBenefit: deltaCVaR,
    horizonDays,
    assumptions: [
      `가정: 헤지비율 ${(ASSUMED_FULL_HEDGE_RATIO * 100).toFixed(0)}% (전액 헤지 — 설계 예시값)`,
      `가정: 헤지비용률 연 ${(ASSUMED_HEDGE_COST_RATE * 100).toFixed(2)}% (설계 예시값)`,
      `가정: 선도환율 캐리 ${(ASSUMED_FORWARD_CARRY * 100).toFixed(2)}% (ECOS 금리 연동 전 시연값)`,
      `이동블록 부트스트랩 ${sim.nSims.toLocaleString("en-US")}회 · 시드 ${sim.seed} (같은 입력이면 같은 결과)`,
    ],
    unavailable: false,
    unavailableReason: null,
    // evaluateHedge 는 spot 을 곱해 원화로 값을 계산한다 (lib/quant/cvar.ts 부호 규약).
    unit: "KRW",
    cvarBasis: "bootstrap",
  };
}

/**
 * insurance · guarantee — 부보율을 손실 상한에 캡으로 적용.
 *
 * 실제 채무불이행·정치적 위험 확률분포는 이 저장소에 없다 (부트스트랩은 환율 전용이다).
 * 그래서 분위수 기반 CVaR 이 아니라, 결정적 "최악 손실 상한"에 부보율을 곱해 캡을 씌우는
 * 단순화된 비교를 쓴다. 두 상수 모두 원문 확인값이 아니라 설계 예시값이다.
 */
function simulateCoverage(productId: string, ctx: SimContext): SimOutcome {
  const { facts, horizonDays } = ctx;

  if (facts.netExposureUsd <= 0) {
    return unavailable(
      productId,
      horizonDays,
      "환노출(순노출)이 없어 부보 효과를 계산할 수 없습니다.",
    );
  }

  const worstCaseLoss = facts.netExposureUsd * ASSUMED_WORST_CASE_LOSS_FRACTION;
  const baselineCVaR = -worstCaseLoss;
  const withProductCVaR = -worstCaseLoss * (1 - ASSUMED_COVERAGE_RATIO);
  const deltaCVaR = withProductCVaR - baselineCVaR;

  return {
    productId,
    baselineCVaR,
    withProductCVaR,
    deltaCVaR,
    // 보험료율은 원문 확인 전이라 추정하지 않는다 — 모르는 값을 숫자로 지어내지 않는다.
    costEstimate: null,
    netBenefit: deltaCVaR,
    horizonDays,
    assumptions: [
      `가정: 부보율 ${(ASSUMED_COVERAGE_RATIO * 100).toFixed(0)}% (원문에 수치가 없어 쓴 설계 예시값)`,
      `가정: 무보험 시 최악 손실률 ${(ASSUMED_WORST_CASE_LOSS_FRACTION * 100).toFixed(0)}% ` +
        "(확률분포가 아니라 결정적 상한 — 설계 예시값)",
      "이 수치는 분위수 기반 CVaR 이 아니라 부보율을 적용한 결정적 손실 상한 비교입니다.",
      `단위: 계약통화(${facts.currency}) 기준 금액 — fx_hedge·fx_loan 의 CVaR(KRW)과 직접 비교할 수 없습니다.`,
    ],
    unavailable: false,
    unavailableReason: null,
    unit: facts.currency,
    cvarBasis: "deterministic_cap",
  };
}

/**
 * trade_finance — 자금 공백 일수 × 조달금리 차 (결정적).
 * CVaR 은 null 이다. 단위(일 × 금리)가 fx 계열의 CVaR(원)과 다르다.
 */
function simulateTradeFinance(productId: string, ctx: SimContext): SimOutcome {
  const { facts, horizonDays } = ctx;

  if (facts.fundingGapDays <= 0) {
    return unavailable(
      productId,
      horizonDays,
      "자금 공백 없음 — 선적일과 결제예정일 사이 공백이 없습니다.",
    );
  }

  const netBenefit =
    facts.amount * ASSUMED_TRADE_FINANCE_RATE_SPREAD * (facts.fundingGapDays / 365);

  return {
    productId,
    baselineCVaR: null,
    withProductCVaR: null,
    deltaCVaR: null,
    costEstimate: null,
    netBenefit,
    horizonDays,
    assumptions: [
      `가정: 조달금리 차 연 ${(ASSUMED_TRADE_FINANCE_RATE_SPREAD * 100).toFixed(1)}%p (설계 예시값)`,
      `자금 공백 ${facts.fundingGapDays}일 × 계약금액 기준 결정적 계산 — 확률분포를 쓰지 않습니다.`,
      `단위: 계약통화(${facts.currency}) 기준 금액 — fx_hedge·fx_loan 의 CVaR(KRW)과 직접 비교할 수 없습니다.`,
    ],
    unavailable: false,
    unavailableReason: null,
    unit: facts.currency,
    cvarBasis: null,
  };
}

/**
 * policy_fund — 금리 감면분 × 기간 (결정적).
 * CVaR 은 null 이다. 단위(bp × 기간)가 fx 계열의 CVaR(원)과 다르다.
 */
function simulatePolicyFund(productId: string, ctx: SimContext): SimOutcome {
  const { facts, horizonDays } = ctx;

  if (facts.tenorDays <= 0) {
    return unavailable(
      productId,
      horizonDays,
      "만기(tenorDays) 정보가 없어 금리 감면 효과를 계산할 수 없습니다.",
    );
  }

  const netBenefit =
    facts.amount * ASSUMED_POLICY_FUND_RATE_DISCOUNT * (facts.tenorDays / 365);

  return {
    productId,
    baselineCVaR: null,
    withProductCVaR: null,
    deltaCVaR: null,
    costEstimate: null,
    netBenefit,
    horizonDays,
    assumptions: [
      `가정: 정책자금 금리 감면 연 ${(ASSUMED_POLICY_FUND_RATE_DISCOUNT * 100).toFixed(1)}%p (설계 예시값)`,
      `만기 ${facts.tenorDays}일 × 계약금액 기준 결정적 계산 — 확률분포를 쓰지 않습니다.`,
      `단위: 계약통화(${facts.currency}) 기준 금액 — fx_hedge·fx_loan 의 CVaR(KRW)과 직접 비교할 수 없습니다.`,
    ],
    unavailable: false,
    unavailableReason: null,
    unit: facts.currency,
    cvarBasis: null,
  };
}
