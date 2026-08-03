import { NextResponse } from "next/server";

import { getDeal, saveDeal, saveDocuments } from "@/lib/deal/repository";
import { env, s3Configured } from "@/lib/env";
import { putDocument, storageKeyFor } from "@/lib/storage/s3";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const ALLOWED = new Set(["application/pdf", "image/png", "image/jpeg", "image/webp"]);

/**
 * POST /api/deals/{dealId}/documents — 서류 원본 보관.
 *
 * 분석은 이미 끝난 뒤에 호출된다. 여기서 하는 일은 **원본을 S3 에 올리고 키를 붙이는 것**뿐이다.
 * 분리한 이유: 원본 보관이 실패해도 분석 결과는 남아야 하고, 반대로 원본이 없다고
 * 워크벤치가 안 열려서도 안 된다. 실패는 파일 단위로 보고한다.
 *
 * 원본을 남기는 목적은 워크벤치의 원문 하이라이트다. 필드의 좌표는 twin 에 있지만
 * 그 위에 그릴 PDF 가 없으면 "근거를 보여준다"가 성립하지 않는다.
 */
export async function POST(req: Request, ctx: { params: Promise<{ dealId: string }> }) {
  const { dealId } = await ctx.params;

  if (!s3Configured()) {
    return NextResponse.json(
      { error: "S3_BUCKET 이 설정되지 않아 원본을 보관하지 않습니다.", stored: 0, skipped: true },
      { status: 200 },
    );
  }

  const record = await getDeal(dealId);
  if (!record) {
    return NextResponse.json({ error: "거래를 찾을 수 없습니다." }, { status: 404 });
  }

  const form = await req.formData().catch(() => null);
  if (!form) {
    return NextResponse.json({ error: "multipart/form-data 가 필요합니다." }, { status: 400 });
  }

  const documents = record.twin.documents ?? [];
  const limitBytes = env.doc.maxUploadMb * 1024 * 1024;
  const stored: { documentId: string; storageKey: string }[] = [];
  const failed: { documentId: string; reason: string }[] = [];

  // 폼 키가 documentId 다 — 분석 때 쓴 것과 같은 id 여야 원본과 필드가 이어진다
  for (const [documentId, value] of form.entries()) {
    if (!(value instanceof File)) continue;

    const doc = documents.find((d) => d.documentId === documentId);
    if (!doc) {
      failed.push({ documentId, reason: "이 거래의 문서가 아닙니다." });
      continue;
    }
    if (value.size > limitBytes) {
      failed.push({ documentId, reason: `파일이 ${env.doc.maxUploadMb}MB 를 넘습니다.` });
      continue;
    }
    if (!ALLOWED.has(value.type)) {
      failed.push({ documentId, reason: `허용되지 않는 형식입니다: ${value.type || "unknown"}` });
      continue;
    }

    const key = storageKeyFor(dealId, documentId, value.name || doc.filename);
    const bytes = new Uint8Array(await value.arrayBuffer());
    const saved = await putDocument(key, bytes, value.type);
    if (!saved) {
      failed.push({ documentId, reason: "S3 업로드에 실패했습니다." });
      continue;
    }

    doc.storageKey = saved;
    stored.push({ documentId, storageKey: saved });
  }

  // 키는 twin 과 documents 테이블 양쪽에 남긴다 — 워크벤치는 twin 을, 감사는 테이블을 읽는다
  if (stored.length > 0) {
    const saved = await saveDeal(record.twin, record.lockToken);
    await saveDocuments(saved.dealId, saved.twin.documents ?? []);
  }

  return NextResponse.json(
    { stored: stored.length, keys: stored, failed },
    { headers: { "Cache-Control": "no-store" } },
  );
}
