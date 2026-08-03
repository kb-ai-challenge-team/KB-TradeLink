import { NextResponse } from "next/server";

import { DOCUMENT_ANALYZE_STEPS, sseResponse, type StepEmitter } from "@/lib/agent/progress";
import { env, openaiConfigured } from "@/lib/env";
import { classifyDocument, extractFields, type PdfWord } from "@/lib/documents/extract";
import { checkDocuments, RULE_COUNT } from "@/lib/documents/rules";
import { mergeDocumentsIntoTwin } from "@/lib/documents/merge";
import { getDeal, recordAudit, saveDeal, saveDocuments } from "@/lib/deal/repository";
import { persistRecommendationRunIfAny, recomputeTwin } from "@/lib/deal/recompute";
import type { DocType, TradeDocument } from "@/lib/models/deal-twin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

interface IncomingDocument {
  documentId: string;
  filename: string;
  pageCount: number;
  /** 브라우저 pdf.js 가 추출한 단어+좌표. 원본 PDF 는 서버로 보내지 않는다. */
  words: PdfWord[];
}

/**
 * 문서 분석 — 분류 → 필드 추출 → 교차검증.
 *
 * 원본 PDF 가 아니라 단어+좌표만 받는다 (design/07 §1, 09 §6):
 *  · 뷰어와 추출이 같은 좌표계를 쓰므로 하이라이트가 어긋날 수 없다
 *  · 서버에 PDF 파싱 의존성이 없다
 *  · 원본을 보내지 않아도 필드 추출이 되므로 PII 노출면이 줄어든다
 */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as {
    documents?: IncomingDocument[];
    /** 있으면 결과를 이 거래에 반영하고 재계산한다 */
    dealId?: string;
  } | null;
  const incoming = body?.documents;

  if (!Array.isArray(incoming) || incoming.length === 0) {
    return NextResponse.json({ error: "documents 가 비어 있습니다." }, { status: 400 });
  }

  const totalWords = incoming.reduce((n, d) => n + (d.words?.length ?? 0), 0);
  if (totalWords === 0) {
    return NextResponse.json(
      { error: "텍스트를 추출할 수 없는 문서입니다. 스캔본은 현재 지원하지 않습니다." },
      { status: 422 },
    );
  }

  const useLlm = openaiConfigured() && env.dataMode !== "fixture" && !env.demoSafeMode;

  /**
   * 분류 → 추출 → 교차검증 → (거래 반영) 재계산 → 저장.
   *
   * emit 은 진행 표시용이다. 비스트리밍 호출에서는 no-op 이므로
   * 스트리밍 여부와 무관하게 계산 경로가 완전히 같다.
   */
  const execute = async (emit: StepEmitter) => {
    const documents: TradeDocument[] = [];
    const unclassified: string[] = [];
    const methods: Record<string, string> = {};

    emit({ key: "classify", status: "running" });
    const classified: { doc: IncomingDocument; docType: DocType }[] = [];
    for (const doc of incoming) {
      const docType = classifyDocument(doc.words ?? [], doc.filename);
      if (!docType) {
        unclassified.push(doc.filename);
        continue;
      }
      classified.push({ doc, docType: docType as DocType });
    }
    emit({
      key: "classify",
      status: "done",
      note:
        `문서 ${classified.length}종 판별` +
        (unclassified.length > 0 ? ` · 분류 실패 ${unclassified.length}건` : ""),
    });

    // 추출이 이 파이프라인에서 가장 오래 걸린다 (문서당 LLM 매핑 1회).
    // 문서 하나가 끝날 때마다 진행을 갱신해 "멈춘 것처럼" 보이지 않게 한다.
    emit({ key: "extract", status: "running", note: `0/${classified.length}` });
    let done = 0;
    for (const { doc, docType } of classified) {
      const { fields, method } = await extractFields(doc.words ?? [], docType, useLlm);
      methods[doc.documentId] = method;
      documents.push({
        documentId: doc.documentId,
        docType,
        filename: doc.filename,
        pageCount: doc.pageCount,
        fields,
        version: 1,
        uploadedAt: new Date().toISOString(),
      });
      done += 1;
      emit({ key: "extract", status: "running", note: `${done}/${classified.length}` });
    }
    emit({
      key: "extract",
      status: "done",
      note: `필드 ${documents.reduce((n, d) => n + d.fields.length, 0)}개 추출`,
    });

    emit({ key: "rules", status: "running" });
    const ruleDiscrepancies = checkDocuments(documents, {
      presentationDefaultDays: env.doc.presentationPeriodDefault,
    });
    emit({
      key: "rules",
      status: "done",
      note: `규칙 ${RULE_COUNT}종 · 불일치 ${ruleDiscrepancies.length}건`,
    });

    const lowConfidence = documents.flatMap((d) =>
      d.fields
        .filter((f) => f.confidence < env.doc.lowConfidenceThreshold && !f.userConfirmed)
        .map((f) => ({ documentId: d.documentId, name: f.name, confidence: f.confidence })),
    );

    // ── 거래에 반영 ───────────────────────────────────────────────────────────
    // dealId 가 오면 여기서 파이프라인이 이어진다:
    //   추출 → twin 병합 → 재계산(위험·헤지·후보·일정) → 저장
    // 이 연결이 없으면 문서를 올려도 화면의 숫자가 바뀌지 않는다.
    let dealUpdate: {
      dealId: string;
      state: string;
      twin: unknown;
      filled: unknown[];
      deferred: unknown[];
      conflictCount: number;
      steps: unknown[];
    } | null = null;

    let discrepancies = ruleDiscrepancies;

    if (body?.dealId) {
      emit({ key: "merge", status: "running" });
      const record = await getDeal(body.dealId);
      if (!record) throw new DealNotFound();

      /**
       * 기존 서류 + 이번에 올린 서류.
       *
       * mergeDocumentsIntoTwin 은 twin.documents 를 통째로 갈아끼운다. 새 문서만 넘기면
       * 등록 때 올린 패키지가 사라지고, 교차검증의 상대 문서까지 함께 없어진다.
       */
      const existing = (record.twin.documents ?? []).filter(
        (d) => !documents.some((incoming) => incoming.documentId === d.documentId),
      );
      const merged = mergeDocumentsIntoTwin(record.twin, [...existing, ...documents]);
      // 규칙 12종의 결과 + 등록정보와 서류의 충돌을 합친다
      discrepancies = [...ruleDiscrepancies, ...merged.conflicts];
      merged.twin.discrepancies = discrepancies;
      emit({
        key: "merge",
        status: "done",
        note: `반영 ${merged.filled.length}개 · 충돌 ${merged.conflicts.length}건`,
      });

      const recomputed = await recomputeTwin(merged.twin, { onStep: emit });

      emit({ key: "save", status: "running" });
      const saved = await saveDeal(recomputed.twin, record.lockToken);
      await persistRecommendationRunIfAny(saved.dealId, saved.twin, recomputed.recommendationRun);
      await saveDocuments(saved.dealId, documents);
      await recordAudit(saved.dealId, {
        actor: "user",
        action: "documents.analyze",
        node: saved.state,
        toolCalls: documents.map((d) => d.docType),
      });
      emit({ key: "save", status: "done", note: `상태 ${saved.state}` });

      dealUpdate = {
        dealId: saved.dealId,
        state: saved.state,
        twin: saved.twin,
        filled: merged.filled,
        deferred: merged.deferred,
        conflictCount: merged.conflicts.length,
        steps: recomputed.steps,
      };
    } else {
      // 거래에 붙이지 않은 단독 점검 — 병합·재계산·저장은 실행되지 않는다
      for (const key of [
        "merge",
        "exposure",
        "risk:fx",
        "risk:country",
        "risk:counterparty",
        "risk:settlement",
        "risk:document",
        "risk:liquidity",
        "risk:compliance",
        "risk:lead",
        "hedge",
        "candidates",
        "timeline",
        "save",
      ]) {
        emit({ key, status: "skipped", note: "거래에 연결되지 않은 단독 점검" });
      }
    }

    return {
      documents,
      discrepancies,
      deal: dealUpdate,
      summary: {
        rulesRun: RULE_COUNT,
        documentCount: documents.length,
        fieldCount: documents.reduce((n, d) => n + d.fields.length, 0),
        extraction: useLlm ? "llm+regex" : "regex",
        methods,
        unclassified,
        // 낮은 신뢰도 필드는 사용자 확인 대상 (기획서 12p)
        needsConfirmation: lowConfidence,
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
    return sseResponse(DOCUMENT_ANALYZE_STEPS, execute);
  }

  try {
    const payload = await execute(() => {});
    return NextResponse.json(payload, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof DealNotFound) {
      return NextResponse.json({ error: "거래를 찾을 수 없습니다." }, { status: 404 });
    }
    throw error;
  }
}

/** 스트리밍/비스트리밍 양쪽에서 같은 실패를 같은 문구로 내보내기 위한 표식 */
class DealNotFound extends Error {
  constructor() {
    super("거래를 찾을 수 없습니다.");
    this.name = "DealNotFound";
  }
}
