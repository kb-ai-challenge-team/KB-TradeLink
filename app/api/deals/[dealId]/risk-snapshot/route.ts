import { NextResponse } from "next/server";

import { snapshotBefore } from "@/lib/risk/snapshots";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ dealId: string }> };

/**
 * GET /api/deals/:id/risk-snapshot?before=<ISO>
 *
 * 그 시각 직전의 위험 스냅샷 한 장. "재평가되기 전 진단"을 화면에 되살릴 때 쓴다.
 *
 * 세 가지 결과를 서로 다르게 답한다. 하나로 뭉개면 화면이 거짓말을 하게 된다:
 *   · snapshot 있음        — 그때 값이 이것이다
 *   · snapshot: null       — 그 시각 이전에 계산된 적이 없다 (= 이게 첫 진단이다)
 *   · reason 채워서 503    — 물어볼 곳이 없다 (DB 미연결). "없음"이 아니다.
 */
export async function GET(request: Request, { params }: Params) {
  const { dealId } = await params;
  const before = new URL(request.url).searchParams.get("before");

  if (!before || !Number.isFinite(Date.parse(before))) {
    return NextResponse.json(
      { snapshot: null, reason: "기준 시각(before)이 ISO 8601 형식이 아닙니다." },
      { status: 400 },
    );
  }

  try {
    const snapshot = await snapshotBefore(dealId, new Date(before).toISOString());
    return NextResponse.json(
      { dealId, before, snapshot },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (cause) {
    return NextResponse.json(
      {
        snapshot: null,
        reason: cause instanceof Error ? cause.message : "과거 진단을 읽지 못했습니다.",
      },
      { status: 503 },
    );
  }
}
