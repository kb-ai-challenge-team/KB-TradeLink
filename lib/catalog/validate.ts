/**
 * 카탈로그 검증 — 적재 전에 막는 문지기.
 *
 * body_text 는 앞으로 스크리닝 에이전트의 유일한 판정 근거다. 조건이 없는 상품이
 * 후보에 오르면 에이전트는 판정할 근거 없이 보류만 내놓는다. 누락보다 나쁘다.
 *
 * 모드가 둘인 이유: YAML 이전분은 source_url 이 없는 것이 정상이고(원천이 저장소 안이다),
 * 조사 수집분은 출처가 없으면 검증할 방법이 없다.
 */
import type { CatalogProduct } from "./types";

export type ValidationMode = "collected" | "merged";

export interface ValidationIssue {
  productId: string;
  field: string;
  message: string;
}

/** products 테이블의 CHECK 제약과 같은 값이어야 한다 (supabase/schema.sql) */
const CATEGORIES = new Set([
  "trade_finance",
  "fx_hedge",
  "guarantee",
  "insurance",
  "policy_fund",
  "fx_loan",
]);
const STAGES = new Set(["pre_shipment", "post_shipment", "import", "fx", "policy"]);

/** 기존 13개의 최소 길이가 221자다. 150 은 넉넉한 하한이다. */
const MIN_BODY_LENGTH = 150;

export function validateCatalog(
  products: CatalogProduct[],
  mode: ValidationMode,
  today = new Date(),
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const seen = new Set<string>();
  /*
   * UTC 로 비교한다. 로컬(KST)이 아니다.
   *
   * 이 시스템의 "오늘" 권위는 DB 의 CURRENT_DATE 이고 Supabase 는 UTC 다.
   * lib/rag/recall.ts 의 두 검색 함수가 `effective_from <= CURRENT_DATE` 로 거른다.
   * 검증기가 로컬을 쓰면 KST 00:00~09:00 사이에 "검증은 통과했는데 리콜에서 사라지는"
   * 상품이 생긴다. lib/rules/engine.ts:138 도 같은 이유로 UTC 다.
   */
  const day = today.toISOString().slice(0, 10);

  for (const p of products) {
    const id = p.product_id || "(id 없음)";
    const add = (field: string, message: string) => issues.push({ productId: id, field, message });

    if (!p.product_id?.trim()) add("product_id", "product_id 가 비어 있습니다");
    else if (seen.has(p.product_id)) add("product_id", `product_id 가 중복됩니다: ${p.product_id}`);
    else seen.add(p.product_id);

    if (!p.product_name?.trim()) add("product_name", "product_name 이 비어 있습니다");
    if (!p.provider?.trim()) add("provider", "provider 가 비어 있습니다");
    if (!p.final_authority?.trim()) add("final_authority", "final_authority 가 비어 있습니다");

    if (!CATEGORIES.has(p.category)) {
      add("category", `category 가 CHECK 제약 밖입니다: ${p.category}`);
    }
    if (!STAGES.has(p.stage)) {
      add("stage", `stage 가 CHECK 제약 밖입니다: ${p.stage}`);
    }

    if (mode === "collected" && !p.source_url?.trim()) {
      add("source_url", "수집분은 source_url 이 필수입니다");
    }

    const body = p.body_text ?? "";
    if (body.length < MIN_BODY_LENGTH) {
      add("body_text", `body_text 가 ${MIN_BODY_LENGTH}자 미만입니다 (${body.length}자)`);
    }
    if (!body.includes("[적격 조건]")) {
      add("body_text", "body_text 에 [적격 조건] 절이 없습니다 — 판정 근거가 없는 상품입니다");
    }

    if (!p.effective_from?.trim()) {
      add("effective_from", "effective_from 이 비어 있습니다");
    } else if (p.effective_from > day) {
      add("effective_from", `effective_from 이 미래입니다: ${p.effective_from}`);
    }

    if (p.effective_to && p.effective_to < p.effective_from) {
      add("effective_to", "effective_to 가 effective_from 보다 앞섭니다");
    }
  }

  return issues;
}
