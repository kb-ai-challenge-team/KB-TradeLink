/**
 * Supabase Postgres 커넥션 (postgres-js + Drizzle).
 *
 * EC2 단일 Node 프로세스이므로 direct 커넥션(5432)을 쓴다.
 * 서버리스로 전환하면 Supabase transaction pooler(6543)로 바꾸고 prepare:false 를 유지한다.
 *
 * 키가 없어도 import 는 성공해야 한다 — fixture 모드로 부팅하는 것이 정상 경로다.
 * 실제 쿼리 시점에 명확한 에러를 낸다.
 */
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import { env, dbConfigured } from "@/lib/env";
import * as schema from "./schema";

export { schema };

let _sql: postgres.Sql | null = null;
let _db: ReturnType<typeof drizzle<typeof schema>> | null = null;

function createClient(): postgres.Sql {
  if (!dbConfigured()) {
    throw new Error(
      "DATABASE_URL 이 설정되지 않았습니다. .env 에 Supabase 커넥션 문자열을 채우거나, " +
        "DATA_MODE=fixture 로 DB 를 사용하지 않는 경로만 실행하세요.",
    );
  }
  return postgres(env.db.url, {
    max: env.db.poolMax,
    idle_timeout: env.db.idleTimeout,
    // Supabase pooler 사용 시 필수. direct 커넥션에서도 무해하다.
    prepare: false,
    // Supabase 는 TLS 필수. 자체 CA 검증은 생략(관리형 엔드포인트).
    ssl: "require",
    onnotice: () => {},
  });
}

/** raw SQL 이 필요할 때 (FOR UPDATE 잠금, pgvector 연산자 등) */
export function getSql(): postgres.Sql {
  if (!_sql) _sql = createClient();
  return _sql;
}

/** Drizzle 인스턴스 */
export function getDb() {
  if (!_db) _db = drizzle(getSql(), { schema });
  return _db;
}

/**
 * 개발 편의용 프록시.
 * 모듈 로드 시점이 아니라 첫 프로퍼티 접근 시점에 커넥션을 만든다.
 */
export const db = new Proxy({} as ReturnType<typeof getDb>, {
  get(_target, prop) {
    return Reflect.get(getDb(), prop);
  },
});

/**
 * jsonb 컬럼 정규화.
 *
 * postgres-js 가 jsonb 를 객체로 파싱하는지 문자열로 주는지는 커넥션 설정에 따라 달라진다.
 * 드라이버 동작에 의존하면 조용히 깨지므로(Object.keys("...") 가 문자 인덱스를 준다)
 * 읽는 쪽에서 항상 정규화한다.
 */
export function asJson<T>(value: unknown, fallback: T): T {
  if (value === null || value === undefined) return fallback;
  if (typeof value === "string") {
    try {
      return JSON.parse(value) as T;
    } catch {
      return fallback;
    }
  }
  return value as T;
}

export interface DbHealth {
  ok: boolean;
  latencyMs?: number;
  serverVersion?: string;
  pgvector?: boolean;
  tables?: string[];
  error?: string;
}

/** 연결·확장·테이블 존재를 한 번에 확인한다. /api/health 와 db:check 이 공유. */
export async function checkDb(): Promise<DbHealth> {
  if (!dbConfigured()) return { ok: false, error: "DATABASE_URL 미설정" };

  const started = Date.now();
  try {
    const sql = getSql();
    const [{ version }] = await sql<{ version: string }[]>`SELECT version()`;
    const ext = await sql<{ extname: string }[]>`
      SELECT extname FROM pg_extension WHERE extname = 'vector'`;
    const tables = await sql<{ tablename: string }[]>`
      SELECT tablename FROM pg_tables
      WHERE schemaname = 'public' ORDER BY tablename`;

    return {
      ok: true,
      latencyMs: Date.now() - started,
      serverVersion: version.split(" ").slice(0, 2).join(" "),
      pgvector: ext.length > 0,
      tables: tables.map((t) => t.tablename),
    };
  } catch (error) {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/** 스크립트 종료 시 커넥션 정리 */
export async function closeDb(): Promise<void> {
  if (_sql) {
    await _sql.end({ timeout: 5 });
    _sql = null;
    _db = null;
  }
}
