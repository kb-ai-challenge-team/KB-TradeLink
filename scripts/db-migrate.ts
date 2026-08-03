/**
 * supabase/schema.sql 을 적용한다. `pnpm run db:migrate`
 *
 * drizzle-kit push 대신 raw SQL 을 쓰는 이유:
 *  - pgvector 확장, ivfflat 인덱스, plpgsql 함수(search_corpus/latest_spot)는
 *    Drizzle 스키마로 표현되지 않는다.
 *  - SQL 파일이 단일 진실 원천이고, Drizzle 은 그 위의 타입 레이어다.
 *
 * 전부 IF NOT EXISTS / OR REPLACE 라 반복 실행해도 안전하다.
 */
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { closeDb, getSql } from "../lib/db/index";
import { dbConfigured } from "../lib/env";

const SCHEMA_PATH = fileURLToPath(new URL("../supabase/schema.sql", import.meta.url));

/**
 * $$ ... $$ 달러 인용 블록 안의 세미콜론을 보호하며 문장 단위로 쪼갠다.
 * (plpgsql 함수 본문 때문에 단순 split(";") 는 쓸 수 없다)
 */
function splitStatements(sqlText: string): string[] {
  const statements: string[] = [];
  let buffer = "";
  let dollarTag: string | null = null;

  for (const rawLine of sqlText.split("\n")) {
    const line = rawLine.replace(/--.*$/, "");
    buffer += rawLine + "\n";

    const tags = line.match(/\$[A-Za-z_]*\$/g) ?? [];
    for (const tag of tags) {
      if (dollarTag === null) dollarTag = tag;
      else if (dollarTag === tag) dollarTag = null;
    }

    if (dollarTag === null && line.trimEnd().endsWith(";")) {
      if (buffer.trim()) statements.push(buffer.trim());
      buffer = "";
    }
  }
  if (buffer.trim()) statements.push(buffer.trim());
  return statements;
}

function label(statement: string): string {
  const m = statement.match(
    /^\s*(CREATE|ALTER|DROP)\s+(?:OR\s+REPLACE\s+)?(\w+)(?:\s+IF\s+NOT\s+EXISTS)?\s+([\w."]+)/i,
  );
  return m ? `${m[1].toUpperCase()} ${m[2].toUpperCase()} ${m[3]}` : statement.slice(0, 60);
}

async function main() {
  if (!dbConfigured()) {
    console.error("DATABASE_URL 이 없습니다. .env 를 확인하세요.");
    process.exitCode = 1;
    return;
  }

  const sqlText = await readFile(SCHEMA_PATH, "utf8");
  const statements = splitStatements(sqlText);
  const sql = getSql();

  console.log(`\n▸ ${statements.length}개 문장 적용\n`);

  let applied = 0;
  let skipped = 0;

  for (const statement of statements) {
    try {
      await sql.unsafe(statement);
      applied += 1;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // 이미 존재하는 객체는 정상 (반복 실행 허용)
      if (/already exists/i.test(message)) {
        skipped += 1;
        continue;
      }
      console.error(`\n✗ ${label(statement)}\n  ${message}\n`);
      console.error(statement.slice(0, 400));
      process.exitCode = 1;
      return;
    }
  }

  console.log(`  적용 ${applied} · 기존 유지 ${skipped}`);
  console.log("\n✓ 스키마 적용 완료 — `pnpm run db:check` 로 확인하세요\n");
}

main()
  .catch((error) => {
    console.error("\n✗ 마이그레이션 실패\n", error);
    process.exitCode = 1;
  })
  .finally(() => closeDb());
