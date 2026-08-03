import { tradeGraphError, tradeGraphJson } from "@/lib/tradegraph/api";
import { listDealReassessments } from "@/lib/tradegraph/repository";
import { storeEnabled } from "@/lib/tradegraph/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ dealId: string }> };

/**
 * 재평가 이력 목록.
 *
 * 기존 /risk, /evidence-path 는 analyzeEvent(persist:false) 로 **오늘 값을 다시
 * 계산**한다. 과거 항목에 그걸 쓰면 "그때 이렇게 알려드렸다"를 주장할 수 없다.
 * 이 라우트는 저장된 레코드만 읽는다.
 *
 * persisted 를 함께 내려보낸다. DB 가 없으면 이력이 프로세스 메모리에만 있어
 * 재시작하면 사라지는데, 화면이 그 사실을 숨기면 "감사 기록이 남는다"고
 * 착각하게 된다.
 */
export async function GET(request: Request, { params }: Params) {
  try {
    const { dealId } = await params;
    const raw = new URL(request.url).searchParams.get("limit");
    const parsed = Number(raw);
    const limit =
      raw !== null && Number.isFinite(parsed) ? Math.max(1, Math.min(100, Math.trunc(parsed))) : 20;

    const items = await listDealReassessments(dealId, limit);
    return tradeGraphJson(
      { dealId, items, persisted: storeEnabled() },
      {
        asOf: items[0]?.triggeredAt ?? new Date().toISOString(),
        evidenceIds: [],
        confidence: 1,
        status: "confirmed",
        abstainReason: null,
      },
    );
  } catch (error) {
    return tradeGraphError(error, 503, "reassessments_unavailable");
  }
}
