import { NextResponse } from "next/server";

import {
  DEAL_CREATE_STEPS,
  DEAL_REGISTER_STEPS,
  sseResponse,
  type StepEmitter,
} from "@/lib/agent/progress";
import { buildTwinFromIntake, type DealIntake } from "@/lib/deal/intake";
import { persistRecommendationRunIfAny, recomputeTwin } from "@/lib/deal/recompute";
import { createDeal, listDeals, recordAudit, saveDeal, saveDocuments } from "@/lib/deal/repository";
import { mergeDocumentsIntoTwin } from "@/lib/documents/merge";
import type { Discrepancy, PaymentMethod, TradeDocument } from "@/lib/models/deal-twin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const METHODS: PaymentMethod[] = ["LC_SIGHT", "LC_USANCE", "OA", "DP", "DA", "TT_ADVANCE"];

/** GET /api/deals — 거래 목록 */
export async function GET() {
  const deals = await listDeals();
  return NextResponse.json({ deals, count: deals.length }, { headers: { "Cache-Control": "no-store" } });
}

/**
 * POST /api/deals — 거래 등록.
 *
 * 파이프라인의 시작점이다. 기본은 등록과 동시에 1차 분석까지 돌린다 —
 * API 를 직접 호출하는 쪽(스크립트·테스트)은 거래 하나를 완성된 상태로 원한다.
 *
 * `analyze: false` 를 주면 **등록만** 한다. 수출입관리 화면이 이 경로를 쓴다:
 * 위험 7축·헤지·금융후보는 AI분석 탭에서 사람이 시작한다. 그때 twin.risk 는 아직
 * null 이고, 목록은 그 거래를 "미분석"으로 표시한다 — 0점이 아니라 모른다는 뜻이다.
 */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as
    | (Partial<DealIntake> & { documents?: unknown; discrepancies?: unknown; analyze?: unknown })
    | null;
  if (!body) {
    return NextResponse.json({ error: "JSON 본문이 필요합니다." }, { status: 400 });
  }

  if (body.direction !== "export" && body.direction !== "import") {
    return NextResponse.json({ error: "direction 은 export 또는 import 여야 합니다." }, { status: 400 });
  }
  if (body.paymentMethod && !METHODS.includes(body.paymentMethod)) {
    return NextResponse.json(
      { error: `paymentMethod 는 다음 중 하나여야 합니다: ${METHODS.join(", ")}` },
      { status: 400 },
    );
  }

  const intake: DealIntake = {
    companyName: String(body.companyName ?? "").trim(),
    companySize: body.companySize,
    direction: body.direction,
    counterpartyCountry: String(body.counterpartyCountry ?? "").trim(),
    counterpartyName: body.counterpartyName,
    currency: String(body.currency ?? "").trim(),
    amount: Number(body.amount),
    paymentMethod: body.paymentMethod,
    latestShipmentDate: body.latestShipmentDate,
    expectedPaymentDate: body.expectedPaymentDate,
    contractDate: body.contractDate,
    lcExpiryDate: body.lcExpiryDate,
    incoterms: body.incoterms,
    hsCode: body.hsCode,
    productDesc: body.productDesc,
    offsettingFlows: body.offsettingFlows,
  };

  /**
   * 패키지 인입(POST /api/intake/package)이 이미 분류·추출·교차검증까지 끝낸 서류.
   * 없으면 지금까지처럼 조건만으로 등록한다.
   */
  const documents = Array.isArray(body.documents) ? (body.documents as TradeDocument[]) : [];
  const discrepancies = Array.isArray(body.discrepancies)
    ? (body.discrepancies as Discrepancy[])
    : [];

  // 명시적으로 false 일 때만 분석을 건너뛴다 — 값이 빠진 호출은 지금까지와 같이 동작한다
  const analyze = body.analyze !== false;

  const { twin, issues } = buildTwinFromIntake(intake);
  const errors = issues.filter((i) => i.severity === "error");
  if (errors.length > 0) {
    return NextResponse.json({ error: "입력을 확인하세요.", issues }, { status: 422 });
  }

  /**
   * 등록 + 1차 분석. 실패해도 거래는 남는다 — 다시 계산하면 되기 때문이다.
   * emit 은 진행 표시용이며, 없으면(비스트리밍 호출) 아무 일도 하지 않는다.
   */
  const execute = async (emit: StepEmitter) => {
    emit({ key: "intake", status: "done", note: `현금흐름 ${(twin.cashflows ?? []).length}건 생성` });

    emit({ key: "persist", status: "running" });
    const record = await createDeal(twin);
    await recordAudit(record.dealId, { actor: "user", action: "deal.create" });
    emit({ key: "persist", status: "done", note: `거래번호 ${record.dealId}` });

    /**
     * 패키지로 들어온 서류를 같은 트랜잭션 흐름에 붙인다.
     *
     * 등록 따로 · 서류 따로 두 번 돌리면 그 사이의 twin 이 "서류 없는 거래"로 한 번 저장되고,
     * 위험 7축이 서류 축 보류 상태로 한 번 계산됐다가 곧바로 뒤집힌다.
     * 여기서 병합하면 재계산이 처음부터 서류를 아는 상태로 딱 한 번 돈다.
     */
    let merged = record.twin;
    let documentNote: string | undefined;
    if (documents.length > 0) {
      const result = mergeDocumentsIntoTwin(record.twin, documents);
      result.twin.discrepancies = [...discrepancies, ...result.conflicts];
      merged = result.twin;
      documentNote = `서류 ${documents.length}건 반영 · 충돌 ${result.conflicts.length}건`;
    }

    let analyzed = record;
    let steps: { step: string; ran: boolean; note?: string }[] = [];

    /*
     * 등록만 하는 경로. 서류를 붙인 twin 을 그대로 저장하고 끝낸다.
     *
     * 파생값(risk·hedge·candidates)은 만들지 않는다 — 비어 있는 것이 곧 "아직 분석하지
     * 않았다"는 사실이고, 화면은 그걸 보고 미분석 배지를 띄운다. 여기서 빈 껍데기라도
     * 채워 두면 목록이 분석된 거래와 구분되지 않는다.
     */
    if (!analyze) {
      emit({ key: "documents", status: documents.length > 0 ? "running" : "skipped" });
      if (documents.length > 0) {
        emit({ key: "documents", status: "done", note: documentNote });
      }

      emit({ key: "save", status: "running" });
      analyzed = await saveDeal(merged, record.lockToken);
      if (documents.length > 0) {
        await saveDocuments(analyzed.dealId, documents);
        await recordAudit(analyzed.dealId, {
          actor: "user",
          action: "documents.package",
          node: analyzed.state,
          toolCalls: documents.map((d) => d.docType),
        });
      }
      emit({ key: "save", status: "done", note: "분석은 AI분석 탭에서 시작합니다" });

      return {
        dealId: analyzed.dealId,
        state: analyzed.state,
        twin: analyzed.twin,
        analyzed: false,
        issues,
        steps,
      };
    }

    try {
      const result = await recomputeTwin(merged, { onStep: emit });
      emit({ key: "save", status: "running" });
      analyzed = await saveDeal(result.twin, record.lockToken);
      await persistRecommendationRunIfAny(analyzed.dealId, analyzed.twin, result.recommendationRun);
      if (documents.length > 0) {
        await saveDocuments(analyzed.dealId, documents);
        await recordAudit(analyzed.dealId, {
          actor: "user",
          action: "documents.package",
          node: analyzed.state,
          toolCalls: documents.map((d) => d.docType),
        });
      }
      steps = result.steps;
      emit({
        key: "save",
        status: "done",
        note: [`상태 ${analyzed.state}`, documentNote].filter(Boolean).join(" · "),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      steps = [{ step: "recompute", ran: false, note: message }];
      emit({ key: "save", status: "failed", note: message });
    }

    return {
      dealId: analyzed.dealId,
      state: analyzed.state,
      twin: analyzed.twin,
      analyzed: true,
      issues, // warning 은 화면에 그대로 띄운다
      steps,
    };
  };

  // 진행 과정을 보고 싶은 호출자는 stream=1 을 준다. 계산 경로는 동일하다.
  if (new URL(req.url).searchParams.get("stream") === "1") {
    return sseResponse(analyze ? DEAL_CREATE_STEPS : DEAL_REGISTER_STEPS, execute);
  }

  const payload = await execute(() => {});
  return NextResponse.json(payload, {
    status: 201,
    headers: { "Cache-Control": "no-store" },
  });
}
