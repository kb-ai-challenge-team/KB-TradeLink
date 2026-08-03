/**
 * Supabase 연결 점검. `pnpm run db:check`
 *
 * 확인 항목: 커넥션 · pgvector 확장 · 테이블 8종 · vector 연산 실동작
 */
import { checkDb, closeDb, getSql } from "../lib/db/index";
import { describeRuntime } from "../lib/env";

const EXPECTED_TABLES = [
  "deals",
  "evidence",
  "documents",
  "fx_rates",
  "api_tokens",
  "corpus",
  "product_rules",
  "products",
  "audit_events",
  "recommendation_runs",
];

function line(label: string, value: string) {
  console.log(`  ${label.padEnd(22)} ${value}`);
}

async function main() {
  console.log("\n▸ 런타임");
  for (const [k, v] of Object.entries(describeRuntime())) line(k, v);

  console.log("\n▸ 데이터베이스");
  const health = await checkDb();

  if (!health.ok) {
    line("연결", `실패 — ${health.error}`);
    console.log(
      "\n  .env 의 DATABASE_URL 을 확인하세요.\n" +
        "  Supabase > Project Settings > Database > Connection string > URI\n",
    );
    process.exitCode = 1;
    return;
  }

  line("연결", `성공 (${health.latencyMs}ms)`);
  line("서버", health.serverVersion ?? "-");
  line("pgvector", health.pgvector ? "활성" : "❌ 비활성 — CREATE EXTENSION vector 필요");

  const missing = EXPECTED_TABLES.filter((t) => !health.tables?.includes(t));
  line("테이블", `${EXPECTED_TABLES.length - missing.length}/${EXPECTED_TABLES.length}`);
  if (missing.length) {
    line("누락", missing.join(", "));
    console.log(
      "\n  design/supabase-schema.sql 을 Supabase SQL Editor 에 실행하세요.\n",
    );
    process.exitCode = 1;
    return;
  }

  // vector 연산이 실제로 도는지 확인 (확장만 있고 인덱스 타입이 없는 경우를 잡는다)
  if (health.pgvector) {
    try {
      const sql = getSql();
      const [{ distance }] = await sql<{ distance: number }[]>`
        SELECT '[1,0,0]'::vector <=> '[0,1,0]'::vector AS distance`;
      line("vector 연산", `정상 (cosine distance = ${distance})`);
    } catch (error) {
      line("vector 연산", `실패 — ${error instanceof Error ? error.message : error}`);
      process.exitCode = 1;
      return;
    }
  }

  const sql = getSql();
  const [{ count: corpusCount }] = await sql<{ count: string }[]>`
    SELECT count(*)::text AS count FROM corpus`;
  const [{ count: fxCount }] = await sql<{ count: string }[]>`
    SELECT count(*)::text AS count FROM fx_rates`;
  const [{ count: productCount }] = await sql<{ count: string }[]>`
    SELECT count(*)::text AS count FROM product_rules`;

  console.log("\n▸ 적재 현황");
  line("corpus (근거 chunk)", `${corpusCount} 건`);
  line("fx_rates (환율)", `${fxCount} 건`);
  line("product_rules (상품)", `${productCount} 건`);

  console.log("\n✓ 스키마 준비 완료\n");
}

main()
  .catch((error) => {
    console.error("\n✗ 점검 실패\n", error);
    process.exitCode = 1;
  })
  .finally(() => closeDb());
