import { NextResponse } from "next/server";

import { getDeal } from "@/lib/deal/repository";
import { getRecommendations } from "@/lib/recommend/get";
import type { RecommendOptions } from "@/lib/recommend/orchestrator";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 상품 추천 (에이전트 경로).
 *   GET /api/recommendations?dealId=TP-...&preference=cost|speed|stability|balanced&recompute=1
 *
 * `lib/rules` 결정적 경로(app/api/candidates)와 달리, 여기는 스크리닝 에이전트가
 * 상품 원문을 읽어 eligible/excluded/abstained 3진으로 판정한다 (lib/recommend/orchestrator).
 *
 * 같은 거래(twinVersion)는 재계산하지 않고 저장된 결과를 그대로 돌려준다 —
 * 에이전트 판정은 실행마다 순위가 달라질 수 있어, 재현성 대신 "한 거래에 대해서는
 * 고정"을 택했다(design §9). `?recompute=1` 이면 저장된 게 있어도 다시 계산한다.
 */
export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const dealId = params.get("dealId");
  const preference = (params.get("preference") ?? "balanced") as RecommendOptions["preference"];
  const recompute = params.get("recompute") === "1";

  if (!dealId) {
    return NextResponse.json({ error: "dealId 파라미터가 필요합니다." }, { status: 400 });
  }

  const record = await getDeal(dealId);
  if (!record) return NextResponse.json({ error: "거래를 찾을 수 없습니다." }, { status: 404 });

  const result = await getRecommendations(dealId, record.twin, { preference, recompute });

  return NextResponse.json({ dealId, ...result }, { headers: { "Cache-Control": "no-store" } });
}
