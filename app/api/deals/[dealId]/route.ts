import { NextResponse } from "next/server";

import { RECOMPUTE_STEPS, sseResponse, type StepEmitter } from "@/lib/agent/progress";
import { recomputeDeal } from "@/lib/deal/recompute";
import { deleteDeal, getDeal } from "@/lib/deal/repository";
import { deleteDealDocuments } from "@/lib/storage/s3";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ dealId: string }> };

/** GET /api/deals/:id — twin 전체 */
export async function GET(_req: Request, { params }: Params) {
  const { dealId } = await params;
  const record = await getDeal(dealId);
  if (!record) return NextResponse.json({ error: "거래를 찾을 수 없습니다." }, { status: 404 });

  return NextResponse.json(
    { dealId: record.dealId, state: record.state, twin: record.twin, updatedAt: record.updatedAt },
    { headers: { "Cache-Control": "no-store" } },
  );
}

/**
 * POST /api/deals/:id — 분석(재계산).
 *
 * 위험 7축·헤지·금융후보·일정을 만든다. AI분석 탭의 "분석 시작"이 이 경로를 탄다.
 * 멱등이므로 여러 번 눌러도 같은 결과다 (시드가 거래 ID 해시로 고정돼 있다).
 *
 * `stream=1` 이면 단계 전이를 SSE 로 흘려보낸다. 계산 경로는 완전히 동일하다 —
 * 진행 표시를 위해 별도 파이프라인을 두면 화면과 실제 계산이 갈라진다.
 */
export async function POST(req: Request, { params }: Params) {
  const { dealId } = await params;
  const url = new URL(req.url);
  const preference = (url.searchParams.get("preference") ?? "balanced") as
    | "cost"
    | "speed"
    | "stability"
    | "balanced";

  const execute = async (emit: StepEmitter) => {
    const outcome = await recomputeDeal(dealId, { preference, onStep: emit });
    // 스트림에서는 이 예외가 error 이벤트가 되고, 일반 호출에서는 아래에서 404 로 바뀐다
    if (!outcome) throw new DealNotFound();

    return {
      dealId: outcome.record.dealId,
      state: outcome.record.state,
      twin: outcome.record.twin,
      steps: outcome.result.steps,
      elapsedMs: outcome.result.elapsedMs,
    };
  };

  if (url.searchParams.get("stream") === "1") {
    return sseResponse(RECOMPUTE_STEPS, execute);
  }

  try {
    return NextResponse.json(await execute(() => {}), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    if (error instanceof DealNotFound) {
      return NextResponse.json({ error: "거래를 찾을 수 없습니다." }, { status: 404 });
    }
    throw error;
  }
}

/** 없는 거래 — 스트림과 일반 응답이 같은 실행 경로를 쓰도록 예외로 올린다 */
class DealNotFound extends Error {
  constructor() {
    super("거래를 찾을 수 없습니다.");
    this.name = "DealNotFound";
  }
}

export async function DELETE(_req: Request, { params }: Params) {
  const { dealId } = await params;
  // 원본을 먼저 지운다. DB 행이 사라진 뒤에는 어떤 키가 이 거래 것이었는지 알 수 없다.
  const removedFiles = await deleteDealDocuments(dealId);
  await deleteDeal(dealId);
  return NextResponse.json({ deleted: dealId, removedFiles });
}
