/**
 * DealTwin → 화면 표시용 파생값.
 *
 * 화면이 twin 을 직접 파고들면 같은 계산이 여러 컴포넌트에 흩어진다.
 * 파생은 여기 한 곳에서만 한다.
 *
 * ★ 값이 없으면 "미입력"을 반환한다. 예시값으로 채우지 않는다.
 *   화면이 빈칸을 보여주는 것과, 있지도 않은 조건을 보여주는 것은 전혀 다르다.
 */
import type { DealTwin, RiskAxisResult } from "@/lib/models/deal-twin";
import { isoToKorean } from "@/lib/reference/country-names";

export interface DealView {
  id: string;
  name: string;
  companyName: string;
  country: string;
  countryCode: string;
  currency: string;
  /** 계약금액이 없으면 null — 0 이나 NaN 을 금액인 척 내보내지 않는다 */
  amount: number | null;
  /** "2026-10-28" 또는 "미입력" */
  paymentDate: string;
  shipDate: string;
  paymentMethod: string;
  direction: "export" | "import";
  state: string;
  exposure: {
    grossExposure: number;
    naturalHedge: number;
    netExposure: number;
    /** 순노출이 계약금액에서 차지하는 비율 (0~1) */
    ratio: number;
  };
  /** 입력이 비어 있는 항목 — 화면이 "무엇을 더 넣으면 무엇이 켜지는지" 안내한다 */
  missing: string[];
}

const METHOD_LABEL: Record<string, string> = {
  LC_SIGHT: "At sight L/C",
  LC_USANCE: "Usance L/C",
  OA: "Open Account",
  DP: "D/P",
  DA: "D/A",
  TT_ADVANCE: "사전송금(T/T)",
};

const NOT_ENTERED = "미입력";

/**
 * 계약금액 한 줄 — 목록·머리글이 공유한다.
 *
 * 금액을 모르는 거래에 0 을 찍으면 "0원짜리 계약"으로 읽힌다. 통화가 비어 있어도
 * 마찬가지라 라벨을 남긴다. 두 값은 서로 독립적으로 없을 수 있다.
 */
export function amountLabel(currency: string, amount: number | null): string {
  const code = currency || "통화 미상";
  return amount === null ? `${code} 금액 미입력` : `${code} ${amount.toLocaleString("en-US")}`;
}

export function dealView(twin: DealTwin): DealView {
  const currency = twin.commercial.contractAmount.currency;
  // 타입상 number 지만 twin 은 jsonb 에서 온다 — 값이 비면 undefined/NaN 이 실려 온다.
  // 그대로 두면 화면에 "NaN" 이 뜨므로 여기서 "모른다"로 정규화한다.
  const rawAmount = twin.commercial.contractAmount.amount;
  const amount = typeof rawAmount === "number" && Number.isFinite(rawAmount) ? rawAmount : null;
  const iso =
    twin.identity.direction === "export"
      ? twin.identity.destinationCountry
      : twin.identity.originCountry;

  // 자연헤지 = 같은 통화의 반대방향 흐름 (이행확률 반영).
  // 이전 화면은 이 값을 80,000 으로 하드코딩했고, 서버 계산과 어긋날 수 있었다.
  const flows = (twin.cashflows ?? []).filter((c) => c.amount.currency === currency);
  const inbound = twin.identity.direction === "export" ? "receivable" : "payable";
  const outbound = inbound === "receivable" ? "payable" : "receivable";

  const grossExposure = flows
    .filter((c) => c.direction === inbound)
    .reduce((sum, c) => sum + c.amount.amount * c.probability, 0) || (amount ?? 0);
  const naturalHedge = flows
    .filter((c) => c.direction === outbound)
    .reduce((sum, c) => sum + c.amount.amount * c.probability, 0);
  const netExposure = Math.max(grossExposure - naturalHedge, 0);

  const missing: string[] = [];
  if (!twin.commercial.paymentMethod) missing.push("결제방식");
  if (!twin.commercial.latestShipmentDate) missing.push("선적예정일");
  if (!twin.commercial.expectedPaymentDate) missing.push("결제예정일");
  if (!twin.identity.counterpartyName) missing.push("거래처명");
  if ((twin.documents ?? []).length === 0) missing.push("무역서류");

  return {
    id: twin.identity.dealId,
    name:
      twin.identity.productDesc?.trim() ||
      `${iso ? isoToKorean(iso) : "국가 미입력"} ${twin.identity.direction === "export" ? "수출" : "수입"} 거래`,
    companyName: twin.identity.companyName,
    country: iso ? isoToKorean(iso) : NOT_ENTERED,
    countryCode: iso || "--",
    currency,
    amount,
    paymentDate: twin.commercial.expectedPaymentDate ?? NOT_ENTERED,
    shipDate: twin.commercial.latestShipmentDate ?? NOT_ENTERED,
    paymentMethod: twin.commercial.paymentMethod
      ? (METHOD_LABEL[twin.commercial.paymentMethod] ?? twin.commercial.paymentMethod)
      : NOT_ENTERED,
    direction: twin.identity.direction,
    state: twin.governance.state,
    exposure: {
      grossExposure,
      naturalHedge,
      netExposure,
      ratio: grossExposure > 0 ? netExposure / grossExposure : 0,
    },
    missing,
  };
}

export interface RiskAxisView {
  key: string;
  name: string;
  /** 보류면 null */
  score: number | null;
  level: string;
  detail: string;
  color: "red" | "orange" | "yellow" | "green" | "grey";
  abstained: boolean;
  confidence: number;
  notes: string[];
  sources: string[];
}

const AXIS_NAME: Record<string, string> = {
  fx: "환율",
  country: "국가",
  counterparty: "거래처",
  settlement: "결제",
  document: "문서",
  liquidity: "유동성",
  compliance: "준법",
};

const LEVEL_TEXT: Record<string, string> = {
  high: "높음",
  medium: "주의",
  low: "낮음",
  unknown: "판정 보류",
};

/**
 * 보류 축은 **회색**이다. 초록(=안전)으로 칠하면 근거가 없는 것을
 * 위험이 없는 것으로 읽게 된다 — 이 서비스에서 가장 피해야 할 오해다.
 */
function colorOf(axis: RiskAxisResult): RiskAxisView["color"] {
  if (axis.abstained || axis.score === null) return "grey";
  if (axis.score >= 65) return "red";
  if (axis.score >= 50) return "orange";
  if (axis.score >= 35) return "yellow";
  return "green";
}

export function riskAxisView(axis: RiskAxisResult): RiskAxisView {
  return {
    key: axis.axis,
    name: AXIS_NAME[axis.axis] ?? axis.axis,
    score: axis.score,
    level: LEVEL_TEXT[axis.level] ?? axis.level,
    detail: axis.abstained
      ? (axis.abstainReason ?? "근거 데이터가 없습니다.")
      : (axis.topFactors[0]?.name ?? "기여 요인 없음"),
    color: colorOf(axis),
    abstained: axis.abstained,
    confidence: axis.confidence,
    notes: axis.dataQualityNotes,
    sources: axis.provenance.map((p) => `${p.sourceId} · ${p.asOf} · ${p.qualityFlag}`),
  };
}
