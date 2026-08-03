import { NextResponse } from "next/server";

import { getDeal } from "@/lib/deal/repository";
import { buildDealFacts, evaluateCandidates } from "@/lib/rules/eligibility";
import type { ScoreContext } from "@/lib/rules/engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 금융 후보 평가.
 *   GET /api/candidates?dealId=TP-...&preference=cost|speed|stability|balanced
 *
 * 적격 후보와 **배제 후보를 함께** 반환한다.
 * "왜 이건 안 되는가"를 규칙 ID 와 함께 보여주는 것이
 * 생성형 추천과 규칙 기반 적격성의 차이다 (design/01 §3-4).
 *
 * ★ dealId 는 필수다. 이전에는 인자가 없어 어떤 거래를 열어도 같은 후보가 나왔다.
 */
export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const dealId = params.get("dealId");
  const preference = (params.get("preference") ?? "balanced") as ScoreContext["preference"];

  if (!dealId) {
    return NextResponse.json({ error: "dealId 파라미터가 필요합니다." }, { status: 400 });
  }

  const record = await getDeal(dealId);
  if (!record) return NextResponse.json({ error: "거래를 찾을 수 없습니다." }, { status: 404 });

  // 하드블록이 있으면 후보를 만들지 않는다. 제재 대상 거래에 상품을 추천해 놓고
  // "그런데 제재 대상입니다"를 덧붙이는 화면은 만들지 않는다.
  const hardBlocks = record.twin.risk?.hardBlocks ?? [];
  if (hardBlocks.length > 0) {
    return NextResponse.json(
      {
        dealId,
        eligible: [],
        excluded: [],
        halted: true,
        hardBlocks,
        summary: { note: "하드블록이 발생해 추천 경로를 중지했습니다." },
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  }

  const facts = buildDealFacts(record.twin);
  const result = await evaluateCandidates(facts, preference, record.twin.risk);

  return NextResponse.json(
    {
      dealId,
      eligible: result.eligible,
      excluded: result.excluded,
      halted: false,
      hardBlocks: [],
      summary: {
        rulesEvaluated: result.rulesEvaluated,
        eligibleCount: result.eligible.length,
        excludedCount: result.excluded.length,
        preference,
        facts: result.facts,
        note: "적격성은 결정적 규칙으로 판정하며 승인 가능성을 단정하지 않습니다.",
      },
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
