/**
 * 후보별 사후 시뮬레이션 결과.
 * 설계 §6 — 카테고리마다 효익의 단위가 다르다. 하나의 스칼라로 합치려 하지 마라.
 *   CVaR 감소액(원) · 금리 감면(bp) · 자금 공백 해소(일)는 서로 비교할 수 없다.
 *   그래서 CVaR 계열이 없는 카테고리는 null 로 남기고 netBenefit 만 채운다.
 */
import type { DealFacts } from "@/lib/rules/eligibility";

export interface SimOutcome {
  productId: string;
  /** 상품 없이 */
  baselineCVaR: number | null;
  /** 상품 적용 시 */
  withProductCVaR: number | null;
  /** 위험 감소폭 (양수 = 감소) */
  deltaCVaR: number | null;
  costEstimate: number | null;
  netBenefit: number | null;
  horizonDays: number;
  /** 가정 명시 — 시뮬은 예측이 아니다 */
  assumptions: string[];
  unavailable: boolean;
  unavailableReason: string | null;
  /**
   * 금액 필드(baselineCVaR·withProductCVaR·deltaCVaR·costEstimate·netBenefit)의 통화.
   *
   * ⚠️ 카테고리마다 다르다. fx_hedge·fx_loan 은 evaluateHedge 가 spot 을 곱하므로 KRW 이고,
   * 나머지는 계약통화다. **단위가 다른 값을 숫자로 비교하면 안 된다.**
   * 이걸 산문(assumptions)에만 두면 모델이 놓친다.
   */
  unit: string | null;
  /**
   * CVaR 값의 성격. 이름이 같아도 계산 방식이 다르다.
   *  bootstrap          — quant/simulate.ts 부트스트랩 분위수 (fx_hedge·fx_loan)
   *  deterministic_cap  — 부보율을 최악손실에 적용한 결정적 캡 (insurance·guarantee)
   *                       분포 모형이 없어서 쓰는 근사다. 분위수가 아니다.
   *  null               — CVaR 을 계산하지 않음 (trade_finance·policy_fund·unavailable)
   */
  cvarBasis: "bootstrap" | "deterministic_cap" | null;
}

export interface SimContext {
  facts: DealFacts;
  /** 환율 로그수익률 이력. 없으면 FX 시뮬 불가 */
  logReturns?: number[];
  /** 현재 현물환율 */
  spot?: number;
  horizonDays: number;
}
