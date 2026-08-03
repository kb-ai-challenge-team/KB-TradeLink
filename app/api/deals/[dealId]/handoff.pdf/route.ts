import { getDeal } from "@/lib/deal/repository";
import { buildHandoffPack } from "@/lib/handoff/pack";
import { renderHandoffPdf } from "@/lib/handoff/pdf";
import type { ScenarioView } from "@/lib/hedge/analysis";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SCENARIOS = ["unhedged", "conservative", "base", "flexible"] as const;

/**
 * RM 인계팩 PDF (design/03-api-spec §1).
 *   GET /api/deals/{dealId}/handoff.pdf?scenario=base
 *
 * 화면과 같은 조립 함수(buildHandoffPack)를 쓰고, 같은 twin 을 읽는다 —
 * 인계 문서만 다른 숫자를 말하면 상담 자리에서 신뢰가 무너진다.
 *
 * ★ 문서·불일치를 요청 본문으로 받지 않는다. twin 이 단일 사실이므로
 *   PDF 가 저장되지 않은 점검 결과를 담는 일이 없어야 한다.
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ dealId: string }> },
) {
  const { dealId } = await params;
  const raw = new URL(req.url).searchParams.get("scenario");
  const scenarioId = (SCENARIOS as readonly string[]).includes(raw ?? "")
    ? (raw as ScenarioView["id"])
    : undefined;

  const record = await getDeal(dealId);
  if (!record) {
    return Response.json({ error: "거래를 찾을 수 없습니다." }, { status: 404 });
  }

  const pack = await buildHandoffPack({
    twin: record.twin,
    updatedAt: record.updatedAt,
    scenarioId,
  });
  const bytes = await renderHandoffPdf(pack);

  return new Response(bytes as BodyInit, {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${dealId}_handoff.pdf"`,
      "Cache-Control": "no-store",
    },
  });
}
