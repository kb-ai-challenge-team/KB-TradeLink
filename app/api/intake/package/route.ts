import { NextResponse } from "next/server";

import { PACKAGE_INTAKE_STEPS, sseResponse, type StepEmitter } from "@/lib/agent/progress";
import { classifyDocument, extractFields, type PdfWord } from "@/lib/documents/extract";
import {
  extractIntakeFromContract,
  IntakeReadError,
  ocrPagesToText,
  type ContractPage,
} from "@/lib/documents/intake-ocr";
import { checkPackage, DOC_LABEL } from "@/lib/documents/package";
import { checkDocuments, RULE_COUNT } from "@/lib/documents/rules";
import { env, openaiConfigured } from "@/lib/env";
import type { DocType, PaymentMethod, TradeDocument } from "@/lib/models/deal-twin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

interface IncomingFile {
  documentId: string;
  filename: string;
  pageCount: number;
  /** 텍스트 레이어가 있는 PDF — 단어+좌표 */
  words?: PdfWord[];
  /** 스캔본·사진 — 페이지 이미지 (좌표가 없다) */
  images?: ContractPage[];
}

/** 조건을 읽을 문서의 우선순위 — 계약서가 원본, 신용장이 그다음이다 */
const INTAKE_SOURCE_ORDER: DocType[] = ["CONTRACT", "LETTER_OF_CREDIT", "PO", "COMMERCIAL_INVOICE"];

/**
 * POST /api/intake/package — 서류 패키지(zip) 1건을 받아 분석 준비 상태를 판정한다.
 *
 * 하는 일 (거래는 만들지 않는다):
 *   분류 → (스캔본이면 OCR) → 누락 점검 → 거래 조건 추출 → 필드 추출 → 교차검증
 *
 * 거래 생성을 여기서 하지 않는 이유: 누락이 있으면 **넘어가지 않고 멈춰야** 하고,
 * 넘어가는 경우에도 사용자가 읽어온 조건을 고칠 수 있어야 하기 때문이다.
 * 등록은 기존 POST /api/deals 가 그대로 담당한다.
 */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as { files?: IncomingFile[] } | null;
  const files = body?.files;

  if (!Array.isArray(files) || files.length === 0) {
    return NextResponse.json({ error: "패키지가 비어 있습니다." }, { status: 400 });
  }
  if (files.length > env.doc.packageMaxFiles) {
    return NextResponse.json(
      { error: `패키지에 파일이 너무 많습니다 (최대 ${env.doc.packageMaxFiles}개).` },
      { status: 413 },
    );
  }

  const needsOcr = files.some((f) => (f.words?.length ?? 0) === 0 && (f.images?.length ?? 0) > 0);
  if (needsOcr && (!openaiConfigured() || env.demoSafeMode)) {
    return NextResponse.json(
      { error: "스캔본이 포함돼 있는데 OCR 모델을 쓸 수 없습니다. 텍스트 PDF 로 다시 시도해 주세요." },
      { status: 503 },
    );
  }

  const useLlm = openaiConfigured() && !env.demoSafeMode;

  const execute = async (emit: StepEmitter) => {
    /* 1. 판독 — 스캔본은 여기서 한 번만 OCR 해 텍스트로 바꾼다.
          이후 경로(분류·조건추출)가 텍스트 PDF 와 완전히 같아진다. */
    emit({ key: "unpack", status: "running", note: `${files.length}개 파일` });
    const read: {
      file: IncomingFile;
      words: PdfWord[];
      text: string;
      ocrOnly: boolean;
    }[] = [];

    let ocrCount = 0;
    for (const file of files) {
      const words = file.words ?? [];
      if (words.length > 0) {
        read.push({ file, words, text: words.map((w) => w.text).join(" "), ocrOnly: false });
        continue;
      }
      const images = file.images ?? [];
      if (images.length === 0) continue; // 읽을 것이 없는 파일은 조용히 버리지 않고 미분류로 남는다
      ocrCount += 1;
      emit({ key: "unpack", status: "running", note: `스캔본 판독 ${ocrCount}건` });
      const text = await ocrPagesToText(images, file.filename);
      read.push({ file, words: [], text, ocrOnly: true });
    }
    emit({
      key: "unpack",
      status: "done",
      note: `${read.length}개 판독` + (ocrCount > 0 ? ` · 스캔본 ${ocrCount}건 OCR` : ""),
    });

    /* 2. 분류 — 무엇이 들어 있는가 */
    emit({ key: "classify", status: "running" });
    const classified: { doc: (typeof read)[number]; docType: DocType }[] = [];
    const unclassified: string[] = [];

    for (const item of read) {
      // 분류기는 단어의 글자만 본다. 스캔본은 OCR 텍스트를 토큰으로 쪼개 같은 경로를 태운다.
      const words = item.ocrOnly ? textToWords(item.text) : item.words;
      const docType = classifyDocument(words, item.file.filename);
      if (!docType) {
        unclassified.push(item.file.filename);
        continue;
      }
      classified.push({ doc: item, docType });
    }
    // 같은 유형이 여러 개면(예: 송장 2장) 하나로 세되 문서는 모두 남긴다
    const present = [...new Set(classified.map((c) => c.docType))];
    emit({
      key: "classify",
      status: "done",
      note:
        present.map((t) => DOC_LABEL[t]).join(" · ") ||
        (unclassified.length > 0 ? "판별 실패" : "없음"),
    });

    /* 3. 거래 조건 — 계약서(없으면 신용장)에서 읽는다.
          누락 점검이 결제방식에 의존하므로 점검보다 **먼저** 해야 한다. */
    emit({ key: "conditions", status: "running" });
    const source =
      INTAKE_SOURCE_ORDER.map((t) => classified.find((c) => c.docType === t)).find(Boolean) ??
      // 파일이 하나뿐이면 분류에 실패했어도 그것이 조건의 출처다.
      // (계약서 1장만 올리는 경로를 분류기 실수로 막지 않는다)
      (read.length === 1 ? { doc: read[0], docType: "CONTRACT" as DocType } : undefined);

    let intake = null;
    if (source && useLlm) {
      try {
        intake = await extractIntakeFromContract({
          filename: source.doc.file.filename,
          pageCount: source.doc.file.pageCount,
          // 스캔본은 OCR 텍스트를 거치지 않고 원본 이미지를 그대로 넘긴다.
          // 판독 → 텍스트 → 재추출로 두 번 거치면 표·라벨 정렬이 뭉개져 값이 흔들린다.
          text: source.doc.ocrOnly ? "" : source.doc.text,
          pages: source.doc.ocrOnly ? (source.doc.file.images ?? []) : [],
        });
      } catch (error) {
        // 조건을 못 읽어도 패키지 점검 결과는 돌려준다 — 사용자가 직접 입력할 수 있다
        if (!(error instanceof IntakeReadError)) throw error;
      }
    }
    emit({
      key: "conditions",
      status: intake ? "done" : "skipped",
      note: intake
        ? `${DOC_LABEL[source!.docType]}에서 ${Object.keys(intake.fields).length}개 필드`
        : "조건을 읽을 문서가 없습니다",
    });

    /* 4. 누락 점검 — 거래 단계를 추정하고 그 단계의 필수만 막는다 */
    emit({ key: "check", status: "running" });
    const paymentMethod = intake?.fields.paymentMethod?.value as PaymentMethod | undefined;
    const check = checkPackage(present, paymentMethod, unclassified);
    emit({
      key: "check",
      status: "done",
      note:
        `${check.stageLabel} · ` +
        (check.complete
          ? "필수 서류 누락 없음"
          : `누락 ${check.missing.map((m) => m.label).join(" · ")}`),
    });

    /* 5. 필드 추출 — 좌표가 있는 문서만. 교차검증이 좌표로 근거를 가리키기 때문이다. */
    emit({ key: "extract", status: "running", note: `0/${classified.length}` });
    const documents: TradeDocument[] = [];
    let done = 0;
    for (const { doc, docType } of classified) {
      let fields: TradeDocument["fields"] = [];
      if (!doc.ocrOnly) {
        const extracted = await extractFields(doc.words, docType, useLlm);
        fields = extracted.fields;
      }
      documents.push({
        documentId: doc.file.documentId,
        docType,
        filename: doc.file.filename,
        pageCount: doc.file.pageCount,
        fields,
        version: 1,
        uploadedAt: new Date().toISOString(),
        ocrOnly: doc.ocrOnly,
      });
      done += 1;
      emit({ key: "extract", status: "running", note: `${done}/${classified.length}` });
    }
    const ocrOnlyCount = documents.filter((d) => d.ocrOnly).length;
    emit({
      key: "extract",
      status: "done",
      note:
        `필드 ${documents.reduce((n, d) => n + d.fields.length, 0)}개` +
        (ocrOnlyCount > 0 ? ` · 스캔본 ${ocrOnlyCount}건은 좌표가 없어 교차검증 제외` : ""),
    });

    /* 6. 교차검증 — 지금 있는 서류로 돌 수 있는 규칙만 돈다 */
    emit({ key: "rules", status: "running" });
    const discrepancies = checkDocuments(
      documents.filter((d) => !d.ocrOnly),
      { presentationDefaultDays: env.doc.presentationPeriodDefault },
    );
    emit({
      key: "rules",
      status: "done",
      note: check.crossCheckReady
        ? `규칙 ${RULE_COUNT}종 · 불일치 ${discrepancies.length}건`
        : `불일치 ${discrepancies.length}건 · 서류가 모이면 규칙 ${RULE_COUNT}종이 모두 실행됩니다`,
    });

    return {
      documents,
      discrepancies,
      intake,
      check,
      /** 등록·분석으로 넘어가도 되는가 — 필수 서류가 다 있고 필수 조건도 읽혔는가 */
      ready: check.complete && Boolean(intake?.ready),
      summary: {
        rulesRun: RULE_COUNT,
        documentCount: documents.length,
        fieldCount: documents.reduce((n, d) => n + d.fields.length, 0),
        ocrOnlyCount,
        bySeverity: {
          critical: discrepancies.filter((d) => d.severity === "critical").length,
          high: discrepancies.filter((d) => d.severity === "high").length,
          medium: discrepancies.filter((d) => d.severity === "medium").length,
          low: discrepancies.filter((d) => d.severity === "low").length,
        },
      },
    };
  };

  if (new URL(req.url).searchParams.get("stream") === "1") {
    return sseResponse(PACKAGE_INTAKE_STEPS, execute);
  }

  const payload = await execute(() => {});
  return NextResponse.json(payload, { headers: { "Cache-Control": "no-store" } });
}

/**
 * OCR 텍스트를 분류기가 받는 형태로 바꾼다.
 *
 * 좌표는 0 이다 — 분류기는 글자만 보므로 정확하지만, 이 단어들로 필드를 추출하면
 * 하이라이트가 엉뚱한 곳을 가리키게 된다. 그래서 추출에는 쓰지 않는다.
 */
function textToWords(text: string): PdfWord[] {
  return text
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => ({ page: 1, text: word, x0: 0, y0: 0, x1: 0, y1: 0 }));
}
