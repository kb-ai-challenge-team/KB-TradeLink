import { createHash } from "node:crypto";

import type {
  ContextualDealRiskAssessment,
  DomainEvent,
  ForecastDistribution,
  TradeGraphSignal,
} from "@/lib/tradegraph/types";

/**
 * 조건부 모델이 최종 분포에서 실제로 가진 비중.
 *
 * 이걸 안 쓰면 "Chronos-2 조건부 분포를 결합했다"는 문장만 남아, 기여도가
 * 8% 든 60% 든 읽는 쪽은 구분할 수 없다. 롤링 백테스트로 confidence 를
 * 채우기 전까지 조건부 모델의 가중치는 바닥값 근처에 머무는 게 정상이고,
 * 그 사실을 숨기지 않는다.
 */
/**
 * 분포에 실제로 기여한 성분을 가중치 순으로 적는다.
 *
 * 이름을 손으로 나열하지 않는다. 예전 문구는 "기준모델·유사사건 분포를 결합했다"
 * 였는데 유사사건 가중치는 0이라 사실이 아니었다. components 에서 읽으면
 * 가중치가 바뀌어도 문장이 따라 바뀐다.
 */
function contributingNote(forecast: ForecastDistribution): string {
  const contributing = forecast.components
    .filter((component) => component.weight > 0)
    .sort((left, right) => right.weight - left.weight)
    .map((component) => `${COMPONENT_LABEL[component.name]} ${(component.weight * 100).toFixed(0)}%`);
  return contributing.length ? contributing.join(" · ") : "기여한 성분이 없습니다.";
}

const COMPONENT_LABEL: Record<ForecastDistribution["components"][number]["name"], string> = {
  moving_block_bootstrap: "이동블록 부트스트랩",
  random_walk: "Random Walk",
  ewma: "EWMA",
  chronos: "Chronos-2",
  analog: "유사사건",
  mock: "Mock",
};

/**
 * 조기경보 계층 — 유사사건·신규성이 실제로 하는 일.
 *
 * gold set 측정에서 분포 기여는 반증됐고(Pinball 악화 33.5%), 조기경보 판별력은
 * 공정 대조군(0.778)에 못 미쳤다(0.744). 그래서 둘 다 주장하지 않는다.
 * 남은 역할은 구간 확대와 보류 판정뿐이고, 그것만 적는다.
 */
function earlyWarningNote(forecast: ForecastDistribution): string {
  const analog = forecast.components.find((component) => component.name === "analog");
  const expansion = forecast.intervalExpansionFactor;
  const base = analog
    ? "유사사건을 조회해 분포 성분 목록에 남겼지만 가중치는 0입니다"
    : "이 시점에는 유사도 임계치를 넘는 후보 사건이 없었습니다";
  return (
    `${base} — gold set 측정에서 분포 기여가 반증되어(Pinball 악화 33.5%) ` +
    "분포에는 넣지 않습니다. " +
    `쓰이는 곳은 구간 확대(계수 ${expansion.toFixed(2)})와 보류 판정입니다. ` +
    "조기경보 판별력은 AUROC 0.744로 공정 대조군 0.778에 못 미쳐 주장하지 않습니다."
  );
}

function conditionalWeightNote(forecast: ForecastDistribution): string {
  const conditional = forecast.components.find(
    (component) => component.name === "chronos" || component.name === "mock",
  );
  if (!conditional) return "";
  const percent = (conditional.weight * 100).toFixed(0);
  return conditional.weight <= 0
    ? " 조건부 모델 가중치는 0%입니다 — 최종 분포는 기준모델만으로 산출했습니다."
    : ` 조건부 모델 가중치 ${percent}% (나머지는 기준모델).` +
      " 이 비중은 최적값이 아니라 보정 전 바닥값이며 롤링 백테스트로 재산정해야 합니다.";
}

function signalId(...parts: string[]): string {
  return `SIG-LIVE-${createHash("sha256").update(parts.join(":")).digest("hex").slice(0, 16)}`;
}

export function eventSignal(
  event: DomainEvent,
  forecast: ForecastDistribution,
  providerLabel: string,
): TradeGraphSignal {
  const abstained = forecast.status !== "calibrated";
  return {
    signalId: signalId(event.eventId, forecast.distributionId, "event"),
    signalType: abstained ? "abstention" : "occurred_event",
    title: abstained ? `판단 보류 · ${event.title}` : event.title,
    severity: abstained ? "watch" : "caution",
    createdAt: new Date().toISOString(),
    asOf: event.releasedAt,
    eventId: event.eventId,
    dealId: null,
    fact: `${event.title} (${event.releasedAt})`,
    interpretation:
      event.interpretations
        .map((item) => (typeof item === "string" ? item : item.statement))
        .join(" ") || "조건부 해석이 등록되지 않았습니다.",
    modelResult:
      `${providerLabel} 조건부 분포와 기준모델을 결합했습니다. ` +
      `구간 확대계수 ${forecast.intervalExpansionFactor.toFixed(2)}.` +
      conditionalWeightNote(forecast),
    riskRange:
      `분포에 기여한 성분: ${contributingNote(forecast)}. ` +
      `p10·p50·p90 구간 확대계수 ${forecast.intervalExpansionFactor.toFixed(2)}.` +
      conditionalWeightNote(forecast),
    earlyWarning: earlyWarningNote(forecast),
    dealImpact: "거래 방향·순노출·결제일과 결합하기 전에는 개별 거래 위험을 뜻하지 않습니다.",
    recommendedActions: abstained
      ? ["추가 공식 근거와 시장 확인 신호 모니터링", "담당자와 조건별 현금흐름 비교"]
      : ["영향 거래의 결제일·예산환율 재확인", "헤지비율별 비용과 현금흐름 비교"],
    evidenceIds: forecast.evidenceIds,
    confidence: forecast.confidence,
    status: abstained ? "abstained" : "conditional",
    abstainReason: forecast.abstainReason,
  };
}

export function dealRiskSignal(
  event: DomainEvent,
  forecast: ForecastDistribution,
  assessment: ContextualDealRiskAssessment,
  providerLabel: string,
): TradeGraphSignal {
  const receivable = assessment.exposure.direction === "receivable";
  const abstained = assessment.status === "abstained" || forecast.status === "model_disagreement";
  const directionMismatch = assessment.abstainReason?.startsWith(
    "deal_direction_exposure_mismatch",
  );
  return {
    signalId: signalId(event.eventId, forecast.distributionId, assessment.dealId),
    signalType: abstained ? "abstention" : "model_outlook",
    title: directionMismatch
      ? "판단 보류 · 거래 방향과 순노출 불일치"
      : receivable
      ? `${abstained ? "판단 보류 · " : ""}원·달러 하단 수취위험 점검`
      : `${abstained ? "판단 보류 · " : ""}원·달러 상단 지급위험 점검`,
    severity: abstained ? "watch" : assessment.risk.severity,
    createdAt: new Date().toISOString(),
    asOf: forecast.asOf,
    eventId: event.eventId,
    dealId: assessment.dealId,
    fact: `${event.title}. 순노출 ${assessment.exposure.netAmount.toLocaleString("en-US")} ${
      assessment.exposure.currency
    }, 결제일 ${assessment.exposure.dueDate}.`,
    interpretation: directionMismatch
      ? "수출·수입 방향과 수취·지급 순노출이 일치하지 않아 꼬리위험 방향을 확정하지 않았습니다."
      : receivable
      ? "수출 거래는 환율 하단에서 목표 원화수취액이 줄어드는 꼬리위험을 평가합니다."
      : "수입 거래는 환율 상단에서 원화 지급액이 늘어나는 꼬리위험을 평가합니다.",
    modelResult: assessment.forecast
      ? `${providerLabel}·기준모델 앙상블: ` +
        `p10 ${assessment.forecast.p10.toFixed(1)} / p50 ${assessment.forecast.p50.toFixed(1)} / ` +
        `p90 ${assessment.forecast.p90.toFixed(1)} KRW/USD.`
      : "결제일이 지원 예측구간 밖이어서 가장 가까운 만기값으로 대체하지 않고 판단을 보류했습니다.",
    riskRange: assessment.forecast
      ? `p10 ${assessment.forecast.p10.toFixed(1)} / p50 ${assessment.forecast.p50.toFixed(1)} / ` +
        `p90 ${assessment.forecast.p90.toFixed(1)} KRW/USD. ` +
        `분포에 기여한 성분: ${contributingNote(forecast)}.`
      : "결제일이 지원 예측구간 밖이어서 가장 가까운 만기값으로 대체하지 않고 판단을 보류했습니다.",
    earlyWarning: earlyWarningNote(forecast),
    dealImpact: directionMismatch
      ? "입력 정합성을 확인하기 전에는 이 거래의 VaR·위험등급을 의사결정에 사용하지 않습니다."
      : receivable
      ? `하단 기준 원화수취액 감소 VaR 근사 ${Math.round(assessment.risk.var ?? 0).toLocaleString("ko-KR")}원.`
      : `상단 기준 원화지급액 증가 VaR 근사 ${Math.round(assessment.risk.var ?? 0).toLocaleString("ko-KR")}원.`,
    recommendedActions: abstained
      ? ["강한 방향성 판단을 피하고 담당자 상담", "예산환율별 모니터링 조건 설정"]
      : receivable
        ? ["목표 원화수취액 기준 헤지비율별 비용 비교", "자연헤지·오버헤지 여부 확인"]
        : ["최대 지급예산 기준 헤지비율별 비용 비교", "실제 선물환 가격은 KB 외환 담당자 확인"],
    evidenceIds: assessment.evidenceIds,
    confidence: abstained ? Math.min(0.45, forecast.confidence) : forecast.confidence,
    status: abstained ? "abstained" : "conditional",
    abstainReason:
      assessment.abstainReason ??
      (forecast.status === "model_disagreement" ? "model_disagreement" : undefined),
  };
}

export function ontologyAbstentionSignal(input: {
  title: string;
  asOf: string;
  artifactId: string;
  evidenceIds: string[];
  reason: string;
}): TradeGraphSignal {
  return {
    signalId: signalId(input.artifactId, "ontology-abstention"),
    signalType: "abstention",
    title: `온톨로지 검토 필요 · ${input.title}`,
    severity: "watch",
    createdAt: new Date().toISOString(),
    asOf: input.asOf,
    eventId: null,
    dealId: null,
    fact: input.title,
    interpretation: "현재 ontology v0.2로 의미를 보존해 매핑할 수 없어 방향성 해석을 만들지 않았습니다.",
    modelResult: "Chronos 조건부 공변량과 거래 위험을 생성하지 않았습니다.",
    riskRange: "분포를 생성하지 않았습니다 — 매핑되지 않은 사건으로는 구간을 만들지 않습니다.",
    earlyWarning: "유사사건 조회도 하지 않았습니다. 온톨로지 매핑이 먼저입니다.",
    dealImpact: "자동 위험 전파를 중지했습니다.",
    recommendedActions: ["Ontology extension 검토", "추가 공식 근거와 정의 확인"],
    evidenceIds: input.evidenceIds,
    confidence: 0.2,
    status: "abstained",
    abstainReason: input.reason,
  };
}
