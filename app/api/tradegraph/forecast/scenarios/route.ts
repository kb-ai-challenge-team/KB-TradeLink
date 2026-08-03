import { tradeGraphError, tradeGraphJson } from "@/lib/tradegraph/api";
import { scenarioForecasts } from "@/lib/tradegraph/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      eventId?: string;
      scenarios?: Array<{
        scenarioId: string;
        intervalScale?: number;
        medianShiftPct?: number;
      }>;
    };
    if (
      typeof body.eventId !== "string" ||
      !body.eventId.trim() ||
      !Array.isArray(body.scenarios) ||
      body.scenarios.length === 0 ||
      body.scenarios.length > 20
    ) {
      return tradeGraphError(
        new Error("eventId와 1~20개의 scenarios가 필요합니다."),
        400,
        "invalid_scenario_request",
      );
    }
    const scenarioIds = new Set<string>();
    for (const scenario of body.scenarios) {
      if (
        !scenario ||
        typeof scenario.scenarioId !== "string" ||
        !scenario.scenarioId.trim() ||
        scenario.scenarioId.length > 128 ||
        scenarioIds.has(scenario.scenarioId) ||
        (scenario.intervalScale !== undefined &&
          !Number.isFinite(scenario.intervalScale)) ||
        (scenario.medianShiftPct !== undefined &&
          !Number.isFinite(scenario.medianShiftPct))
      ) {
        return tradeGraphError(
          new Error("scenarioId는 고유해야 하며 scale/shift는 유한한 숫자여야 합니다."),
          400,
          "invalid_scenario_definition",
        );
      }
      scenarioIds.add(scenario.scenarioId);
    }
    const results = await scenarioForecasts({
      eventId: body.eventId,
      scenarios: body.scenarios,
    });
    const evidenceIds = results.flatMap((result) => result.forecast.evidenceIds);
    const abstained = results.some((result) => result.forecast.status !== "calibrated");
    return tradeGraphJson({ forecasts: results }, {
      asOf: results[0]?.forecast.asOf,
      evidenceIds,
      confidence: results[0]?.forecast.confidence ?? 0,
      status: abstained ? "abstained" : "conditional",
      abstainReason: abstained
        ? results.find((result) => result.forecast.abstainReason)?.forecast.abstainReason ??
          "기본 forecast의 보류 상태를 scenario가 해제할 수 없습니다."
        : null,
    });
  } catch (error) {
    return tradeGraphError(error, 422, "scenario_forecast_failed");
  }
}
