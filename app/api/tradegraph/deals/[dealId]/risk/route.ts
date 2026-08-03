import { tradeGraphError, tradeGraphJson } from "@/lib/tradegraph/api";
import { tradeGraphConfig } from "@/lib/tradegraph/config";
import { dealInputFromTwin } from "@/lib/tradegraph/deal-risk";
import { getDeal } from "@/lib/deal/repository";
import { listSignals } from "@/lib/tradegraph/repository";
import { analyzeEvent, demoDealInputs } from "@/lib/tradegraph/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ dealId: string }> };

export async function GET(request: Request, { params }: Params) {
  try {
    const { dealId } = await params;
    const url = new URL(request.url);
    const eventIdFromQuery = url.searchParams.get("eventId");
    const recentSignals = await listSignals({ dealId });
    const eventId =
      eventIdFromQuery ??
      recentSignals.find(
        (signal) => signal.dealId === dealId && signal.eventId,
      )?.eventId;
    if (!eventId) {
      return tradeGraphError(
        new Error("분석할 committed event가 없습니다. 먼저 demo 사건을 실행하세요."),
        404,
        "event_required",
      );
    }

    let dealInput =
      tradeGraphConfig.mode === "demo" || tradeGraphConfig.mode === "test"
        ? demoDealInputs.find((deal) => deal.dealId === dealId) ?? null
        : null;
    if (!dealInput) {
      const record = await getDeal(dealId);
      dealInput = record ? dealInputFromTwin(record.twin) : null;
    }
    if (!dealInput) {
      return tradeGraphError(
        new Error("거래 순노출 또는 결제일을 확인할 수 없어 판단을 보류합니다."),
        422,
        "deal_exposure_unavailable",
      );
    }
    const analysis = await analyzeEvent(eventId, [dealInput], { persist: false });
    const assessment = analysis.dealRisks[0];
    return tradeGraphJson(assessment, {
      asOf: assessment.asOf,
      evidenceIds: assessment.evidenceIds,
      confidence: analysis.forecast.confidence,
      status: assessment.status,
      abstainReason: assessment.abstainReason,
    });
  } catch (error) {
    return tradeGraphError(error, 503, "deal_risk_unavailable");
  }
}
