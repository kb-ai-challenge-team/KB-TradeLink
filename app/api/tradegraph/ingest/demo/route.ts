import { tradeGraphError, tradeGraphJson } from "@/lib/tradegraph/api";
import { tradeGraphConfig } from "@/lib/tradegraph/config";
import { demoScenarios } from "@/lib/tradegraph/demo-fixtures";
import { assertDemoScenario, ingestDemoScenario } from "@/lib/tradegraph/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function demoModeOnly(): Response | null {
  return tradeGraphConfig.mode === "demo" || tradeGraphConfig.mode === "test"
    ? null
    : tradeGraphError(
        new Error("Demo fixture ingest는 TRADEGRAPH_MODE=demo|test에서만 허용됩니다."),
        403,
        "demo_mode_required",
      );
}

export async function GET() {
  const denied = demoModeOnly();
  if (denied) return denied;
  return tradeGraphJson({ scenarios: demoScenarios }, { status: "confirmed" });
}

export async function POST(request: Request) {
  try {
    const denied = demoModeOnly();
    if (denied) return denied;
    const body = (await request.json()) as { scenario?: string };
    const scenario = assertDemoScenario(body.scenario ?? "");
    const result = await ingestDemoScenario(scenario);
    const data = result.analysis
      ? {
          ...result,
          baseline: result.analysis.baselineForecast,
          contextual: result.analysis.forecast,
          providerForecast: result.analysis.conditionalForecast,
          provider: result.analysis.conditionalForecast.diagnostics.provider,
          isMock: result.analysis.conditionalForecast.diagnostics.isMock,
          eventTime: result.analysis.event.eventTime,
          dueDate: result.analysis.dealRisks[0]?.exposure.dueDate ?? null,
          budgetRate: 1320,
        }
      : result;
    return tradeGraphJson(data, {
      asOf: result.run.completedAt,
      evidenceIds: [
        ...new Set([
          ...result.signals.flatMap((signal) => signal.evidenceIds),
          ...(result.partialAnalogSearch?.evidenceIds ?? []),
        ]),
      ],
      confidence: result.analysis?.forecast.confidence ?? 0.2,
      status: result.analysis
        ? result.analysis.forecast.status === "calibrated"
          ? "conditional"
          : "abstained"
        : "abstained",
      abstainReason:
        result.analysis?.forecast.abstainReason ??
        result.run.abstainReason,
    });
  } catch (error) {
    return tradeGraphError(error, 400, "demo_ingest_failed");
  }
}
