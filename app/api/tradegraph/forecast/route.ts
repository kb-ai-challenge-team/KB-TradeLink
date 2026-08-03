import { tradeGraphError, tradeGraphJson } from "@/lib/tradegraph/api";
import { tradeGraphConfig } from "@/lib/tradegraph/config";
import { getDeal } from "@/lib/deal/repository";
import { dealInputFromTwin } from "@/lib/tradegraph/deal-risk";
import { analyzeEvent, demoDealInputs } from "@/lib/tradegraph/service";
import type { ContextualDealInput } from "@/lib/tradegraph/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      eventId?: string;
      dealId?: string;
      deals?: ContextualDealInput[];
    };
    if (typeof body.eventId !== "string" || !body.eventId.trim()) {
      return tradeGraphError(new Error("eventId가 필요합니다."), 400, "event_id_required");
    }
    if (body.dealId && body.deals) {
      return tradeGraphError(
        new Error("dealId와 deals를 동시에 보낼 수 없습니다."),
        400,
        "ambiguous_deal_input",
      );
    }
    if (
      body.deals &&
      !["demo", "test"].includes(tradeGraphConfig.mode)
    ) {
      return tradeGraphError(
        new Error("운영 모드에서는 소유권이 확인된 dealId만 허용됩니다."),
        403,
        "server_side_deal_required",
      );
    }
    let deals = body.deals ?? [];
    if (!Array.isArray(deals) || deals.length > 50) {
      return tradeGraphError(new Error("deals는 최대 50건의 배열이어야 합니다."), 400, "invalid_deals");
    }
    if (body.dealId) {
      const demoDeal =
        tradeGraphConfig.mode === "demo" || tradeGraphConfig.mode === "test"
          ? demoDealInputs.find((deal) => deal.dealId === body.dealId)
          : undefined;
      const record = demoDeal ? null : await getDeal(body.dealId);
      const resolved = demoDeal ?? (record ? dealInputFromTwin(record.twin) : null);
      if (!resolved) {
        return tradeGraphError(
          new Error("dealId의 순노출·통화·결제일을 확인할 수 없습니다."),
          422,
          "deal_exposure_unavailable",
        );
      }
      deals = [resolved];
    }
    for (const deal of deals) {
      if (
        !deal ||
        typeof deal.dealId !== "string" ||
        !deal.dealId.trim() ||
        !["export", "import"].includes(deal.direction) ||
        !["receivable", "payable"].includes(deal.exposureDirection) ||
        typeof deal.currency !== "string" ||
        !/^[A-Z]{3}$/u.test(deal.currency) ||
        !Number.isFinite(deal.netAmount) ||
        deal.netAmount <= 0 ||
        !Number.isFinite(Date.parse(deal.dueDate)) ||
        (deal.dueDateKnownAt !== undefined &&
          !Number.isFinite(Date.parse(deal.dueDateKnownAt))) ||
        (deal.currentHedgeRatio !== undefined &&
          (!Number.isFinite(deal.currentHedgeRatio) ||
            deal.currentHedgeRatio < 0 ||
            deal.currentHedgeRatio > 1)) ||
        [deal.budgetRate, deal.targetKrwReceipt, deal.maximumKrwPayment].some(
          (value) => value !== undefined && (!Number.isFinite(value) || value <= 0),
        )
      ) {
        return tradeGraphError(
          new Error("deals 항목의 방향·통화·금액·결제일·헤지비율이 유효하지 않습니다."),
          400,
          "invalid_deal_input",
        );
      }
    }
    // 예측 조회는 Signal/DealTwin 상태를 변경하지 않는다. 수집 pipeline만 persist한다.
    const analysis = await analyzeEvent(body.eventId, deals, { persist: false });
    return tradeGraphJson(
      {
        covariateFrame: analysis.covariateFrame,
        baseline: analysis.baselineForecast,
        contextual: analysis.forecast,
        providerForecast: analysis.conditionalForecast,
        provider: analysis.conditionalForecast.diagnostics.provider,
        isMock: analysis.conditionalForecast.diagnostics.isMock,
        eventTime: analysis.event.eventTime,
        dueDate: analysis.dealRisks[0]?.exposure.dueDate ?? null,
        budgetRate: deals[0]?.budgetRate ?? null,
        baselineForecast: analysis.baselineForecast,
        conditionalForecast: analysis.conditionalForecast,
        forecast: analysis.forecast,
        dealRisks: analysis.dealRisks,
        novelty: analysis.novelty,
        analogs: analysis.analogs,
        outcomes: analysis.outcomes,
        evidencePath: analysis.evidencePath,
      },
      {
        asOf: analysis.forecast.asOf,
        evidenceIds: analysis.forecast.evidenceIds,
        confidence: analysis.forecast.confidence,
        status: analysis.forecast.status === "calibrated" ? "conditional" : "abstained",
        abstainReason: analysis.forecast.abstainReason,
      },
    );
  } catch (error) {
    return tradeGraphError(error, 422, "forecast_failed");
  }
}
