import { assessNovelty, findHistoricalAnalogs } from "@/lib/tradegraph/analog";
import { tradeGraphError, tradeGraphJson } from "@/lib/tradegraph/api";
import { calculateHistoricalOutcomes } from "@/lib/tradegraph/event-study";
import { tradeGraphDataMode } from "@/lib/tradegraph/config";
import { getDomainEvent, graphState } from "@/lib/tradegraph/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ eventId: string }> };

export async function GET(_request: Request, { params }: Params) {
  try {
    const { eventId } = await params;
    const event = await getDomainEvent(eventId);
    if (!event) return tradeGraphError(new Error("사건을 찾을 수 없습니다."), 404, "event_not_found");
    const analogs = await findHistoricalAnalogs(event);
    const state = await graphState();
    const outcomes = calculateHistoricalOutcomes(analogs, state.events, {
      dataMode: tradeGraphDataMode(),
      knowledgeCutoff: event.releasedAt,
    });
    const novelty = assessNovelty(event, analogs);
    return tradeGraphJson({ analogs, outcomes, novelty }, {
      asOf: event.releasedAt,
      evidenceIds: analogs.flatMap((analog) => analog.evidenceIds),
      confidence: analogs[0]?.totalSimilarity ?? 0,
      status: analogs.length ? "conditional" : "abstained",
      abstainReason: analogs.length ? null : "유사사건 최소 기준을 충족한 사례가 없습니다.",
    });
  } catch (error) {
    return tradeGraphError(error, 500, "analog_search_failed");
  }
}
