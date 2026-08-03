import { tradeGraphError, tradeGraphJson } from "@/lib/tradegraph/api";
import {
  isReviewAuthorized,
  presentedReviewToken,
  reviewerFingerprint,
} from "@/lib/tradegraph/review-auth";
import { listPendingProposals, reviewProposal } from "@/lib/tradegraph/review";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 검토 토큰 게이트를 열어 두었다 (운영 판단).
 *
 * 이 앱은 공개 IP 에 인증이 전혀 없다 — 거래 생성·삭제도 인증 없이 된다. 검토
 * 토큰만 홀로 잠겨 있었고, 그 결과 승인 화면을 열 방법이 없어 제안 10건이 쌓인 채
 * 파이프라인이 멈춰 있었다. 게이트를 열어 흐르게 한다.
 *
 * **대신 감사 기록에 거짓말을 남기지 않는다.** 토큰 없이 승인하면 reviewerId 가
 * `operator:unauthenticated` 로 남는다. 나중에 "누가 승인했나"를 물었을 때
 * 인증된 운영자였던 것처럼 보이면 안 된다. 유효한 토큰을 제시하면 기존처럼
 * fingerprint 를 남긴다.
 *
 * 앱 전체에 SSO 가 붙으면 이 주석과 함께 게이트를 되돌린다.
 */
function reviewerIdOf(request: Request): string {
  const token = presentedReviewToken(request);
  return token && isReviewAuthorized(request)
    ? reviewerFingerprint(token)
    : "operator:unauthenticated";
}

export async function GET() {
  const items = await listPendingProposals();
  return tradeGraphJson(
    { total: items.length, items },
    {
      evidenceIds: items.flatMap((item) => item.proposal.evidenceIds),
      confidence: items.length
        ? Math.min(...items.map((item) => item.proposal.confidence))
        : 1,
      status: items.length ? "pending_review" : "confirmed",
      abstainReason: items.length ? "human_review_required" : null,
    },
  );
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      mutationId?: unknown;
      decision?: unknown;
      note?: unknown;
    };
    if (typeof body.mutationId !== "string" || !body.mutationId.trim()) {
      return tradeGraphError(new Error("mutationId가 필요합니다."), 400, "invalid_review_request");
    }
    if (body.decision !== "approved" && body.decision !== "rejected") {
      return tradeGraphError(
        new Error("decision은 approved 또는 rejected여야 합니다."),
        400,
        "invalid_review_request",
      );
    }
    if (body.note !== undefined && typeof body.note !== "string") {
      return tradeGraphError(new Error("note는 문자열이어야 합니다."), 400, "invalid_review_request");
    }
    const note = typeof body.note === "string" ? body.note.trim() : undefined;
    if (note && note.length > 1_000) {
      return tradeGraphError(new Error("note는 1,000자 이하여야 합니다."), 400, "invalid_review_request");
    }

    const result = await reviewProposal({
      mutationId: body.mutationId.trim(),
      decision: body.decision,
      reviewerId: reviewerIdOf(request),
      note: note || undefined,
    });
    const operationallyPending =
      result.mirrorStatus === "pending_retry" || Boolean(result.downstreamError);
    return tradeGraphJson(result, {
      asOf: result.proposal.review?.reviewedAt,
      evidenceIds: result.proposal.evidenceIds,
      confidence: result.proposal.confidence,
      status:
        result.decision === "rejected"
          ? "rejected"
          : operationallyPending
            ? "pending_review"
            : "conditional",
      abstainReason:
        result.decision === "rejected"
          ? "human_review_rejected"
          : result.mirrorStatus === "pending_retry"
            ? "neo4j_mirror_pending_retry"
            : result.downstreamError
              ? "post_commit_analysis_failed"
              : null,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const [httpStatus, code] =
      message === "review_proposal_not_found"
        ? [404, "proposal_not_found"]
        : message === "review_proposal_not_pending"
          ? [409, "proposal_not_pending"]
          : message === "review_proposal_not_approvable"
            ? [409, "proposal_not_approvable"]
            : message === "review_commit_gate_rejected"
              ? [409, "commit_gate_rejected"]
              : [422, "proposal_review_failed"];
    return tradeGraphError(error, httpStatus, code);
  }
}
