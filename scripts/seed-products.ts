/**
 * 카탈로그 적재. `pnpm run seed:products`
 *
 *   data/catalog/products.jsonl → products (임베딩 포함)
 *
 * 임베딩은 적재 시점에 1회 계산한다. 런타임 임베딩은 질의 1회뿐이다.
 */
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { closeDb, getSql } from "../lib/db/index";
import { env, openaiConfigured } from "../lib/env";
import { getOpenAI } from "../lib/llm/client";
import type { CatalogProduct } from "../lib/catalog/types";

const CATALOG_FILE = fileURLToPath(new URL("../data/catalog/products.jsonl", import.meta.url));

async function embed(texts: string[]): Promise<number[][]> {
  const client = getOpenAI();
  const out: number[][] = [];
  const BATCH = 64;

  for (let i = 0; i < texts.length; i += BATCH) {
    const slice = texts.slice(i, i + BATCH);
    const response = await client.embeddings.create({
      model: env.openai.embeddingModel,
      input: slice,
    });
    out.push(...response.data.map((d) => d.embedding));
    process.stdout.write(`    임베딩 ${Math.min(i + BATCH, texts.length)}/${texts.length}\r`);
  }
  process.stdout.write("\n");
  return out;
}

async function main() {
  if (!openaiConfigured()) {
    console.log("\nOPENAI_API_KEY 가 없어 적재할 수 없습니다. 임베딩이 필수입니다.\n");
    process.exitCode = 1;
    return;
  }

  const raw = await readFile(CATALOG_FILE, "utf8");
  const all: CatalogProduct[] = raw.split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));

  // ⚠️ 유효일 없는 상품은 적재하지 않는다 (corpus 와 같은 원칙)
  const valid = all.filter((p) => {
    if (!p.effective_from) {
      console.log(`  ⚠ ${p.product_id} — effective_from 누락, 제외`);
      return false;
    }
    return true;
  });

  // 상품명을 본문 앞에 붙여 임베딩한다 — 짧은 안내문의 검색 성능이 올라간다
  const vectors = await embed(valid.map((p) => `${p.product_name}\n${p.body_text}`));

  const sql = getSql();
  for (let i = 0; i < valid.length; i += 1) {
    const p = valid[i];
    const vec = `[${vectors[i].join(",")}]`;
    await sql`
      INSERT INTO products (
        product_id, product_name, provider, category, stage, source_url,
        body_text, action_meta, is_illustrative, final_authority,
        effective_from, effective_to, embedding, updated_at
      ) VALUES (
        ${p.product_id}, ${p.product_name}, ${p.provider}, ${p.category}, ${p.stage},
        ${p.source_url}, ${p.body_text}, ${JSON.stringify(p.action_meta)}::jsonb,
        ${p.is_illustrative}, ${p.final_authority},
        ${p.effective_from}, ${p.effective_to}, ${vec}::vector, now()
      )
      ON CONFLICT (product_id) DO UPDATE SET
        product_name = EXCLUDED.product_name, provider = EXCLUDED.provider,
        category = EXCLUDED.category, stage = EXCLUDED.stage,
        source_url = EXCLUDED.source_url, body_text = EXCLUDED.body_text,
        action_meta = EXCLUDED.action_meta, is_illustrative = EXCLUDED.is_illustrative,
        final_authority = EXCLUDED.final_authority,
        effective_from = EXCLUDED.effective_from, effective_to = EXCLUDED.effective_to,
        embedding = EXCLUDED.embedding, updated_at = now()`;
  }

  const [stat] = await sql<{ n: string; cats: string }[]>`
    SELECT count(*)::text AS n, count(DISTINCT category)::text AS cats FROM products`;

  console.log(`\n✓ products ${stat.n}개 (카테고리 ${stat.cats}) · ${env.openai.embeddingModel}\n`);
}

main()
  .catch((error) => {
    console.error("\n✗ 적재 실패\n", error);
    process.exitCode = 1;
  })
  .finally(() => closeDb());
