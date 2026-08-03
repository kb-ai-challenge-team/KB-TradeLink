import { tradeGraphDataMode } from "@/lib/tradegraph/config";
import type {
  TradeGraphEnvelope,
  TradeGraphStatus,
} from "@/lib/tradegraph/types";

export function tradeGraphEnvelope<T>(
  data: T,
  options: {
    asOf?: string;
    evidenceIds?: string[];
    confidence?: number;
    status?: TradeGraphStatus;
    abstainReason?: string | null;
  } = {},
): TradeGraphEnvelope<T> {
  return {
    asOf: options.asOf ?? new Date().toISOString(),
    dataMode: tradeGraphDataMode(),
    evidenceIds: [...new Set(options.evidenceIds ?? [])],
    confidence: Math.max(0, Math.min(1, options.confidence ?? 1)),
    status: options.status ?? "confirmed",
    abstainReason: options.abstainReason ?? null,
    data,
  };
}

export function tradeGraphJson<T>(
  data: T,
  options: Parameters<typeof tradeGraphEnvelope<T>>[1] & { httpStatus?: number } = {},
): Response {
  return Response.json(tradeGraphEnvelope(data, options), {
    status: options.httpStatus ?? 200,
    headers: { "Cache-Control": "no-store", "X-TradeGraph-Data-Mode": tradeGraphDataMode() },
  });
}

export function tradeGraphError(
  error: unknown,
  httpStatus = 400,
  code = "tradegraph_error",
): Response {
  const message = error instanceof Error ? error.message : String(error);
  return tradeGraphJson(
    { error: { code, message } },
    {
      httpStatus,
      confidence: 0,
      status: "error",
      abstainReason: message,
      evidenceIds: [],
    },
  );
}
