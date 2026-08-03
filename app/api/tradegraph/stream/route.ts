import { tradeGraphEnvelope } from "@/lib/tradegraph/api";
import { tradeGraphEventBus } from "@/lib/tradegraph/event-bus";
import type { StreamEvent, TradeGraphStatus } from "@/lib/tradegraph/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const encoder = new TextEncoder();

function encode(event: StreamEvent | { id: string; event: "connected"; at: string; data: Record<string, unknown> }) {
  const allowedStatuses = new Set<TradeGraphStatus>([
    "confirmed",
    "conditional",
    "abstained",
    "pending_review",
    "rejected",
    "error",
  ]);
  const rawStatus = event.data.status;
  const status =
    typeof rawStatus === "string" && allowedStatuses.has(rawStatus as TradeGraphStatus)
      ? (rawStatus as TradeGraphStatus)
      : event.event === "knowledge_update_proposed"
        ? "pending_review"
        : event.event === "connected" || event.event === "knowledge_update_committed"
          ? "confirmed"
          : "conditional";
  const evidenceIds = Array.isArray(event.data.evidenceIds)
    ? event.data.evidenceIds.filter(
        (value): value is string => typeof value === "string",
      )
    : [];
  const rawConfidence = event.data.confidence;
  const abstainReason =
    typeof event.data.abstainReason === "string"
      ? event.data.abstainReason
      : status === "abstained"
        ? "실시간 처리 단계가 판단 보류 상태입니다."
        : null;
  const envelope = tradeGraphEnvelope(event.data, {
    asOf: event.at,
    evidenceIds,
    confidence:
      typeof rawConfidence === "number" && Number.isFinite(rawConfidence)
        ? rawConfidence
        : event.event === "connected"
          ? 1
          : 0,
    status,
    abstainReason,
  });
  return encoder.encode(
    `id: ${event.id}\nevent: ${event.event}\ndata: ${JSON.stringify(envelope)}\n\n`,
  );
}

export async function GET(request: Request) {
  let unsubscribe = () => {};
  let heartbeat: ReturnType<typeof setInterval> | null = null;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const lastEventId =
        request.headers.get("last-event-id") ??
        new URL(request.url).searchParams.get("lastEventId");
      controller.enqueue(
        encode({
          id: `connected-${Date.now()}`,
          event: "connected",
          at: new Date().toISOString(),
          data: { message: "TradeGraph Live SSE connected" },
        }),
      );
      if (lastEventId) {
        for (const event of tradeGraphEventBus.after(lastEventId)) {
          controller.enqueue(encode(event));
        }
      }
      unsubscribe = tradeGraphEventBus.subscribe((event) => controller.enqueue(encode(event)));
      heartbeat = setInterval(() => controller.enqueue(encoder.encode(": heartbeat\n\n")), 15_000);
      request.signal.addEventListener("abort", () => {
        unsubscribe();
        if (heartbeat) clearInterval(heartbeat);
        try {
          controller.close();
        } catch {
          // 이미 닫힌 stream
        }
      });
    },
    cancel() {
      unsubscribe();
      if (heartbeat) clearInterval(heartbeat);
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
