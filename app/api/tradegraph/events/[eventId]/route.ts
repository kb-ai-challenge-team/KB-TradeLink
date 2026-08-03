import { tradeGraphError, tradeGraphJson } from "@/lib/tradegraph/api";
import { getDomainEvent } from "@/lib/tradegraph/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ eventId: string }> };

export async function GET(_request: Request, { params }: Params) {
  try {
    const { eventId } = await params;
    const event = await getDomainEvent(eventId);
    if (!event) return tradeGraphError(new Error("사건을 찾을 수 없습니다."), 404, "event_not_found");
    const status =
      event.reviewStatus === "confirmed" ? "confirmed"
      : event.reviewStatus === "conflicting" ? "pending_review"
      : ["rejected", "deprecated", "superseded"].includes(event.reviewStatus) ? "rejected"
      : event.reviewStatus === "abstained" ? "abstained"
      : "conditional";
    return tradeGraphJson(event, {
      asOf: event.releasedAt,
      evidenceIds: event.evidenceIds,
      confidence: event.confidence,
      status,
      abstainReason:
        event.reviewStatus === "conflicting"
          ? "동일 범위의 상충 주장이 있어 검토가 필요합니다."
          : status === "rejected" || status === "abstained"
            ? `event_review_status:${event.reviewStatus}`
            : null,
    });
  } catch (error) {
    return tradeGraphError(error, 500, "event_read_failed");
  }
}
