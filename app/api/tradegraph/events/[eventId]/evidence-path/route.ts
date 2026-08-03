import { tradeGraphError, tradeGraphJson } from "@/lib/tradegraph/api";
import { tradeGraphConfig } from "@/lib/tradegraph/config";
import { getDeal } from "@/lib/deal/repository";
import { dealInputFromTwin } from "@/lib/tradegraph/deal-risk";
import { analyzeEvent, demoDealInputs } from "@/lib/tradegraph/service";
import type { ContextualDealInput } from "@/lib/tradegraph/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ eventId: string }> };

export async function GET(request: Request, { params }: Params) {
  try {
    const { eventId } = await params;
    const dealId = new URL(request.url).searchParams.get("dealId");
    let deals: ContextualDealInput[] = [];
    if (dealId) {
      const demoDeal =
        tradeGraphConfig.mode === "demo" || tradeGraphConfig.mode === "test"
          ? demoDealInputs.find((deal) => deal.dealId === dealId)
          : undefined;
      const record = demoDeal ? null : await getDeal(dealId);
      const resolved = demoDeal ?? (record ? dealInputFromTwin(record.twin) : null);
      if (!resolved) {
        return tradeGraphError(
          new Error("Evidence Path에 연결할 거래 순노출을 확인할 수 없습니다."),
          422,
          "deal_exposure_unavailable",
        );
      }
      deals = [resolved];
    }
    const analysis = await analyzeEvent(eventId, deals, { persist: false });
    return tradeGraphJson(analysis.evidencePath, {
      asOf: analysis.forecast.asOf,
      evidenceIds: analysis.forecast.evidenceIds,
      confidence: analysis.forecast.confidence,
      status: analysis.forecast.status === "calibrated" ? "conditional" : "abstained",
      abstainReason: analysis.forecast.abstainReason,
    });
  } catch (error) {
    return tradeGraphError(error, 404, "evidence_path_unavailable");
  }
}
