/**
 * 리콜된 상품 → 카테고리별 스크리닝 팩.
 *
 * 카테고리마다 스크리너 1명이 붙는다(오케스트레이터가 병렬로 돌린다). 여기서는
 * 그 스크리너 한 명이 받을 입력 하나를 만든다 — 이 거래의 사실 요약(dealContext)과
 * 이 카테고리로 리콜된 상품 원문 목록(items).
 *
 * key 는 팩 안에서만 유일하면 된다. 모델이 인용할 때 이 key 를 쓰고, 서버는
 * validateScreening 에서 이 key 로 다시 상품을 찾는다 — productId 를 직접 인용하게
 * 하지 않는 것은 lib/risk/agents 의 근거 ID 대조와 같은 이유다.
 */
import type { DealFacts } from "@/lib/rules/eligibility";
import type { RecalledProduct } from "@/lib/rag/recall";
import type { ProductPackItem, ScreeningPack } from "./types";

const DIRECTION_LABEL: Record<DealFacts["direction"], string> = {
  export: "수출",
  import: "수입",
};

const STAGE_LABEL: Record<DealFacts["stage"], string> = {
  pre_shipment: "선적 전",
  post_shipment: "선적 후",
  import: "수입",
  fx: "외환",
  policy: "정책자금",
};

const COMPANY_SIZE_LABEL: Record<DealFacts["companySize"], string> = {
  small: "소기업",
  medium: "중기업",
  large: "대기업",
};

/** 빈 문자열은 "미확인"이다 — 모르는 것을 빈 값으로 채우지 않는다 */
function orUnknown(value: string): string {
  return value.trim().length > 0 ? value : "미확인";
}

/**
 * tenorDays·fundingGapDays 는 buildDealFacts 에서 값이 없으면 0 으로 접힌다
 * (eligibility.ts 의 `?? 0` / fundingGapDays() 폴백). 그 0 은 "확인된 0일"이 아니라
 * "모름"이므로, 여기서 되짚어 "미확인"으로 되돌린다. 무역금융 거래에서 만기·자금공백이
 * 정말로 0일인 경우는 실질적으로 없다 — 있다면 그 자체가 특기할 사실이라 상품 원문
 * 대조보다 우선순위가 낮다.
 */
function daysOrUnknown(days: number): string {
  return days > 0 ? `${days}일` : "미확인";
}

function dealContextOf(facts: DealFacts): string {
  const parts = [
    `${DIRECTION_LABEL[facts.direction]} 거래`,
    `단계는 ${STAGE_LABEL[facts.stage]}`,
    `통화는 ${orUnknown(facts.currency)}`,
    `계약금액은 ${orUnknown(facts.currency)} ${facts.amount.toLocaleString("en-US")}`,
    `만기는 ${daysOrUnknown(facts.tenorDays)}`,
    `결제방식은 ${orUnknown(facts.paymentMethod)}`,
    `목적지 국가는 ${orUnknown(facts.destinationCountry)}`,
    `기업규모는 ${COMPANY_SIZE_LABEL[facts.companySize]}`,
    `선적부터 결제까지 자금공백은 ${daysOrUnknown(facts.fundingGapDays)}`,
    `순노출은 USD ${facts.netExposureUsd.toLocaleString("en-US")}`,
    `보유 서류는 ${facts.documentTypes.length > 0 ? facts.documentTypes.join(", ") : "미확인"}`,
    `중대 하자는 ${facts.criticalDiscrepancyCount}건`,
  ];
  return `${parts.join(" · ")}입니다.`;
}

function toItem(product: RecalledProduct, index: number): ProductPackItem {
  return {
    key: `P${index + 1}`,
    productId: product.productId,
    productName: product.productName,
    provider: product.provider,
    // 원문은 자르지 않는다 — 잘리면 그 안의 조건이 스크리너에게 보이지 않는다.
    bodyText: product.bodyText,
    sourceUrl: product.sourceUrl,
    effectiveFrom: product.effectiveFrom,
    effectiveTo: product.effectiveTo,
  };
}

export function buildScreeningPacks(
  products: RecalledProduct[],
  facts: DealFacts,
): ScreeningPack[] {
  const dealContext = dealContextOf(facts);

  const byCategory = new Map<string, RecalledProduct[]>();
  for (const product of products) {
    const list = byCategory.get(product.category);
    if (list) {
      list.push(product);
    } else {
      byCategory.set(product.category, [product]);
    }
  }

  const packs: ScreeningPack[] = [];
  for (const [category, items] of byCategory) {
    // 빈 카테고리는 애초에 map 에 들어오지 않으므로 여기서 items.length === 0 은
    // 발생하지 않는다 — 방어적으로만 남겨둔다.
    if (items.length === 0) continue;
    packs.push({
      category,
      dealContext,
      items: items.map(toItem),
    });
  }

  return packs;
}
