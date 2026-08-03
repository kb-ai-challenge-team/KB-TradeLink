/**
 * 카탈로그 빌드. `pnpm run catalog:build`
 *
 *   data/products/*.yaml → data/catalog/products.jsonl
 *
 * 수집한 상품은 products.jsonl 에 직접 추가한다. 이 스크립트는 기존 13개
 * YAML 이전분만 다시 만들며, 수집분(source_url 이 있는 행)은 보존한다.
 */
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { parse } from "yaml";

import { ruleToCatalogProduct } from "../lib/catalog/from-rules";
import type { CatalogProduct } from "../lib/catalog/types";
import type { ProductRule } from "../lib/rules/engine";

const PRODUCT_DIR = fileURLToPath(new URL("../data/products/", import.meta.url));
const CATALOG_DIR = fileURLToPath(new URL("../data/catalog/", import.meta.url));
const CATALOG_FILE = `${CATALOG_DIR}products.jsonl`;
const COLLECTED_FILE = `${CATALOG_DIR}kb-products.jsonl`;

/**
 * "파일이 없다"와 "파일이 깨졌다"를 구분한다. ENOENT(첫 실행)만 빈 배열로
 * 넘어가고, 파싱 실패는 어느 줄인지 밝히며 throw 해 빌드를 멈춘다.
 * 손으로 수집한 행을 13줄짜리 YAML 이전분으로 조용히 덮어써서는 안 된다.
 */
async function readJsonl(path: string): Promise<CatalogProduct[]> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }

  const products: CatalogProduct[] = [];
  const lines = raw.split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.trim()) continue;
    try {
      products.push(JSON.parse(line) as CatalogProduct);
    } catch (error) {
      throw new Error(
        `${path}:${i + 1} 줄 파싱 실패 — 손상된 파일로 판단해 빌드를 중단한다 (${(error as Error).message})`,
      );
    }
  }
  return products;
}

async function main() {
  const files = (await readdir(PRODUCT_DIR)).filter((f) => f.endsWith(".yaml"));

  const rules: ProductRule[] = [];
  for (const file of files) {
    const doc = parse(await readFile(`${PRODUCT_DIR}${file}`, "utf8")) as { products: ProductRule[] };
    rules.push(...(doc.products ?? []));
  }

  const converted = rules
    .filter((r) => {
      if (!r.effective_from) {
        console.log(`  ⚠ ${r.product_id} — effective_from 누락, 제외`);
        return false;
      }
      return true;
    })
    .map(ruleToCatalogProduct);

  // 조사 수집분 — 재생성 불가능하므로 별도 파일에서 읽는다
  const collected = await readJsonl(COLLECTED_FILE);

  // products.jsonl 에 직접 손으로 추가된 행도 보존한다
  const existing = await readJsonl(CATALOG_FILE);

  const convertedIds = new Set(converted.map((p) => p.product_id));
  const collectedIds = new Set(collected.map((p) => p.product_id));

  const keptFromExisting = existing.filter(
    (p) => !convertedIds.has(p.product_id) && !collectedIds.has(p.product_id),
  );

  const all = [...converted, ...collected, ...keptFromExisting];

  await mkdir(CATALOG_DIR, { recursive: true });
  await writeFile(CATALOG_FILE, all.map((p) => JSON.stringify(p)).join("\n") + "\n", "utf8");

  console.log(`\n✓ ${CATALOG_FILE}`);
  console.log(`  YAML 이전 ${converted.length}개 · 수집 ${collected.length}개 · 보존 ${keptFromExisting.length}개 · 합계 ${all.length}개\n`);
}

main().catch((error) => {
  console.error("\n✗ 카탈로그 빌드 실패\n", error);
  process.exitCode = 1;
});
