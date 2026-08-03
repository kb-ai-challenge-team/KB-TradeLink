/**
 * Drizzle 스키마 — design/supabase-schema.sql 과 1:1 대응.
 * SQL 을 먼저 적용한 뒤(`db:push` 또는 Supabase SQL Editor) 이 파일로 타입 안전하게 접근한다.
 */
import {
  bigserial,
  boolean,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  real,
  numeric,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  vector,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

import type { DealTwin } from "@/lib/models/deal-twin";

/** 거래 — DealTwin 을 jsonb 통째로 보관 (02-data-model) */
export const deals = pgTable(
  "deals",
  {
    dealId: text("deal_id").primaryKey(),
    companyName: text("company_name"),
    direction: text("direction"),
    state: text("state").notNull().default("INTAKE"),
    twin: jsonb("twin").$type<DealTwin>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("idx_deals_updated").on(t.updatedAt.desc())],
);

/** 근거 — Evidence Drawer 의 서빙 대상. 불변조건 I1 의 저장소 */
export const evidence = pgTable(
  "evidence",
  {
    evidenceId: text("evidence_id").primaryKey(),
    dealId: text("deal_id").references(() => deals.dealId, { onDelete: "cascade" }),
    kind: text("kind").notNull(), // document | corpus | api | computation | rule
    title: text("title").notNull(),
    snippet: text("snippet"),

    documentId: text("document_id"),
    page: integer("page"),
    bbox: real("bbox").array(),

    corpusChunkId: text("corpus_chunk_id"),
    clauseRef: text("clause_ref"),

    /** kind=computation — Drawer 에서 수식 그대로 렌더한다 */
    formula: text("formula"),
    inputs: jsonb("inputs").$type<Record<string, number>>(),

    ruleId: text("rule_id"),

    // Provenance (데이터 계약)
    sourceId: text("source_id").notNull(),
    asOf: timestamp("as_of", { withTimezone: true }),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }),
    effectiveFrom: date("effective_from"),
    effectiveTo: date("effective_to"),
    unit: text("unit"),
    basis: text("basis"),
    qualityFlag: text("quality_flag").notNull().default("ok"),
    license: text("license").notNull().default("public"),
    finalAuthority: text("final_authority"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("idx_evidence_deal").on(t.dealId), index("idx_evidence_kind").on(t.kind)],
);

/** 문서 — 원본은 Supabase Storage, 여기엔 메타 + 추출 필드 */
export const documents = pgTable(
  "documents",
  {
    documentId: text("document_id").primaryKey(),
    dealId: text("deal_id").references(() => deals.dealId, { onDelete: "cascade" }),
    docType: text("doc_type").notNull(),
    filename: text("filename").notNull(),
    storageKey: text("storage_key"),
    pageCount: integer("page_count"),
    version: integer("version").notNull().default(1),
    fields: jsonb("fields").notNull().default(sql`'[]'::jsonb`),
    uploadedAt: timestamp("uploaded_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("idx_documents_deal").on(t.dealId)],
);

/**
 * 환율 — 토스증권 Open API 적재분.
 * 앱은 토스를 직접 호출하지 않고 이 테이블만 읽는다 (09 §3.4).
 *   kind='spot'  5분 폴링 스냅샷
 *   kind='daily' dateTime 백필 → 부트스트랩 시뮬레이션 입력
 */
export const fxRates = pgTable(
  "fx_rates",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    pair: text("pair").notNull(),
    kind: text("kind").notNull(),
    rate: numeric("rate", { precision: 18, scale: 6, mode: "number" }).notNull(),
    midRate: numeric("mid_rate", { precision: 18, scale: 6, mode: "number" }),
    basisPoint: numeric("basis_point", { precision: 18, scale: 6, mode: "number" }),
    changeType: text("change_type"),
    validFrom: timestamp("valid_from", { withTimezone: true }),
    validUntil: timestamp("valid_until", { withTimezone: true }),
    observedOn: date("observed_on"),
    sourceId: text("source_id").notNull().default("TOSS_OPENAPI"),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("idx_fx_latest").on(t.pair, t.kind, t.fetchedAt.desc()),
    uniqueIndex("idx_fx_daily_unique").on(t.pair, t.observedOn).where(sql`kind = 'daily'`),
  ],
);

/**
 * 외부 API 토큰.
 * ⚠️ 토스는 client 당 유효 access_token 이 1개다. 새로 발급하면 기존 토큰이 죽는다.
 * 이 행을 FOR UPDATE 로 잠가 발급을 직렬화한다 (09 §3.2③).
 */
export const apiTokens = pgTable("api_tokens", {
  provider: text("provider").primaryKey(),
  accessToken: text("access_token").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  issuedAt: timestamp("issued_at", { withTimezone: true }).notNull().defaultNow(),
});

/** 근거 코퍼스 — pgvector. 임베딩은 빌드타임 계산 후 적재(런타임 호출 0회) */
export const corpus = pgTable(
  "corpus",
  {
    chunkId: text("chunk_id").primaryKey(),
    text: text("text").notNull(),
    title: text("title").notNull(),
    clauseRef: text("clause_ref"),
    sourceId: text("source_id").notNull(),
    docGroup: text("doc_group").notNull(),
    language: text("language").notNull().default("ko"),
    countries: text("countries").array(),
    products: text("products").array(),
    /** ⚠️ 유효일 없는 chunk 는 적재하지 않는다. 근거가 아니다. */
    effectiveFrom: date("effective_from").notNull(),
    effectiveTo: date("effective_to"),
    asOf: timestamp("as_of", { withTimezone: true }).notNull(),
    license: text("license").notNull().default("public"),
    embedding: vector("embedding", { dimensions: 1536 }).notNull(),
  },
  (t) => [
    index("idx_corpus_embedding").using("ivfflat", t.embedding.op("vector_cosine_ops")),
    index("idx_corpus_group").on(t.docGroup),
    index("idx_corpus_effective").on(t.effectiveFrom, t.effectiveTo),
  ],
);

/**
 * 상품 카탈로그 — 에이전트 우선 추천의 후보 원천.
 *
 * `product_rules` 와 달리 게이트를 갖지 않는다. 판정 근거는 `body_text` 원문이고,
 * 스크리닝 에이전트가 그 원문을 읽어 적격성을 판정한다
 * (docs/superpowers/specs/2026-08-03-agent-first-product-recommendation-design.md §4).
 *
 * ⚠️ 유효일 없는 상품은 적재하지 않는다. corpus 와 같은 원칙이다.
 */
export const products = pgTable(
  "products",
  {
    productId: text("product_id").primaryKey(),
    productName: text("product_name").notNull(),
    provider: text("provider").notNull(),
    category: text("category").notNull(),
    stage: text("stage").notNull(),
    /** 수집 출처. "이 상품이 실재하는가"에 답하는 필드 */
    sourceUrl: text("source_url"),
    /** 상품 안내 원문. 조건이 자연어로 들어 있는 그대로 */
    bodyText: text("body_text").notNull(),
    /** 필요서류·신청채널·기대효과 */
    actionMeta: jsonb("action_meta").notNull().default(sql`'{}'::jsonb`),
    isIllustrative: boolean("is_illustrative").notNull().default(true),
    finalAuthority: text("final_authority").notNull(),
    effectiveFrom: date("effective_from").notNull(),
    effectiveTo: date("effective_to"),
    embedding: vector("embedding", { dimensions: 1536 }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("idx_products_embedding").using("ivfflat", t.embedding.op("vector_cosine_ops")),
    index("idx_products_category").on(t.category, t.stage),
    index("idx_products_effective").on(t.effectiveFrom, t.effectiveTo),
  ],
);

/** 상품 적격성 규칙 — data/products/*.yaml 적재분 (05-rules-and-knowledge) */
export const productRules = pgTable(
  "product_rules",
  {
    productId: text("product_id").primaryKey(),
    productName: text("product_name").notNull(),
    provider: text("provider").notNull(),
    category: text("category").notNull(),
    stage: text("stage").notNull(),
    /** 조건이 설계 예시임을 UI 에 표시 */
    isIllustrative: boolean("is_illustrative").notNull().default(true),
    gates: jsonb("gates").notNull().default(sql`'[]'::jsonb`),
    softConditions: jsonb("soft_conditions").notNull().default(sql`'[]'::jsonb`),
    scoring: jsonb("scoring").notNull().default(sql`'{}'::jsonb`),
    action: jsonb("action").notNull().default(sql`'{}'::jsonb`),
    evidenceRefs: text("evidence_refs").array(),
    effectiveFrom: date("effective_from").notNull(),
    effectiveTo: date("effective_to"),
    finalAuthority: text("final_authority").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("idx_product_stage").on(t.stage, t.category)],
);

/**
 * 추천 실행 고정 — 설계 §9. 같은 거래를 다시 열면 저장된 결과를 그대로 보여준다.
 * 재계산은 명시적 트리거(`?recompute=1`)만 허용한다 — 재현성을 포기한 대신
 * "한 거래에 대해서는 고정"을 확보한다.
 */
export const recommendationRuns = pgTable(
  "recommendation_runs",
  {
    dealId: text("deal_id")
      .notNull()
      .references(() => deals.dealId, { onDelete: "cascade" }),
    twinVersion: text("twin_version").notNull(),
    computedAt: timestamp("computed_at", { withTimezone: true }).notNull().defaultNow(),
    modelVersion: text("model_version"),
    catalogVersion: text("catalog_version"),
    payload: jsonb("payload").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.dealId, t.twinVersion] }),
    index("idx_reco_runs_deal").on(t.dealId, t.computedAt.desc()),
  ],
);

/** 감사 로그 — payload 는 해시로만 (PII 보호, 기획서 27p) */
export const auditEvents = pgTable(
  "audit_events",
  {
    eventId: uuid("event_id").primaryKey().defaultRandom(),
    dealId: text("deal_id").references(() => deals.dealId, { onDelete: "cascade" }),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    actor: text("actor").notNull(),
    agentName: text("agent_name"),
    node: text("node"),
    action: text("action").notNull(),
    toolCalls: text("tool_calls").array(),
    modelVersion: text("model_version"),
    ruleVersion: text("rule_version"),
    payloadDigest: text("payload_digest"),
    elapsedMs: integer("elapsed_ms"),
  },
  (t) => [index("idx_audit_deal_at").on(t.dealId, t.at.desc())],
);

export type DealRow = typeof deals.$inferSelect;
export type EvidenceRow = typeof evidence.$inferSelect;
export type FxRateRow = typeof fxRates.$inferSelect;
export type CorpusRow = typeof corpus.$inferSelect;
export type ProductRuleRow = typeof productRules.$inferSelect;
export type RecommendationRunRow = typeof recommendationRuns.$inferSelect;
