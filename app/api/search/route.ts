import { NextResponse } from "next/server";

import { retrieve, type DocGroup } from "@/lib/rag/retrieve";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 근거 검색 (pgvector 하이브리드 + corrective 루프).
 *   GET /api/search?q=...&group=regulation
 */
export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const q = params.get("q")?.trim();
  const group = params.get("group") as DocGroup | null;

  if (!q) return NextResponse.json({ error: "q 가 비어 있습니다." }, { status: 400 });

  const result = await retrieve(q, { docGroup: group });

  return NextResponse.json(
    {
      query: q,
      abstain: result.abstain,
      guidance: result.guidance,
      rounds: result.rounds,
      chunks: result.chunks,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
