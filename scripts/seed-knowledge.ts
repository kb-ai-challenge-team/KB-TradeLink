/**
 * 지식 적재. `pnpm run seed:knowledge`
 *
 *   data/products/*.yaml  → product_rules
 *   data/corpus/*.jsonl   → corpus (임베딩 포함)
 *
 * 임베딩은 **빌드 타임에 1회** 계산해 저장한다. 런타임 임베딩 호출은 0회다
 * (design/05-rules-and-knowledge §5).
 */
import { readFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { parse } from "yaml";

import { closeDb, getSql } from "../lib/db/index";
import { env, openaiConfigured } from "../lib/env";
import { getOpenAI } from "../lib/llm/client";
import type { ProductRule } from "../lib/rules/engine";

const PRODUCT_DIR = fileURLToPath(new URL("../data/products/", import.meta.url));
const CORPUS_FILE = fileURLToPath(new URL("../data/corpus/chunks.jsonl", import.meta.url));

interface CorpusChunk {
  chunk_id: string;
  text: string;
  title: string;
  clause_ref: string | null;
  source_id: string;
  doc_group: string;
  language: string;
  countries: string[] | null;
  products: string[] | null;
  effective_from: string;
  effective_to: string | null;
  as_of: string;
  license: string;
}

async function seedProducts(): Promise<number> {
  const sql = getSql();
  const files = (await readdir(PRODUCT_DIR)).filter((f) => f.endsWith(".yaml"));

  const rules: ProductRule[] = [];
  for (const file of files) {
    const doc = parse(await readFile(new URL(file, `file://${PRODUCT_DIR}`), "utf8")) as {
      products: ProductRule[];
    };
    rules.push(...(doc.products ?? []));
  }

  for (const r of rules) {
    // 유효일이 없는 규칙은 적재하지 않는다 — 언제부터 유효한지 모르면 근거가 아니다
    if (!r.effective_from) {
      console.log(`  ⚠ ${r.product_id} — effective_from 누락, 건너뜀`);
      continue;
    }

    await sql`
      INSERT INTO product_rules (
        product_id, product_name, provider, category, stage, is_illustrative,
        gates, soft_conditions, scoring, action, evidence_refs,
        effective_from, effective_to, final_authority, updated_at
      ) VALUES (
        ${r.product_id}, ${r.product_name}, ${r.provider}, ${r.category}, ${r.stage},
        ${r.is_illustrative ?? true},
        ${JSON.stringify(r.gates)}::jsonb,
        ${JSON.stringify(r.soft_conditions ?? [])}::jsonb,
        ${JSON.stringify({ ...r.scoring, __summary: r.summary })}::jsonb,
        ${JSON.stringify(r.action)}::jsonb,
        ${r.evidence_refs ?? []},
        ${r.effective_from}, ${r.effective_to ?? null}, ${r.final_authority}, now()
      )
      ON CONFLICT (product_id) DO UPDATE SET
        product_name = EXCLUDED.product_name, provider = EXCLUDED.provider,
        category = EXCLUDED.category, stage = EXCLUDED.stage,
        is_illustrative = EXCLUDED.is_illustrative,
        gates = EXCLUDED.gates, soft_conditions = EXCLUDED.soft_conditions,
        scoring = EXCLUDED.scoring, action = EXCLUDED.action,
        evidence_refs = EXCLUDED.evidence_refs,
        effective_from = EXCLUDED.effective_from, effective_to = EXCLUDED.effective_to,
        final_authority = EXCLUDED.final_authority, updated_at = now()`;
  }

  return rules.length;
}

/** OpenAI 임베딩 — 배치로 호출한다 */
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

async function seedCorpus(): Promise<number> {
  const sql = getSql();
  const raw = await readFile(CORPUS_FILE, "utf8");
  const chunks: CorpusChunk[] = raw
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));

  // ⚠️ 유효일 없는 chunk 는 인덱싱하지 않는다. 근거가 아니다. (05 §5)
  const valid = chunks.filter((c) => {
    if (!c.effective_from) {
      console.log(`  ⚠ ${c.chunk_id} — effective_from 누락, 제외`);
      return false;
    }
    return true;
  });

  // 제목을 본문 앞에 붙여 임베딩한다 — 짧은 조항의 검색 성능이 올라간다
  const inputs = valid.map((c) => `${c.title}\n${c.text}`);
  const vectors = await embed(inputs);

  for (let i = 0; i < valid.length; i += 1) {
    const c = valid[i];
    const vec = `[${vectors[i].join(",")}]`;
    await sql`
      INSERT INTO corpus (
        chunk_id, text, title, clause_ref, source_id, doc_group, language,
        countries, products, effective_from, effective_to, as_of, license, embedding
      ) VALUES (
        ${c.chunk_id}, ${c.text}, ${c.title}, ${c.clause_ref}, ${c.source_id},
        ${c.doc_group}, ${c.language ?? "ko"},
        ${c.countries}, ${c.products},
        ${c.effective_from}, ${c.effective_to}, ${c.as_of}, ${c.license ?? "public"},
        ${vec}::vector
      )
      ON CONFLICT (chunk_id) DO UPDATE SET
        text = EXCLUDED.text, title = EXCLUDED.title, clause_ref = EXCLUDED.clause_ref,
        source_id = EXCLUDED.source_id, doc_group = EXCLUDED.doc_group,
        effective_from = EXCLUDED.effective_from, effective_to = EXCLUDED.effective_to,
        as_of = EXCLUDED.as_of, embedding = EXCLUDED.embedding`;
  }

  return valid.length;
}

async function main() {
  console.log("\n▸ 상품 규칙\n");
  const productCount = await seedProducts();
  console.log(`  ${productCount}개 적재\n`);

  console.log("▸ 근거 코퍼스\n");
  if (!openaiConfigured()) {
    console.log("  OPENAI_API_KEY 가 없어 임베딩을 건너뜁니다.");
    console.log("  키를 채운 뒤 다시 실행하세요.\n");
  } else {
    const chunkCount = await seedCorpus();
    console.log(`  ${chunkCount}개 적재 (${env.openai.embeddingModel})\n`);
  }

  const sql = getSql();
  const [stat] = await sql<{ products: string; chunks: string; groups: string }[]>`
    SELECT
      (SELECT count(*)::text FROM product_rules) AS products,
      (SELECT count(*)::text FROM corpus) AS chunks,
      (SELECT count(DISTINCT doc_group)::text FROM corpus) AS groups`;

  console.log(`✓ product_rules ${stat.products} · corpus ${stat.chunks} (그룹 ${stat.groups})\n`);
}

main()
  .catch((error) => {
    console.error("\n✗ 적재 실패\n", error);
    process.exitCode = 1;
  })
  .finally(() => closeDb());
