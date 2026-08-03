import { timingSafeEqual } from "node:crypto";

import { NextResponse } from "next/server";

import { checkDb } from "@/lib/db";
import { describeRuntime, env, canCallExternal } from "@/lib/env";
import { getFxCoverage, getSpot } from "@/lib/sources/fx";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const EXPECTED_TABLES = [
  "deals",
  "evidence",
  "documents",
  "fx_rates",
  "api_tokens",
  "corpus",
  "product_rules",
  "audit_events",
];

/**
 * 상세 진단을 열어줄 요청인가.
 *
 * HEALTH_TOKEN 이 비어 있으면 항상 false 다 — 키를 안 넣은 환경에서 상세가
 * 통째로 공개되는 것이 이 엔드포인트의 원래 사고였다.
 */
function isAuthorized(request: Request): boolean {
  const expected = env.ops.healthToken;
  if (!expected) return false;

  const header = request.headers.get("authorization") ?? "";
  const presented = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!presented) return false;

  // 길이가 다르면 timingSafeEqual 이 던진다. 길이 자체도 흘리지 않도록 먼저 거른다.
  const a = Buffer.from(presented);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * 운영 상태 점검.
 *
 * 공개 응답은 살아 있는지 여부(status)만 준다. 모드·모델명·DB 버전·환율
 * 공급사·오류 메시지는 전부 상세로 내렸다 — 이 엔드포인트는 인증 없이
 * 인터넷에 열려 있어 내부 구성이 그대로 새어나가고 있었다.
 *
 * 상세가 필요하면 `Authorization: Bearer $HEALTH_TOKEN` 을 붙인다
 * (scripts/deploy.sh 의 배포 후 확인이 이 경로를 쓴다).
 */
export async function GET(request: Request) {
  const db = await checkDb();
  const missingTables = db.ok
    ? EXPECTED_TABLES.filter((t) => !db.tables?.includes(t))
    : EXPECTED_TABLES;
  const healthy = db.ok && missingTables.length === 0;

  const headers = { "Cache-Control": "no-store" };
  const checkedAt = new Date().toISOString();

  if (!isAuthorized(request)) {
    // 가동 확인용 최소 응답. 외부 조회(fx)는 아예 태우지 않는다 —
    // 인증 없는 요청이 외부 API 호출을 유발할 수 있으면 그 자체가 지렛대가 된다.
    return NextResponse.json({ status: healthy ? "ok" : "degraded", checkedAt }, { headers });
  }

  const runtimeInfo = describeRuntime();

  let fx: Record<string, unknown> = { status: "unavailable" };
  if (healthy) {
    try {
      const [spot, coverage] = await Promise.all([getSpot(), getFxCoverage()]);
      fx = {
        status: spot.provenance.qualityFlag === "ok" ? "ok" : spot.provenance.qualityFlag,
        pair: spot.pair,
        rate: spot.rate,
        source: spot.provenance.sourceId,
        asOf: spot.provenance.asOf,
        unit: spot.provenance.unit,
        coverage: {
          spot: coverage.spotCount,
          daily: coverage.dailyCount,
          dailyRange:
            coverage.dailyFrom && coverage.dailyTo
              ? `${coverage.dailyFrom} ~ ${coverage.dailyTo}`
              : null,
          /** 부트스트랩 시뮬레이션에 쓸 만한 분량인가 */
          simulationReady: coverage.dailyCount >= 250,
        },
      };
    } catch (error) {
      fx = { status: "error", error: error instanceof Error ? error.message : String(error) };
    }
  }

  return NextResponse.json(
    {
      status: healthy ? "ok" : "degraded",
      mode: runtimeInfo.dataMode,
      externalCallsAllowed: canCallExternal(),
      model: env.openai.model,
      services: {
        database: db.ok
          ? {
              status: "ok",
              latencyMs: db.latencyMs,
              serverVersion: db.serverVersion,
              pgvector: db.pgvector ? "enabled" : "MISSING",
              missingTables: missingTables.length ? missingTables : undefined,
            }
          : { status: "unavailable", error: db.error },
        fx,
        toss: { status: runtimeInfo.toss },
        openai: { status: runtimeInfo.openai },
      },
      checkedAt,
    },
    { headers },
  );
}
