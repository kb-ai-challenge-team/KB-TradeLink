import { NextResponse } from "next/server";

import { getDeal } from "@/lib/deal/repository";
import { getDocumentBytes } from "@/lib/storage/s3";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/deals/{dealId}/documents/{documentId}/file — 원본 열람.
 *
 * 버킷을 공개하지 않고, presigned URL 을 브라우저에 넘기지도 않는다.
 * 서버가 읽어서 그대로 흘린다 — 같은 오리진이라 버킷 CORS 설정에 의존하지 않고,
 * S3 주소가 브라우저에 남지도 않는다.
 *
 * 문서 소속은 twin 으로 확인한다 — 다른 거래의 documentId 를 넣어도 나가지 않는다.
 */
export async function GET(
  _req: Request,
  ctx: { params: Promise<{ dealId: string; documentId: string }> },
) {
  const { dealId, documentId } = await ctx.params;

  const record = await getDeal(dealId);
  const doc = record?.twin.documents?.find((d) => d.documentId === documentId);

  if (!doc) {
    return NextResponse.json({ error: "문서를 찾을 수 없습니다." }, { status: 404 });
  }
  if (!doc.storageKey) {
    return NextResponse.json(
      { error: "이 문서의 원본은 보관되지 않았습니다. 추출된 필드와 판정 결과는 그대로 열람할 수 있습니다." },
      { status: 404 },
    );
  }

  const object = await getDocumentBytes(doc.storageKey);
  if (!object) {
    return NextResponse.json({ error: "원본을 여는 데 실패했습니다." }, { status: 502 });
  }

  return new Response(object.body, {
    headers: {
      "Content-Type": object.contentType,
      // 원본은 캐시에 남기지 않는다
      "Cache-Control": "private, no-store",
      "Content-Disposition": `inline; filename="${encodeURIComponent(doc.filename)}"`,
    },
  });
}
