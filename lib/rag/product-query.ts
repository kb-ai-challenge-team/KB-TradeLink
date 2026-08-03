/**
 * DealFacts → 상품 검색 질의.
 *
 * 게이트가 하던 일(구조화된 필드 비교)을 대신하는 게 아니다. 리콜 단계는
 * "이 거래와 관련 있을 법한 상품"을 넓게 모으는 것이 목적이고, 적격성 판정은
 * 스크리닝 에이전트가 원문을 읽고 한다.
 *
 * 그래서 이 질의는 **정밀하기보다 넓어야 한다.** 여기서 놓친 상품은
 * 뒤 단계에서 복구되지 않는다.
 */
import type { DealFacts } from "@/lib/rules/eligibility";

const STAGE_LABEL: Record<string, string> = {
  pre_shipment: "선적 전",
  post_shipment: "선적 후",
  import: "수입",
  fx: "환위험",
  policy: "정책자금",
};

const METHOD_LABEL: Record<string, string> = {
  LC_SIGHT: "일람불 신용장",
  LC_USANCE: "기한부 신용장",
  DA: "인수인도 D/A",
  DP: "지급인도 D/P",
  OA: "사후송금 O/A",
  TT: "전신송금 T/T",
};

export function buildProductQuery(facts: DealFacts): string {
  const parts: string[] = [];

  parts.push(facts.direction === "export" ? "수출" : "수입");
  parts.push(STAGE_LABEL[facts.stage] ?? "");
  parts.push(METHOD_LABEL[facts.paymentMethod] ?? facts.paymentMethod);
  parts.push(`${facts.currency} 거래`);

  if (facts.fundingGapDays > 0) parts.push("자금 공백 조달 유동성");
  if (facts.currency !== "KRW" && facts.netExposureUsd > 0) parts.push("환위험 헤지");
  if (facts.companySize === "small" || facts.companySize === "medium") {
    parts.push("중소기업 정책자금");
  }
  if (facts.criticalDiscrepancyCount > 0) parts.push("서류 하자");

  return parts.filter((p) => p.trim()).join(" ");
}
