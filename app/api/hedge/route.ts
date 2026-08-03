import { NextResponse } from "next/server";

import { getDeal } from "@/lib/deal/repository";
import { analyzeHedge } from "@/lib/hedge/analysis";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 헤지 분석.
 *   GET  /api/hedge?dealId=TP-...              4안 + 격자 + 스트레스
 *   GET  /api/hedge?dealId=TP-...&ratio=0.65   슬라이더 값의 결과 포함
 *
 * 시뮬레이션 행렬은 요청마다 seed 고정으로 재생성되므로 같은 입력이면 같은 결과가 나온다.
 * 헤지 기간은 거래의 결제예정일까지의 실제 일수다 (고정 90일이 아니다).
 */
export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const dealId = params.get("dealId");
  if (!dealId) {
    return NextResponse.json({ error: "dealId 파라미터가 필요합니다." }, { status: 400 });
  }

  const record = await getDeal(dealId);
  if (!record) return NextResponse.json({ error: "거래를 찾을 수 없습니다." }, { status: 404 });

  const raw = params.get("ratio");
  const customRatio = raw === null ? undefined : Number(raw);

  const result = await analyzeHedge({
    twin: record.twin,
    updatedAt: record.updatedAt,
    customRatio: Number.isFinite(customRatio) ? customRatio : undefined,
  });

  return NextResponse.json({ dealId, ...result }, { headers: { "Cache-Control": "no-store" } });
}
