import type {
  AgentRun,
  DomainEvent,
  EventAnalysis,
  ProposedGraphMutation,
} from "@/lib/tradegraph/types";

import { tradeGraphConfig } from "@/lib/tradegraph/config";
import { tradeGraphEventBus } from "@/lib/tradegraph/event-bus";
import { mirrorValidatedMutation } from "@/lib/tradegraph/neo4j";
import {
  commitProposal,
  decideProposalReview,
  getDomainEvent,
  getPendingMirrorProposal,
  getRunByMutationId,
  listPendingProposals,
  recordProposalReviewCommitResult,
  recordMirrorResult,
  updateRunsAfterProposalReview,
} from "@/lib/tradegraph/repository";
import {
  analyzeCommittedEventForPersistedDeals,
  type DealRefreshSummary,
} from "@/lib/tradegraph/service";

export interface ProposalReviewResult {
  proposal: ProposedGraphMutation;
  decision: "approved" | "rejected";
  committed: boolean;
  eventId: string | null;
  mirrorStatus: "disabled" | "mirrored" | "pending_retry" | "not_applicable";
  mirrorError: string | null;
  updatedRunIds: string[];
  analysis: EventAnalysis | null;
  dealRefresh: DealRefreshSummary | null;
  downstreamError: string | null;
}

export { listPendingProposals };

/**
 * 사람의 결정은 approvalStatus만 바꾼다. 승인 후에도 기존 commitProposal이
 * validation/evidence/idempotency를 전부 다시 확인하며, 거절 경로에서는 commit과
 * mirror/분석을 절대로 호출하지 않는다.
 */
export async function reviewProposal(input: {
  mutationId: string;
  decision: "approved" | "rejected";
  reviewerId: string;
  note?: string;
}): Promise<ProposalReviewResult> {
  let proposal = await decideProposalReview(input);

  if (input.decision === "rejected") {
    const updatedRunIds = await updateRunsAfterProposalReview({
      proposal,
      committed: false,
      eventId: null,
      mirrorStatus: "not_applicable",
    });
    tradeGraphEventBus.publish("knowledge_update_reviewed", {
      mutationId: proposal.mutationId,
      decision: "rejected",
      status: "rejected",
      evidenceIds: proposal.evidenceIds,
      confidence: proposal.confidence,
      runIds: updatedRunIds,
    });
    return {
      proposal,
      decision: "rejected",
      committed: false,
      eventId: null,
      mirrorStatus: "not_applicable",
      mirrorError: null,
      updatedRunIds,
      analysis: null,
      dealRefresh: null,
      downstreamError: null,
    };
  }

  // 승인 상태 자체는 commit 권한이 아니다. 저장된 동일 객체를 기존 gate에 넣는다.
  let committed = false;
  try {
    committed = await commitProposal(proposal);
  } catch (error) {
    await recordProposalReviewCommitResult({
      mutationId: proposal.mutationId,
      committed: false,
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
  if (!committed) {
    await recordProposalReviewCommitResult({
      mutationId: proposal.mutationId,
      committed: false,
      error: "existing commit gate rejected the reviewed proposal",
    });
    throw new Error("review_commit_gate_rejected");
  }
  proposal = await recordProposalReviewCommitResult({
    mutationId: proposal.mutationId,
    committed: true,
  });
  const proposedEvent = proposal.payload.event as DomainEvent | undefined;
  const eventId = proposedEvent?.eventId;
  if (!eventId) throw new Error("review_committed_event_missing");
  const event = await getDomainEvent(eventId);
  if (!event) throw new Error("review_committed_event_missing");

  let mirrorStatus: ProposalReviewResult["mirrorStatus"] = tradeGraphConfig.neo4j.uri
    ? "pending_retry"
    : "disabled";
  let mirrorError: string | null = null;
  const pendingMirror = await getPendingMirrorProposal(proposal.idempotencyKey);
  if (pendingMirror) {
    try {
      await mirrorValidatedMutation(pendingMirror);
      await recordMirrorResult(proposal.idempotencyKey, { mirrored: true });
      mirrorStatus = "mirrored";
    } catch (error) {
      mirrorError = error instanceof Error ? error.message : String(error);
      await recordMirrorResult(proposal.idempotencyKey, {
        mirrored: false,
        error: mirrorError,
      });
    }
  }

  tradeGraphEventBus.publish("knowledge_update_reviewed", {
    mutationId: proposal.mutationId,
    decision: "approved",
    status: "confirmed",
    eventId,
    evidenceIds: proposal.evidenceIds,
    confidence: proposal.confidence,
  });
  tradeGraphEventBus.publish("knowledge_update_committed", {
    eventId,
    mutationIds: [proposal.mutationId],
    evidenceIds: proposal.evidenceIds,
    confidence: proposal.confidence,
    approval: "human_review",
  });

  let analysis: EventAnalysis | null = null;
  let dealRefresh: DealRefreshSummary | null = null;
  let downstreamError: string | null = null;
  try {
    // 사람 검토까지 올라온 proposal 이야말로 harness(단계·SHACL 동치 검증·누수 검사)가
    // 가장 필요한 건이다 — 애초에 riskLevel critical 이거나 confidence 가 낮아서
    // 자동커밋 대신 여기로 온 것이다. DealReassessment 는 append-only 라 여기서
    // run 을 안 넘기면 그 기록은 영영 복구할 수 없다(buildReassessment 참조).
    //
    // run 은 commitProposal 이 이미 끝난 뒤, proposal 이 approved 로 확정된 시점의
    // 값을 써야 harness.approvalStatus 가 실제 커밋 상태를 반영한다. 다만 run 객체
    // 자체에 그 최신 proposal 을 동기화하는 쓰기(run.proposals 갱신 + persistRun)는
    // 아래 updateRunsAfterProposalReview 가 downstreamError 까지 담아 한 번에 한다 —
    // 그 결과를 기다리지 않고 지금 여기서 먼저 갱신해버리면 두 번 쓰거나, 아직
    // persist 되지 않은 run 을 메모리에서 앞서 mutate 해 인덱스와 DB 가 갈라진다.
    // 그래서 run 은 읽기만 하고, harness 조립에 넘길 사본에만 approved 상태의
    // proposal 을 얹는다.
    const run = await getRunByMutationId(proposal.mutationId);
    const runForHarness: AgentRun | null = run
      ? {
          ...run,
          proposals: run.proposals.map((item) =>
            item.mutationId === proposal.mutationId ? proposal : item,
          ),
        }
      : null;
    const refreshed = await analyzeCommittedEventForPersistedDeals(eventId, runForHarness);
    analysis = refreshed.analysis;
    dealRefresh = refreshed.dealRefresh;
  } catch (error) {
    // Graph commit은 완료됐으므로 숨기거나 되돌리지 않고 감사 상태에 남긴다.
    downstreamError = error instanceof Error ? error.message : String(error);
  }

  const updatedRunIds = await updateRunsAfterProposalReview({
    proposal,
    committed: true,
    eventId,
    mirrorStatus,
    downstreamError,
  });
  return {
    proposal,
    decision: "approved",
    committed: true,
    eventId,
    mirrorStatus,
    mirrorError,
    updatedRunIds,
    analysis,
    dealRefresh,
    downstreamError,
  };
}
