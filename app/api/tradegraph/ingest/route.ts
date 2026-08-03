import { tradeGraphError, tradeGraphJson } from "@/lib/tradegraph/api";
import { resolveExternalSourcePolicy } from "@/lib/tradegraph/source-policy";
import { fetchOfficialArtifact } from "@/lib/tradegraph/source-watcher";
import { ingestArtifact } from "@/lib/tradegraph/service";
import type { IncomingEventCandidate, SourceArtifact } from "@/lib/tradegraph/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface IngestBody {
  sourceUrl?: string;
  publisher?: string;
  sourceType?: SourceArtifact["sourceType"];
  publishedAt?: string;
  sourceReliability?: number;
  structuredEvent?: IncomingEventCandidate;
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as IngestBody;
    if (!body.sourceUrl || !body.publisher || !body.publishedAt) {
      return tradeGraphError(
        new Error("sourceUrl, publisher, publishedAt이 필요합니다."),
        400,
        "invalid_artifact",
      );
    }
    if (
      !body.sourceType ||
      !["official", "approved_market", "news"].includes(body.sourceType)
    ) {
      return tradeGraphError(
        new Error("sourceType(official|approved_market|news)를 명시해야 합니다."),
        400,
        "source_type_required",
      );
    }
    const sourceType = body.sourceType as Exclude<
      SourceArtifact["sourceType"],
      "internal_demo"
    >;
    let sourcePolicy: ReturnType<typeof resolveExternalSourcePolicy>;
    try {
      sourcePolicy = resolveExternalSourcePolicy({
        sourceUrl: body.sourceUrl,
        sourceType,
        requestedReliability: body.sourceReliability,
      });
    } catch (error) {
      return tradeGraphError(error, 400, "invalid_source_policy");
    }
    // 외부 호출자가 보낸 본문·해시·ID를 공식 원문으로 신뢰하지 않고 서버가 URL을 직접 수집한다.
    const artifact = await fetchOfficialArtifact({
      url: sourcePolicy.sourceUrl,
      publisher: body.publisher,
      sourceType,
      publishedAt: body.publishedAt,
      sourceReliability: sourcePolicy.sourceReliability,
    });
    artifact.structuredEvent = body.structuredEvent;
    const result = await ingestArtifact(artifact);
    const evidenceIds = result.analysis?.signals.flatMap((signal) => signal.evidenceIds) ??
      result.run.candidate.evidenceIds;
    return tradeGraphJson(result, {
      asOf: result.run.completedAt,
      evidenceIds,
      confidence: result.analysis?.forecast.confidence ?? 0.35,
      status: result.analysis ? result.analysis.signals[0]?.status ?? "conditional" : result.run.status,
      abstainReason: result.analysis
        ? result.analysis.forecast.abstainReason ?? null
        : result.run.abstainReason,
    });
  } catch (error) {
    return tradeGraphError(error, 422, "ingest_failed");
  }
}
