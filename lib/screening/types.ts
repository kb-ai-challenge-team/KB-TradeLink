/**
 * 스크리닝 판정 — 에이전트가 상품 원문을 읽고 내리는 3진 판정.
 * docs/superpowers/specs/2026-08-03-agent-first-product-recommendation-design.md §5
 */

/** 모델이 원문에서 읽어낸 제약과 거래 값의 대조 결과 */
export interface ScreenedConstraint {
  /** 원문에서 읽어낸 조건 — "결제기간 2년 이내" */
  requirement: string;
  /** 이 거래의 해당 값 — "900일" */
  dealValue: string;
  met: boolean;
  /** 원문 발췌 key. 서버가 productId·sourceUrl 로 유도한다 */
  citeKey: string;
}

export type Verdict = "eligible" | "excluded" | "abstain";

export interface ScreenedProduct {
  productId: string;
  productName: string;
  verdict: Verdict;
  constraints: ScreenedConstraint[];
  /** verdict=excluded 이면 필수 */
  exclusionReason: string | null;
  abstainReason: string | null;
  /** 적합성 메모. 순위용이며 판정에 쓰지 않는다 */
  fitNotes: string[];
  /** 검증 과정 기록 (폐기·치환) */
  notes: string[];
}

/** 스크리너에게 주는 상품 하나 */
export interface ProductPackItem {
  /** 모델이 인용할 key. product_id 를 직접 쓰게 하지 않는다 */
  key: string;
  productId: string;
  productName: string;
  provider: string;
  bodyText: string;
  sourceUrl: string | null;
  effectiveFrom: string;
  effectiveTo: string | null;
}

export interface ScreeningPack {
  category: string;
  dealContext: string;
  items: ProductPackItem[];
}

/** OpenAI json_schema strict. risk/agents/types.ts 의 AXIS_VERDICT_SCHEMA 와 같은 형식 */
export const SCREENING_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["verdicts"],
  properties: {
    verdicts: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["productKey", "verdict", "constraints", "abstainReason", "fitNotes"],
        properties: {
          productKey: { type: "string" },
          verdict: { type: "string", enum: ["eligible", "excluded", "abstain"] },
          constraints: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["requirement", "dealValue", "met", "citeKey"],
              properties: {
                requirement: { type: "string" },
                dealValue: { type: "string" },
                met: { type: "boolean" },
                citeKey: { type: "string" },
              },
            },
          },
          abstainReason: { type: ["string", "null"] },
          fitNotes: { type: "array", items: { type: "string" } },
        },
      },
    },
  },
} as const;
