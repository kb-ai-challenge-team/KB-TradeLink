/**
 * 카탈로그 상품 — 게이트 없는 후보.
 * docs/superpowers/specs/2026-08-03-agent-first-product-recommendation-design.md §4
 */
export interface CatalogProduct {
  product_id: string;
  product_name: string;
  provider: string;
  category: string;
  stage: string;
  /** 수집 출처. 기존 13개 이전분은 null */
  source_url: string | null;
  /** 상품 안내 원문 */
  body_text: string;
  action_meta: {
    expected_effect?: string;
    cost_note?: string;
    required_documents?: string[];
    application_channel?: string;
    deadline_rule?: string;
  };
  is_illustrative: boolean;
  final_authority: string;
  effective_from: string;
  effective_to: string | null;
}
