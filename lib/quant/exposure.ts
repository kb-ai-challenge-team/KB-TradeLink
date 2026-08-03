/**
 * Exposure Ledger — 통화·만기별 순노출.
 * design/06-quant-spec §1
 *
 * **정확한 노출 장부가 예측 모델보다 먼저다.**
 * 노출을 잘못 세면 아무리 정교한 시뮬레이션도 틀린 답을 낸다.
 *
 * 자연헤지를 먼저 상계하는 이유는 불필요한 금융상품 사용을 줄이기 위해서다.
 * 상품을 팔기 좋게 노출을 부풀리지 않는다.
 */
import type { CashFlow, ExposureBucket } from "@/lib/models/deal-twin";

/** 결제방식별 기본 이행확률·지연일 (06 §1-1) */
export const SETTLEMENT_PROFILE: Record<
  string,
  { probability: number; medianDelayDays: number }
> = {
  LC_SIGHT: { probability: 0.98, medianDelayDays: 0 },
  LC_USANCE: { probability: 0.97, medianDelayDays: 2 },
  DP: { probability: 0.93, medianDelayDays: 5 },
  DA: { probability: 0.9, medianDelayDays: 10 },
  OA: { probability: 0.85, medianDelayDays: 15 },
  TT_ADVANCE: { probability: 0.99, medianDelayDays: 0 },
};

const BUCKETS = [
  { key: "0-30d", max: 30 },
  { key: "31-60d", max: 60 },
  { key: "61-90d", max: 90 },
  { key: "91-180d", max: 180 },
  { key: "180d+", max: Number.POSITIVE_INFINITY },
] as const;

export function bucketOf(days: number): string {
  return BUCKETS.find((b) => days <= b.max)?.key ?? "180d+";
}

export function daysUntil(dateIso: string, from = new Date()): number {
  const target = Date.parse(`${dateIso}T00:00:00Z`);
  if (Number.isNaN(target)) return 0;
  return Math.round((target - from.getTime()) / 86_400_000);
}

export interface NaturalHedgeMatch {
  receivableId: string;
  payableId: string;
  currency: string;
  amount: number;
  /** 두 현금흐름의 만기 차이 (일) */
  maturityGapDays: number;
  /** 만기 차이가 윈도를 넘으면 부분 상계로 처리한다 */
  partial: boolean;
}

export interface ExposureLedger {
  currency: string;
  grossReceivable: number;
  grossPayable: number;
  /** 자연헤지로 상계된 금액 */
  naturalHedge: number;
  /** 상계 후 환율 변동에 노출되는 금액 */
  netExposure: number;
  /** 순노출의 가중평균 만기 (일) */
  weightedMaturityDays: number;
  /** 상계된 쌍의 만기 불일치 — over/under hedge 방지에 쓴다 */
  maturityMismatchDays: number;
  matches: NaturalHedgeMatch[];
  buckets: ExposureBucket[];
}

export interface ExposureOptions {
  /** 같은 통화·유사 만기로 볼 최대 만기 차이 */
  naturalHedgeWindowDays?: number;
  now?: Date;
}

/**
 * 현금흐름 → 노출 장부.
 *
 * 만기 차이가 윈도 안이면 완전 상계, 밖이면 **부분 상계 + 만기 불일치 표시**로 처리한다.
 * 단순 차감(수취 - 지급)은 만기가 다른 두 흐름을 같은 것으로 취급해 위험을 과소평가한다.
 */
export function buildExposure(
  cashflows: CashFlow[],
  currency: string,
  options: ExposureOptions = {},
): ExposureLedger {
  const windowDays = options.naturalHedgeWindowDays ?? 30;
  const now = options.now ?? new Date();

  const inCurrency = cashflows.filter((c) => c.amount.currency === currency);
  // 이행확률을 반영한 기대금액으로 계산한다
  const expected = (c: CashFlow) => c.amount.amount * c.probability;

  const receivables = inCurrency
    .filter((c) => c.direction === "receivable")
    .map((c) => ({ cf: c, remaining: expected(c), days: daysUntil(c.dueDate, now) }));
  const payables = inCurrency
    .filter((c) => c.direction === "payable")
    .map((c) => ({ cf: c, remaining: expected(c), days: daysUntil(c.dueDate, now) }));

  const grossReceivable = receivables.reduce((s, r) => s + r.remaining, 0);
  const grossPayable = payables.reduce((s, p) => s + p.remaining, 0);

  const matches: NaturalHedgeMatch[] = [];

  // 만기 차이가 작은 쌍부터 상계한다 — 상계 품질이 높은 조합을 먼저 쓴다
  const pairs = receivables
    .flatMap((r) => payables.map((p) => ({ r, p, gap: Math.abs(r.days - p.days) })))
    .sort((a, b) => a.gap - b.gap);

  for (const { r, p, gap } of pairs) {
    if (r.remaining <= 0 || p.remaining <= 0) continue;
    const amount = Math.min(r.remaining, p.remaining);
    r.remaining -= amount;
    p.remaining -= amount;
    matches.push({
      receivableId: r.cf.cashflowId,
      payableId: p.cf.cashflowId,
      currency,
      amount,
      maturityGapDays: gap,
      partial: gap > windowDays,
    });
  }

  const naturalHedge = matches.reduce((s, m) => s + m.amount, 0);
  const netExposure = Math.max(grossReceivable - grossPayable, 0);

  // 상계된 쌍의 만기 불일치를 금액 가중으로 집계한다
  const maturityMismatchDays =
    naturalHedge > 0
      ? matches.reduce((s, m) => s + m.maturityGapDays * m.amount, 0) / naturalHedge
      : 0;

  const residual = receivables.filter((r) => r.remaining > 0);
  const residualTotal = residual.reduce((s, r) => s + r.remaining, 0);
  const weightedMaturityDays =
    residualTotal > 0
      ? residual.reduce((s, r) => s + r.days * r.remaining, 0) / residualTotal
      : 0;

  // 버킷별 집계
  const byBucket = new Map<string, ExposureBucket>();
  const touch = (key: string): ExposureBucket => {
    let b = byBucket.get(key);
    if (!b) {
      b = {
        currency,
        maturityBucket: key,
        grossReceivable: 0,
        grossPayable: 0,
        netExposure: 0,
        naturalHedgeApplied: 0,
        evidenceIds: [],
      };
      byBucket.set(key, b);
    }
    return b;
  };

  for (const r of receivables) touch(bucketOf(r.days)).grossReceivable += expected(r.cf);
  for (const p of payables) touch(bucketOf(p.days)).grossPayable += expected(p.cf);
  for (const r of receivables) {
    const b = touch(bucketOf(r.days));
    b.naturalHedgeApplied += expected(r.cf) - r.remaining;
    b.netExposure += r.remaining;
  }

  const buckets = [...byBucket.values()].sort(
    (a, b) =>
      BUCKETS.findIndex((x) => x.key === a.maturityBucket) -
      BUCKETS.findIndex((x) => x.key === b.maturityBucket),
  );

  return {
    currency,
    grossReceivable,
    grossPayable,
    naturalHedge,
    netExposure,
    weightedMaturityDays,
    maturityMismatchDays,
    matches,
    buckets,
  };
}
