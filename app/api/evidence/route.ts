import { NextResponse } from "next/server";

import { getDeal } from "@/lib/deal/repository";
import { getEvidenceById, getEvidenceList } from "@/lib/evidence/registry";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 근거 조회. Evidence Drawer 가 사용한다.
 *   GET /api/evidence?dealId=TP-...              전체
 *   GET /api/evidence?dealId=TP-...&id=FX-SPOT   단건
 *
 * 근거는 거래별이다 — 국가등급·신용위험지수·관세율은 그 거래를 판정하는 데
 * 실제로 조회된 행에서 생성된다.
 */
export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const dealId = params.get("dealId");
  const id = params.get("id");

  if (!dealId) {
    return NextResponse.json({ error: "dealId 파라미터가 필요합니다." }, { status: 400 });
  }

  const record = await getDeal(dealId);
  if (!record) return NextResponse.json({ error: "거래를 찾을 수 없습니다." }, { status: 404 });

  if (id) {
    const entry = await getEvidenceById(record.twin, id);
    if (!entry) return NextResponse.json({ error: "근거를 찾을 수 없습니다." }, { status: 404 });
    return NextResponse.json(entry, { headers: { "Cache-Control": "no-store" } });
  }

  const list = await getEvidenceList(record.twin);
  return NextResponse.json(
    { dealId, evidence: list, liveCount: list.filter((e) => e.live).length, total: list.length },
    { headers: { "Cache-Control": "no-store" } },
  );
}
