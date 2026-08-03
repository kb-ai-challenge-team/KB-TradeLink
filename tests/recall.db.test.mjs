import assert from "node:assert/strict";
import test, { after, before } from "node:test";

import { getSql } from "../lib/db/index.ts";
import { env, openaiConfigured } from "../lib/env.ts";
import { getOpenAI } from "../lib/llm/client.ts";
import { buildProductQuery } from "../lib/rag/product-query.ts";
import { recallProducts } from "../lib/rag/recall.ts";

const hasDb = Boolean(process.env.DATABASE_URL);

const exportFacts = {
  direction: "export",
  currency: "USD",
  amount: 500000,
  tenorDays: 90,
  paymentMethod: "LC_USANCE",
  destinationCountry: "VN",
  companySize: "small",
  expectedPaymentDate: "2026-11-01",
  netExposureUsd: 500000,
  stage: "post_shipment",
  documentTypes: ["BILL_OF_LADING"],
  criticalDiscrepancyCount: 0,
  fundingGapDays: 60,
};

test("리콜이 상품을 돌려준다", { skip: !hasDb }, async () => {
  const result = await recallProducts(exportFacts, { k: 10 });
  assert.ok(result.products.length > 0, "적재된 상품이 있으면 결과가 비면 안 된다");
  assert.ok(result.products.length <= 10);
});

test("결과에 판정에 필요한 필드가 전부 있다", { skip: !hasDb }, async () => {
  const result = await recallProducts(exportFacts, { k: 5 });
  const p = result.products[0];
  assert.ok(p.productId);
  assert.ok(p.productName);
  assert.ok(p.bodyText, "body_text 가 없으면 스크리닝이 판정할 근거가 없다");
  assert.ok(p.category);
  assert.ok(p.effectiveFrom);
  assert.ok(["vector", "text", "both"].includes(p.matchedBy));
});

test("점수 내림차순으로 정렬된다", { skip: !hasDb }, async () => {
  const result = await recallProducts(exportFacts, { k: 10 });
  for (let i = 1; i < result.products.length; i += 1) {
    assert.ok(result.products[i - 1].score >= result.products[i].score);
  }
});

test("카테고리 상한이 지켜진다", { skip: !hasDb }, async () => {
  const result = await recallProducts(exportFacts, { k: 20, perCategory: 2 });
  const counts = new Map();
  for (const p of result.products) {
    counts.set(p.category, (counts.get(p.category) ?? 0) + 1);
  }
  for (const [category, n] of counts) {
    assert.ok(n <= 2, `${category} 가 상한 2를 넘었다: ${n}`);
  }
});

test("질의 문자열을 결과에 남긴다 (감사용)", { skip: !hasDb }, async () => {
  const result = await recallProducts(exportFacts, { k: 5 });
  assert.ok(result.query.length > 0);
  assert.match(result.query, /수출/);
});

/**
 * 유효일 WHERE 절이 실제로 일하는지 검증한다.
 *
 * vectorSearch/textSearch 의 `WHERE effective_from <= CURRENT_DATE AND
 * (effective_to IS NULL OR effective_to >= CURRENT_DATE)` 두 줄을 지워도
 * 위 5개 테스트는 전부 통과한다 — 만료 상품을 다룬 테스트가 없었기 때문이다.
 * 이 테스트가 그 빈자리를 채운다.
 *
 * `DATABASE_URL` 은 배포된 시연 서버와 같은 공유 DB 다. 이 파일에서 쓰기가
 * 허용되는 유일한 대상은 `product_id LIKE '__TEST_EXPIRED__%'` 행뿐이며,
 * 실행 전후로 반드시 지운다(app.test.mjs 의 after() 정리 패턴을 따른다).
 */
const EXPIRED_ID = "__TEST_EXPIRED__RECALL";

async function deleteExpiredTestRows() {
  const sql = getSql();
  await sql`DELETE FROM products WHERE product_id LIKE '__TEST_EXPIRED__%'`;
}

before(async () => {
  if (!hasDb) return;
  // 이전 실행이 죽어서 정리를 못 하고 남았을 수 있다
  await deleteExpiredTestRows();
});

after(async () => {
  if (!hasDb) return;
  await deleteExpiredTestRows();
  const sql = getSql();
  const [{ n }] = await sql`
    SELECT count(*)::int AS n FROM products WHERE product_id LIKE '__TEST_EXPIRED__%'`;
  // 정리 실패는 조용히 넘기지 않는다 — 다음 사람이 오염된 공유 DB 를 물려받는다
  assert.equal(n, 0, "만료 테스트 상품 정리 실패 — 잔여 행이 남았다");
});

test(
  "만료된 상품은 벡터·전문 검색 둘 다에서 제외된다",
  { skip: !hasDb || !openaiConfigured() },
  async () => {
    const sql = getSql();
    const queryText = buildProductQuery(exportFacts);

    // recallProducts 가 내부에서 embedQuery(query) 로 만드는 벡터와 동일한
    // 입력을 여기서도 직접 임베딩해 그대로 삽입한다. 같은 모델·같은 입력이면
    // 임베딩은 결정적이므로 코사인 거리 0(=최상위)이 보장된다. 상품 수가
    // 적어 우연히 상위에 뜨는 게 아니라, 카탈로그가 커져도 유효하게 만들기
    // 위한 장치다.
    const embeddingResponse = await getOpenAI().embeddings.create({
      model: env.openai.embeddingModel,
      input: queryText,
    });
    const vec = `[${embeddingResponse.data[0].embedding.join(",")}]`;

    // body_text 는 질의 문자열을 그대로 반복해 전문 검색의 to_tsquery OR
    // 패턴과 완전히 겹치게 만든다 — 전문 검색에서도 최상위가 보장된다.
    const bodyText = `${queryText}\n${queryText}\n${queryText}`;

    await sql`
      INSERT INTO products (
        product_id, product_name, provider, category, stage, source_url,
        body_text, action_meta, is_illustrative, final_authority,
        effective_from, effective_to, embedding, updated_at
      ) VALUES (
        ${EXPIRED_ID}, '__TEST_EXPIRED__ 만료 테스트 상품', '__TEST_EXPIRED__ 제공기관',
        'trade_finance', 'post_shipment', null,
        ${bodyText}, '{}'::jsonb, true, '__TEST_EXPIRED__ 권한',
        '2020-01-01', '2020-12-31', ${vec}::vector, now()
      )`;

    const result = await recallProducts(exportFacts, { k: 20 });
    const leaked = result.products.find((p) => p.productId === EXPIRED_ID);
    assert.equal(
      leaked,
      undefined,
      `만료된 상품이 리콜 결과에 나타났다 (matchedBy=${leaked?.matchedBy}) — ` +
        "유효일 WHERE 절이 빠졌을 수 있다",
    );
  },
);
