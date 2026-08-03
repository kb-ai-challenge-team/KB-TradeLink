import { tradeGraphError, tradeGraphJson } from "@/lib/tradegraph/api";
import { getDealReassessment } from "@/lib/tradegraph/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ dealId: string; reassessmentId: string }> };

export async function GET(_request: Request, { params }: Params) {
  try {
    const { dealId, reassessmentId } = await params;
    const record = await getDealReassessment(dealId, reassessmentId);
    if (!record) {
      return tradeGraphError(
        new Error("해당 거래의 재평가 기록을 찾지 못했습니다."),
        404,
        "reassessment_not_found",
      );
    }
    return tradeGraphJson(record, {
      asOf: record.triggeredAt,
      evidenceIds: record.evidenceIds,
      confidence: record.forecastSummary.confidence,
      status: record.assessment.status,
      abstainReason: record.assessment.abstainReason ?? null,
    });
  } catch (error) {
    return tradeGraphError(error, 503, "reassessment_unavailable");
  }
}
