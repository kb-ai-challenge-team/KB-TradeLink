/**
 * 상품 리콜 — 벡터 + 전문 검색 하이브리드.
 *
 * corpus 검색(retrieve.ts)과 파일을 나눈 이유: 코퍼스는 **근거**, 상품은 **후보**다.
 * 근거 검색은 관련성이 낮으면 보류(abstain)하는 게 맞지만, 후보 검색은 보류하면
 * 추천이 통째로 사라진다. 두 검색의 실패 처리가 반대라 같은 함수에 둘 수 없다.
 *
 * ⚠️ 여기서 놓친 상품은 뒤 단계에서 복구되지 않는다. 정밀도보다 재현율이다.
 */
import { getSql } from "@/lib/db";
import { env, openaiConfigured } from "@/lib/env";
import { getOpenAI } from "@/lib/llm/client";
import type { DealFacts } from "@/lib/rules/eligibility";
import { buildProductQuery } from "./product-query";

export interface RecalledProduct {
  productId: string;
  productName: string;
  provider: string;
  category: string;
  stage: string;
  sourceUrl: string | null;
  bodyText: string;
  actionMeta: Record<string, unknown>;
  isIllustrative: boolean;
  finalAuthority: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  score: number;
  matchedBy: "vector" | "text" | "both";
}

export interface RecallResult {
  products: RecalledProduct[];
  /** 실행된 질의 — 감사·디버깅에 노출한다 */
  query: string;
  /** 임베딩 없이 전문 검색만 돌았는가 */
  textOnly: boolean;
}

export interface RecallOptions {
  k?: number;
  /** 카테고리별 상한. 한 카테고리가 결과를 독점하는 것을 막는다 */
  perCategory?: number;
}

interface Row {
  product_id: string;
  product_name: string;
  provider: string;
  category: string;
  stage: string;
  source_url: string | null;
  body_text: string;
  action_meta: Record<string, unknown> | string;
  is_illustrative: boolean;
  final_authority: string;
  effective_from: string;
  effective_to: string | null;
  score: number;
}

function toProduct(r: Row, matchedBy: RecalledProduct["matchedBy"]): RecalledProduct {
  return {
    productId: r.product_id,
    productName: r.product_name,
    provider: r.provider,
    category: r.category,
    stage: r.stage,
    sourceUrl: r.source_url,
    bodyText: r.body_text,
    actionMeta: typeof r.action_meta === "string" ? JSON.parse(r.action_meta) : r.action_meta,
    isIllustrative: r.is_illustrative,
    finalAuthority: r.final_authority,
    effectiveFrom: r.effective_from,
    effectiveTo: r.effective_to,
    score: Number(r.score),
    matchedBy,
  };
}

async function embedQuery(query: string): Promise<number[] | null> {
  if (!openaiConfigured()) return null;
  try {
    const response = await getOpenAI().embeddings.create({
      model: env.openai.embeddingModel,
      input: query,
    });
    return response.data[0].embedding;
  } catch {
    return null;
  }
}

/**
 * 유효일 필터는 WHERE 절이다 — 사후 필터가 아니다.
 *
 * 컬럼 목록을 textSearch 와 중복해서 쓴다. retrieve.ts 도 같은 방식이며,
 * postgres-js 템플릿에 문자열 조각을 끼워 넣는 것보다 안전하다.
 */
async function vectorSearch(vector: number[], k: number): Promise<RecalledProduct[]> {
  const sql = getSql();
  const vec = `[${vector.join(",")}]`;

  const rows = await sql<Row[]>`
    SELECT product_id, product_name, provider, category, stage, source_url,
           body_text, action_meta, is_illustrative, final_authority,
           to_char(effective_from, 'YYYY-MM-DD') AS effective_from,
           to_char(effective_to, 'YYYY-MM-DD') AS effective_to,
           1 - (embedding <=> ${vec}::vector) AS score
    FROM products
    WHERE effective_from <= CURRENT_DATE
      AND (effective_to IS NULL OR effective_to >= CURRENT_DATE)
    ORDER BY embedding <=> ${vec}::vector
    LIMIT ${k}`;

  return rows.map((r) => toProduct(r, "vector"));
}

async function textSearch(query: string, k: number): Promise<RecalledProduct[]> {
  const sql = getSql();
  // retrieve.ts(corpus 검색)는 이 필터를 `length > 1` 로 둔다 — 조항 번호
  // 위주 corpus 에서는 1글자 토큰이 노이즈다. 여기서는 다르게 간다: 이 query
  // 문자열은 사용자 자유입력이 아니라 buildProductQuery() 가 닫힌 어휘로
  // 기계 생성한다("선적 전"/"선적 후", "인수인도 D/A" 등). STAGE_LABEL·
  // METHOD_LABEL 에 1글자 형태소(전/후)가 실제 변별 신호로 들어 있어서,
  // length > 1 로 자르면 선적전/선적후 질의가 동일한 질의로 붕괴한다.
  // 빈 문자열만 걸러내고 나머지는 살린다.
  const terms = query
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((t) => t.length > 0)
    .slice(0, 20);
  if (terms.length === 0) return [];

  const pattern = terms.join(" | ");

  const rows = await sql<Row[]>`
    SELECT product_id, product_name, provider, category, stage, source_url,
           body_text, action_meta, is_illustrative, final_authority,
           to_char(effective_from, 'YYYY-MM-DD') AS effective_from,
           to_char(effective_to, 'YYYY-MM-DD') AS effective_to,
           ts_rank(to_tsvector('simple', product_name || ' ' || body_text),
                   to_tsquery('simple', ${pattern})) AS score
    FROM products
    WHERE effective_from <= CURRENT_DATE
      AND (effective_to IS NULL OR effective_to >= CURRENT_DATE)
      AND to_tsvector('simple', product_name || ' ' || body_text)
          @@ to_tsquery('simple', ${pattern})
    ORDER BY score DESC
    LIMIT ${k}`;

  return rows.map((r) => toProduct(r, "text"));
}

/** Reciprocal Rank Fusion — 점수 스케일이 다른 두 결과를 순위로 융합한다 */
function fuse(vector: RecalledProduct[], text: RecalledProduct[], k = 60): RecalledProduct[] {
  const scores = new Map<
    string,
    { product: RecalledProduct; rrf: number; sources: Set<string> }
  >();

  const add = (list: RecalledProduct[]) => {
    list.forEach((product, rank) => {
      const entry = scores.get(product.productId);
      const rrf = 1 / (k + rank + 1);
      if (entry) {
        entry.rrf += rrf;
        entry.sources.add(product.matchedBy);
        if (product.matchedBy === "vector") entry.product = product;
      } else {
        scores.set(product.productId, { product, rrf, sources: new Set([product.matchedBy]) });
      }
    });
  };

  add(vector);
  add(text);

  return [...scores.values()]
    .sort((a, b) => b.rrf - a.rrf)
    .map(({ product, rrf, sources }) => ({
      ...product,
      score: rrf,
      matchedBy: sources.size > 1 ? ("both" as const) : product.matchedBy,
    }));
}

/** 한 카테고리가 결과를 독점하지 않도록 상한을 건다 */
function capPerCategory(products: RecalledProduct[], cap: number): RecalledProduct[] {
  const counts = new Map<string, number>();
  const out: RecalledProduct[] = [];

  for (const p of products) {
    const n = counts.get(p.category) ?? 0;
    if (n >= cap) continue;
    counts.set(p.category, n + 1);
    out.push(p);
  }

  return out;
}

export async function recallProducts(
  facts: DealFacts,
  options: RecallOptions = {},
): Promise<RecallResult> {
  const k = options.k ?? 20;
  const query = buildProductQuery(facts);

  // 넉넉히 뽑고 융합·상한 후 자른다 — 상한이 결과를 비우면 안 된다
  const pool = k * 3;

  const vector = await embedQuery(query);
  const [vectorHits, textHits] = await Promise.all([
    vector ? vectorSearch(vector, pool) : Promise.resolve([]),
    textSearch(query, pool),
  ]);

  let fused = fuse(vectorHits, textHits);
  if (options.perCategory) fused = capPerCategory(fused, options.perCategory);

  return {
    products: fused.slice(0, k),
    query,
    textOnly: vector === null,
  };
}
