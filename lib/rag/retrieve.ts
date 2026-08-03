/**
 * 근거 검색 — pgvector 하이브리드 + Corrective 루프.
 * design/05-rules-and-knowledge §6, 04-agent-graph §5
 *
 * 두 가지 원칙:
 *  1. **유효일 필터는 WHERE 절이다.** 사후 필터가 아니다.
 *     만료된 근거가 검색 결과에 들어왔다가 걸러지는 구조면, 한 번의 실수로 새어나간다.
 *  2. **모를 때 멈춘다(abstain).** 검색 품질이 낮으면 답을 다듬지 말고 검색 전략을 바꾸고,
 *     그래도 안 되면 무엇이 부족한지 알려준다. abstain 은 실패가 아니라 기능이다.
 */
import { getSql } from "@/lib/db";
import { env, openaiConfigured } from "@/lib/env";
import { getOpenAI } from "@/lib/llm/client";

export type DocGroup =
  | "kb_product"
  | "ksure_product"
  | "regulation"
  | "policy_notice"
  | "fx_guide";

export interface RetrievedChunk {
  chunkId: string;
  title: string;
  text: string;
  clauseRef: string | null;
  sourceId: string;
  docGroup: DocGroup;
  effectiveFrom: string;
  effectiveTo: string | null;
  /** 0~1. 벡터 유사도 또는 융합 점수 */
  score: number;
  matchedBy: "vector" | "text" | "both";
}

export interface RetrieveResult {
  chunks: RetrievedChunk[];
  /** 검색 품질이 낮아 답을 보류해야 하는가 */
  abstain: boolean;
  /** 실행된 corrective 라운드 기록 — UI·감사에 노출한다 */
  rounds: { strategy: string; topScore: number; margin: number; hits: number }[];
  /** abstain 일 때 사용자에게 안내할 내용 */
  guidance?: string;
}

/**
 * 보류 판정용 신호.
 *  top    — 최대 유사도 (절대 관련성)
 *  margin — 1위와 2~5위 평균의 차 (변별력)
 *
 * 관련 질의는 특정 chunk 가 도드라지고, 범위 밖 질의는 전체가 평평하다.
 * 절대 점수 분포만으로는 둘이 겹치므로 두 신호를 함께 본다.
 * (임계값 근거: scripts/rag-eval.ts — 정상 27건 / 범위밖 5건 실측)
 */
function signals(scores: number[]): { top: number; margin: number } {
  if (scores.length === 0) return { top: 0, margin: 0 };
  const sorted = [...scores].sort((a, b) => b - a);
  const tail = sorted.slice(1, 5);
  const tailMean = tail.length ? tail.reduce((a, b) => a + b, 0) / tail.length : 0;
  return { top: sorted[0], margin: sorted[0] - tailMean };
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

/** 벡터 검색 — 유효일·그룹 필터를 WHERE 절에서 적용한다 */
async function vectorSearch(
  vector: number[],
  filters: { docGroup?: DocGroup | null },
  k: number,
): Promise<RetrievedChunk[]> {
  const sql = getSql();
  const vec = `[${vector.join(",")}]`;

  const rows = await sql<
    {
      chunk_id: string;
      title: string;
      text: string;
      clause_ref: string | null;
      source_id: string;
      doc_group: DocGroup;
      effective_from: string;
      effective_to: string | null;
      score: number;
    }[]
  >`
    SELECT chunk_id, title, text, clause_ref, source_id, doc_group,
           to_char(effective_from, 'YYYY-MM-DD') AS effective_from,
           to_char(effective_to, 'YYYY-MM-DD') AS effective_to,
           1 - (embedding <=> ${vec}::vector) AS score
    FROM corpus
    WHERE effective_from <= CURRENT_DATE
      AND (effective_to IS NULL OR effective_to >= CURRENT_DATE)
      AND (${filters.docGroup ?? null}::text IS NULL OR doc_group = ${filters.docGroup ?? null})
    ORDER BY embedding <=> ${vec}::vector
    LIMIT ${k}`;

  return rows.map((r) => ({
    chunkId: r.chunk_id,
    title: r.title,
    text: r.text,
    clauseRef: r.clause_ref,
    sourceId: r.source_id,
    docGroup: r.doc_group,
    effectiveFrom: r.effective_from,
    effectiveTo: r.effective_to,
    score: Number(r.score),
    matchedBy: "vector" as const,
  }));
}

/** 전문 검색 — 조항 번호·상품명 같은 정확 매칭을 벡터가 놓칠 때 보완한다 */
async function textSearch(
  query: string,
  filters: { docGroup?: DocGroup | null },
  k: number,
): Promise<RetrievedChunk[]> {
  const sql = getSql();
  const terms = query
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((t) => t.length > 1)
    .slice(0, 8);
  if (terms.length === 0) return [];

  const pattern = terms.join(" | ");

  const rows = await sql<
    {
      chunk_id: string;
      title: string;
      text: string;
      clause_ref: string | null;
      source_id: string;
      doc_group: DocGroup;
      effective_from: string;
      effective_to: string | null;
      score: number;
    }[]
  >`
    SELECT chunk_id, title, text, clause_ref, source_id, doc_group,
           to_char(effective_from, 'YYYY-MM-DD') AS effective_from,
           to_char(effective_to, 'YYYY-MM-DD') AS effective_to,
           ts_rank(to_tsvector('simple', title || ' ' || text),
                   to_tsquery('simple', ${pattern})) AS score
    FROM corpus
    WHERE effective_from <= CURRENT_DATE
      AND (effective_to IS NULL OR effective_to >= CURRENT_DATE)
      AND (${filters.docGroup ?? null}::text IS NULL OR doc_group = ${filters.docGroup ?? null})
      AND to_tsvector('simple', title || ' ' || text) @@ to_tsquery('simple', ${pattern})
    ORDER BY score DESC
    LIMIT ${k}`;

  return rows.map((r) => ({
    chunkId: r.chunk_id,
    title: r.title,
    text: r.text,
    clauseRef: r.clause_ref,
    sourceId: r.source_id,
    docGroup: r.doc_group,
    effectiveFrom: r.effective_from,
    effectiveTo: r.effective_to,
    score: Number(r.score),
    matchedBy: "text" as const,
  }));
}

/** Reciprocal Rank Fusion — 점수 스케일이 다른 두 결과를 순위로 융합한다 */
function fuse(vector: RetrievedChunk[], text: RetrievedChunk[], k = 60): RetrievedChunk[] {
  const scores = new Map<string, { chunk: RetrievedChunk; rrf: number; sources: Set<string> }>();

  const add = (list: RetrievedChunk[]) => {
    list.forEach((chunk, rank) => {
      const entry = scores.get(chunk.chunkId);
      const rrf = 1 / (k + rank + 1);
      if (entry) {
        entry.rrf += rrf;
        entry.sources.add(chunk.matchedBy);
        // 벡터 점수는 사람이 읽을 수 있는 유사도라 그쪽을 남긴다
        if (chunk.matchedBy === "vector") entry.chunk = chunk;
      } else {
        scores.set(chunk.chunkId, { chunk, rrf, sources: new Set([chunk.matchedBy]) });
      }
    });
  };

  add(vector);
  add(text);

  return [...scores.values()]
    .sort((a, b) => b.rrf - a.rrf)
    .map(({ chunk, sources }) => ({
      ...chunk,
      matchedBy: sources.size > 1 ? ("both" as const) : chunk.matchedBy,
    }));
}

export interface RetrieveOptions {
  docGroup?: DocGroup | null;
  k?: number;
  /** 거래 맥락 — corrective 라운드에서 질의에 주입한다 */
  dealKeywords?: string[];
}

/**
 * 검색 실행.
 *
 * 라운드 0: 원 질의
 * 라운드 1: 거래 조건 키워드를 주입해 재검색 (query rewrite)
 * 라운드 2: 상위기관 소스로 index 전환 (KB 상품 → 규정)
 * 실패    : abstain — 부족한 정보와 확인 기관을 안내한다
 */
export async function retrieve(
  query: string,
  options: RetrieveOptions = {},
): Promise<RetrieveResult> {
  const k = options.k ?? env.rag.topK;
  const rounds: RetrieveResult["rounds"] = [];

  const strategies: { name: string; query: string; docGroup: DocGroup | null }[] = [
    { name: "original", query, docGroup: options.docGroup ?? null },
  ];

  if (options.dealKeywords?.length) {
    strategies.push({
      name: "query_rewrite",
      query: `${query} ${options.dealKeywords.join(" ")}`,
      docGroup: options.docGroup ?? null,
    });
  }
  strategies.push({ name: "regulation_fallback", query, docGroup: "regulation" });

  let best: RetrievedChunk[] = [];
  let bestTop = 0;
  let bestMargin = 0;

  for (let i = 0; i < Math.min(strategies.length, env.rag.maxCorrectiveRounds + 1); i += 1) {
    const s = strategies[i];
    const vector = await embedQuery(s.query);

    const [vectorHits, textHits] = await Promise.all([
      vector ? vectorSearch(vector, { docGroup: s.docGroup }, k) : Promise.resolve([]),
      textSearch(s.query, { docGroup: s.docGroup }, k),
    ]);

    const fused = fuse(vectorHits, textHits).slice(0, k);
    // RRF 는 순위를 융합하므로 1위 항목이 최고 유사도를 갖지 않을 수 있다.
    // 보류 판정은 결과 전체의 최대 유사도로 한다 (1위 점수로 하면 정답을 찾고도 보류한다).
    const { top: topScore, margin } = signals(fused.map((c) => c.score));
    rounds.push({
      strategy: s.name,
      topScore: Math.round(topScore * 1000) / 1000,
      margin: Math.round(margin * 1000) / 1000,
      hits: fused.length,
    });

    if (fused.length > best.length || topScore > bestTop) {
      best = fused;
      bestTop = topScore;
      bestMargin = margin;
    }
    if (topScore >= env.rag.minScore && margin >= env.rag.minMargin && fused.length > 0) break;
  }

  // 두 신호를 모두 본다. 임계값은 scripts/rag-eval.ts 의 실측으로 정했다.
  const abstain =
    best.length === 0 || bestTop < env.rag.minScore || bestMargin < env.rag.minMargin;

  return {
    chunks: best,
    abstain,
    rounds,
    guidance: abstain
      ? "관련 근거를 충분히 찾지 못했습니다. 거래 조건(결제방식·통화·거래단계)을 더 알려주시거나, " +
        "해당 기관(KB 외환 상담 · K-SURE · 개설은행)에 직접 확인이 필요합니다."
      : undefined,
  };
}
