import { tradeGraphError, tradeGraphJson } from "@/lib/tradegraph/api";
import { getSignal } from "@/lib/tradegraph/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ signalId: string }> };

export async function GET(_request: Request, { params }: Params) {
  try {
    const { signalId } = await params;
    const signal = await getSignal(signalId);
    if (!signal) return tradeGraphError(new Error("Signal을 찾을 수 없습니다."), 404, "signal_not_found");
    return tradeGraphJson(signal, {
      asOf: signal.asOf,
      evidenceIds: signal.evidenceIds,
      confidence: signal.confidence,
      status: signal.status,
      abstainReason: signal.abstainReason,
    });
  } catch (error) {
    return tradeGraphError(error, 500, "signal_read_failed");
  }
}
