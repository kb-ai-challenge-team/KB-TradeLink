/**
 * 카탈로그 검증. `pnpm run catalog:validate`
 *
 *   kb-products.jsonl → collected 모드 (source_url 필수)
 *   products.jsonl    → merged 모드
 *
 * 하나라도 걸리면 비정상 종료한다. 적재 전에 막는 것이 목적이다.
 */
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { validateCatalog, type ValidationMode } from "../lib/catalog/validate";
import type { CatalogProduct } from "../lib/catalog/types";

const DIR = fileURLToPath(new URL("../data/catalog/", import.meta.url));

async function readJsonl(path: string): Promise<CatalogProduct[]> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  return raw
    .split("\n")
    .map((line, i) => ({ line, i }))
    .filter(({ line }) => line.trim())
    .map(({ line, i }) => {
      try {
        return JSON.parse(line) as CatalogProduct;
      } catch {
        throw new Error(`${path}:${i + 1} 줄 파싱 실패`);
      }
    });
}

async function check(file: string, mode: ValidationMode): Promise<number> {
  const products = await readJsonl(`${DIR}${file}`);
  const issues = validateCatalog(products, mode);

  console.log(`\n▸ ${file} — ${products.length}개 (${mode})`);
  if (issues.length === 0) {
    console.log("  ✓ 이상 없음");
    return 0;
  }
  for (const issue of issues) {
    console.log(`  ✗ ${issue.productId} · ${issue.field} — ${issue.message}`);
  }
  return issues.length;
}

async function main() {
  const total = (await check("kb-products.jsonl", "collected"))
    + (await check("products.jsonl", "merged"));

  console.log("");
  if (total > 0) {
    console.error(`✗ 이슈 ${total}건 — 적재를 중단합니다\n`);
    process.exitCode = 1;
  } else {
    console.log("✓ 카탈로그 검증 통과\n");
  }
}

main().catch((error) => {
  console.error("\n✗ 검증 실패\n", error);
  process.exitCode = 1;
});
