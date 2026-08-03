import { tradeGraphError, tradeGraphJson } from "@/lib/tradegraph/api";
import { listSignals } from "@/lib/tradegraph/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const dealId = url.searchParams.get("dealId");
    const eventId = url.searchParams.get("eventId");
    // 거래 단위 API 는 dealId 가 필수다. 어떤 거래인지 모르는 채로 위험을 말하지 않는다.
    // 전역 목록이 필요하면 scope=global 로 **명시**해야 한다 (운영 점검용).
    if (!dealId && !eventId && url.searchParams.get("scope") !== "global") {
      return tradeGraphError(
        new Error("dealId 파라미터가 필요합니다. 전역 조회는 scope=global 로 명시하세요."),
        400,
        "deal_id_required",
      );
    }
    const signals = await listSignals({ dealId, eventId });
    const latestAsOf = signals
      .map((signal) => signal.asOf)
      .filter((value) => Number.isFinite(Date.parse(value)))
      .sort((left, right) => Date.parse(right) - Date.parse(left))[0];
    const allAbstained =
      signals.length > 0 && signals.every((signal) => signal.status === "abstained");
    return tradeGraphJson(
      { signals, total: signals.length },
      {
        asOf: latestAsOf,
        evidenceIds: signals.flatMap((signal) => signal.evidenceIds),
        confidence: signals.length
          ? signals.reduce((sum, signal) => sum + signal.confidence, 0) / signals.length
          : 0,
        status: signals.length && !allAbstained ? "conditional" : "abstained",
        abstainReason:
          signals.length === 0
            ? "아직 검증된 Live Signal이 없습니다."
            : allAbstained
              ? "현재 Signal이 모두 판단 보류 상태입니다."
              : null,
      },
    );
  } catch (error) {
    return tradeGraphError(error, 500, "signal_list_failed");
  }
}
