import type { DealTwin } from "@/lib/models/deal-twin";
import type {
  ContextualDealInput,
  ContextualDealRiskAssessment,
  ForecastDistribution,
  HistoricalAnalog,
  NoveltyAssessment,
  RiskDriver,
} from "@/lib/tradegraph/types";

function severity(score: number): ContextualDealRiskAssessment["risk"]["severity"] {
  if (score >= 75) return "critical";
  if (score >= 55) return "caution";
  if (score >= 35) return "watch";
  return "low";
}

function probabilityBeyond(
  threshold: number | undefined,
  p10: number,
  p50: number,
  p90: number,
  side: "lower" | "upper",
): number | undefined {
  if (threshold === undefined || !Number.isFinite(threshold)) return undefined;
  if (side === "lower") {
    if (threshold <= p10) return 0.1;
    if (threshold >= p90) return 0.9;
    if (threshold <= p50) return 0.1 + ((threshold - p10) / Math.max(1e-9, p50 - p10)) * 0.4;
    return 0.5 + ((threshold - p50) / Math.max(1e-9, p90 - p50)) * 0.4;
  }
  if (threshold <= p10) return 0.9;
  if (threshold >= p90) return 0.1;
  if (threshold >= p50) return 0.5 - ((threshold - p50) / Math.max(1e-9, p90 - p50)) * 0.4;
  return 0.9 - ((threshold - p10) / Math.max(1e-9, p50 - p10)) * 0.4;
}

function forecastAtDueDate(
  forecast: ForecastDistribution,
  dueDate: string,
): { p10: number; p50: number; p90: number } | null {
  const due = Date.parse(`${dueDate.slice(0, 10)}T00:00:00Z`);
  const asOf = Date.parse(`${forecast.asOf.slice(0, 10)}T00:00:00Z`);
  const last = Math.max(
    ...forecast.quantiles.map((item) =>
      Date.parse(`${item.timestamp.slice(0, 10)}T00:00:00Z`),
    ),
  );
  if (!Number.isFinite(due) || due <= asOf || due > last) return null;
  return forecast.quantiles.reduce((best, item) =>
    Math.abs(Date.parse(`${item.timestamp}T00:00:00Z`) - due) <
    Math.abs(Date.parse(`${best.timestamp}T00:00:00Z`) - due)
      ? item
      : best,
  );
}

export function assessDealRisk(input: {
  deal: ContextualDealInput;
  forecast: ForecastDistribution;
  analogs: HistoricalAnalog[];
  novelty: NoveltyAssessment;
}): ContextualDealRiskAssessment {
  const terminal = forecastAtDueDate(input.forecast, input.deal.dueDate);
  const receivable = input.deal.exposureDirection === "receivable";
  const expectedExposure =
    input.deal.direction === "export" ? "receivable" : "payable";
  const directionMismatch = input.deal.exposureDirection !== expectedExposure;
  const rawHedgeRatio = input.deal.currentHedgeRatio ?? 0;
  const invalidHedgeRatio =
    !Number.isFinite(rawHedgeRatio) || rawHedgeRatio < 0 || rawHedgeRatio > 1;
  const hedgeRatio = invalidHedgeRatio
    ? 0
    : Math.max(0, Math.min(1, rawHedgeRatio));
  const residualNetAmount = input.deal.netAmount * (1 - hedgeRatio);
  const tailDistance = terminal
    ? receivable
      ? (terminal.p50 - terminal.p10) / Math.max(1, terminal.p50)
      : (terminal.p90 - terminal.p50) / Math.max(1, terminal.p50)
    : 0;
  const uncertainty =
    input.forecast.disagreementScore * 18 +
    (1 - input.novelty.nearestSimilarity) * 15 +
    tailDistance * 650;
  const currentScore = terminal
    ? Math.max(0, Math.min(100, 24 + uncertainty * (1 - hedgeRatio)))
    : null;
  const thresholdRate =
    input.deal.budgetRate ??
    (receivable && input.deal.targetKrwReceipt
      ? input.deal.targetKrwReceipt / Math.max(1, input.deal.netAmount)
      : !receivable && input.deal.maximumKrwPayment
        ? input.deal.maximumKrwPayment / Math.max(1, input.deal.netAmount)
        : undefined);
  const thresholdProbability = terminal
    ? probabilityBeyond(
        thresholdRate,
        terminal.p10,
        terminal.p50,
        terminal.p90,
        receivable ? "lower" : "upper",
      )
    : undefined;
  const tailRate = terminal ? (receivable ? terminal.p10 : terminal.p90) : null;
  const medianKrw = terminal ? residualNetAmount * terminal.p50 : null;
  const tailKrw = tailRate === null ? null : residualNetAmount * tailRate;
  const valueAtRisk =
    medianKrw === null || tailKrw === null
      ? undefined
      : Math.abs(tailKrw - medianKrw);
  const drivers: RiskDriver[] = [
    {
      driver: receivable ? "USD 수취액 하단 꼬리" : "USD 지급액 상단 꼬리",
      direction: "increase",
      contribution: Math.min(1, tailDistance * 12),
      explanation: receivable
        ? "수출 거래는 원·달러 하단에서 목표 원화수취액 미달 위험을 봅니다."
        : "수입 거래는 원·달러 상단에서 최대 원화지급예산 초과 위험을 봅니다.",
      evidenceIds: input.forecast.evidenceIds,
    },
    {
      driver: "Historical analog coverage",
      direction:
        input.novelty.status === "well_covered" ? "decrease"
        : input.novelty.status === "partially_covered" ? "mixed"
        : "increase",
      contribution: 1 - input.novelty.nearestSimilarity,
      explanation:
        "과거 사례는 조건부 참고 분포이며 현재 사건의 동일 결과나 인과효과를 의미하지 않습니다.",
      evidenceIds: input.analogs.flatMap((analog) => analog.evidenceIds),
    },
  ];
  if (input.forecast.status === "model_disagreement") {
    drivers.push({
      driver: "Model disagreement",
      direction: "mixed",
      contribution: input.forecast.disagreementScore,
      explanation: "모델 간 차이 때문에 구간을 확대했고 강한 거래 권고를 금지했습니다.",
      evidenceIds: input.forecast.evidenceIds,
    });
  }
  if (hedgeRatio > 0) {
    drivers.push({
      driver: "Current hedge coverage",
      direction: "decrease",
      contribution: hedgeRatio,
      explanation: `현재 헤지비율 ${(hedgeRatio * 100).toFixed(0)}%를 반영해 잔여 순노출만 꼬리위험 금액에 사용했습니다.`,
      evidenceIds: input.forecast.evidenceIds,
    });
  }
  const status =
    input.forecast.status === "abstained" ||
    input.novelty.status === "out_of_ontology" ||
    input.deal.currency !== "USD" ||
    directionMismatch ||
    invalidHedgeRatio ||
    !terminal
      ? ("abstained" as const)
      : input.forecast.status === "model_disagreement"
        ? ("conditional" as const)
        : ("conditional" as const);
  return {
    dealId: input.deal.dealId,
    asOf: input.forecast.asOf,
    exposure: {
      currency: input.deal.currency,
      netAmount: residualNetAmount,
      direction: input.deal.exposureDirection,
      dueDate: input.deal.dueDate,
    },
    forecast: terminal,
    risk: {
      thresholdProbability,
      var: valueAtRisk,
      cvar: valueAtRisk === undefined ? undefined : valueAtRisk * 1.2,
      previousScore:
        typeof input.deal.previousScore === "number" &&
        Number.isFinite(input.deal.previousScore)
          ? input.deal.previousScore
          : null,
      currentScore,
      severity: currentScore === null ? "watch" : severity(currentScore),
      tail: receivable ? "lower_receipt" : "upper_payment",
    },
    analogs: input.analogs,
    drivers,
    evidenceIds: [
      ...new Set([
        ...input.forecast.evidenceIds,
        ...input.analogs.flatMap((analog) => analog.evidenceIds),
      ]),
    ],
    status,
    abstainReason:
      !terminal
        ? "deal_due_date_outside_forecast_horizon: 결제일이 기준시점 이후 지원 예측구간 안에 있지 않아 가장 가까운 만기값으로 대체하지 않았습니다."
      : invalidHedgeRatio
        ? "currentHedgeRatio는 0~1의 유한한 값이어야 합니다."
      : directionMismatch
        ? `deal_direction_exposure_mismatch: ${input.deal.direction} 거래는 ${expectedExposure} 순노출이어야 하나 ${input.deal.exposureDirection}로 입력되었습니다.`
      : input.deal.currency !== "USD"
        ? "현재 contextual forecast target은 USD/KRW만 지원합니다."
        : input.forecast.abstainReason,
  };
}

export function dealInputFromTwin(twin: DealTwin): ContextualDealInput | null {
  const currency = twin.commercial.contractAmount.currency;
  const relevant = twin.cashflows.filter((flow) => flow.amount.currency === currency);
  const receivable = relevant
    .filter((flow) => flow.direction === "receivable")
    .reduce((sum, flow) => sum + flow.amount.amount * flow.probability, 0);
  const payable = relevant
    .filter((flow) => flow.direction === "payable")
    .reduce((sum, flow) => sum + flow.amount.amount * flow.probability, 0);
  const signed = receivable - payable;
  const dueDate =
    twin.commercial.expectedPaymentDate ??
    relevant.map((flow) => flow.dueDate).sort().at(-1);
  if (!dueDate || signed === 0) return null;
  return {
    dealId: twin.identity.dealId,
    direction: twin.identity.direction,
    currency,
    dueDate,
    netAmount: Math.abs(signed),
    exposureDirection: signed > 0 ? "receivable" : "payable",
    dueDateKnownAt: twin.governance.updatedAt,
    dueDateEvidenceIds: [
      ...new Set([
        ...relevant.flatMap((flow) => flow.evidenceIds),
        ...twin.commercial.evidenceIds,
      ]),
    ],
    previousScore:
      twin.risk?.axes.find((axis) => axis.axis === "fx" && !axis.abstained)?.score ??
      undefined,
  };
}
