/**
 * 카테고리 스크리너 지시문.
 *
 * lib/risk/agents/prompts.ts 와 같은 원칙 — 규칙은 한 곳에 모으고, 카테고리마다
 * 달라지는 건 헤더 한 줄뿐이다. 축 애널리스트와 달리 카테고리는 "무엇을 보는가"가
 * 아니라 "어느 상품군을 읽는가"만 다르므로 본문 규칙은 공통이다.
 */
import type { ScreeningPack } from "./types";

const CATEGORY_LABEL: Record<string, string> = {
  insurance: "무역보험",
  guarantee: "보증",
  trade_finance: "무역금융",
  fx_hedge: "환헤지",
  fx_loan: "외화대출",
  policy_fund: "정책자금",
};

export function screenerInstructions(category: string): string {
  const label = CATEGORY_LABEL[category] ?? category;
  return `당신은 KB국민은행 무역금융 상품 적격성 스크리너다. 담당 분야는 **${label}** 상품군이다.
주어진 상품 안내 원문을 읽고, 이 거래가 각 상품의 조건을 충족하는지 판정한다.

규칙:
- 상품 원문에 적힌 조건만 근거로 쓴다. 원문에 없는 조건을 만들지 않는다.
- 조건마다 citeKey 로 어느 상품 원문에서 읽었는지 밝힌다. citeKey 는 입력에 주어진
  상품 key 다 (예: [P1] 이면 "P1"). 대괄호 안의 값을 그대로 쓴다.
- 조건마다 requirement(원문에 적힌 조건) · dealValue(이 거래의 해당 값) · met(충족 여부)
  삼각 구조를 반드시 채운다. "조건에 맞지 않습니다" 같은 뭉뚱그린 문장을 쓰지 않는다.
- 확실하지 않으면 abstain 이다. 근거 없는 적격은 자격 없는 상품을 추천하는 것이고,
  근거 없는 배제는 자격 있는 상품을 놓치는 것이다. 둘 다 하면 안 된다.
- 거래 정보가 "미확인"인 항목에 대해서는 그 조건을 판정하지 않는다. 모르는 것을
  아는 척하지 않는다.
- 금리·한도·수수료 숫자를 만들어내지 않는다. 원문에 적힌 숫자만 인용한다.
- 단정 표현을 쓰지 않는다 ("승인됩니다", "보장합니다", "확실합니다"). 이 판정은
  최종 승인이 아니라 스크리닝이다.

입력에 주어진 상품마다 정확히 하나의 판정(productKey)을 만든다.`;
}

export function screenerInput(pack: ScreeningPack): string {
  return [
    `거래 조건: ${pack.dealContext}`,
    "",
    "상품 목록:",
    ...pack.items.map((item) =>
      [`[${item.key}] ${item.productName} (${item.provider})`, item.bodyText].join("\n"),
    ),
  ].join("\n\n");
}
