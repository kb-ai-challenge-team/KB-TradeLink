import type {
  AgentRun,
  BaseGraphSnapshot,
  DealContextRecord,
  DealReassessment,
  DomainEvent,
  ForecastDistribution,
  GraphEvidence,
  ProposedGraphMutation,
  ReassessmentSummary,
  SourceArtifact,
  TradeGraphSignal,
} from "@/lib/tradegraph/types";
import { loadBaseGraph } from "@/lib/tradegraph/base-loader";
import { tradeGraphConfig } from "@/lib/tradegraph/config";
import {
  loadPersistedState,
  persistArtifact,
  persistCommit,
  persistDealContext,
  persistEvidence,
  persistEvent,
  persistForecast,
  persistProposal,
  persistReassessment,
  persistRun,
  persistSignal,
  storeEnabled,
} from "@/lib/tradegraph/store";

export interface RuntimeGraphState {
  initializedAt: string;
  base: BaseGraphSnapshot;
  artifacts: Map<string, SourceArtifact>;
  artifactHashes: Set<string>;
  events: Map<string, DomainEvent>;
  evidence: Map<string, GraphEvidence>;
  proposals: Map<string, ProposedGraphMutation>;
  committedIdempotencyKeys: Set<string>;
  mirrorOutbox: Map<
    string,
    {
      proposal: ProposedGraphMutation;
      status: "pending" | "mirrored";
      attempts: number;
      lastError: string | null;
      updatedAt: string;
    }
  >;
  runs: Map<string, AgentRun>;
  signals: Map<string, TradeGraphSignal>;
  forecasts: Map<string, ForecastDistribution>;
  dealContexts: Map<string, DealContextRecord>;
  /** reassessmentId → 레코드. append-only 라 삭제 경로가 없다. */
  reassessments: Map<string, DealReassessment>;
}

const stateKey = Symbol.for("kb-tradelink.tradegraph.repository-state");
type GlobalWithTradeGraphState = typeof globalThis & {
  [stateKey]?: Promise<RuntimeGraphState>;
};
const globalState = globalThis as GlobalWithTradeGraphState;

export async function graphState(): Promise<RuntimeGraphState> {
  globalState[stateKey] ??= createState();
  return globalState[stateKey];
}

/**
 * 부팅 1회. Base Graph(파일·불변)를 깔고 그 위에 Postgres 의 런타임 증분을 얹는다.
 *
 * 순서에 의미가 있다 — 커밋된 런타임 이벤트가 Base 와 같은 id 를 가지면
 * 나중에 쓴 쪽(런타임)이 이긴다. 반대로 깔면 승인된 정정이 되돌아간다.
 *
 * 이후 읽기는 이 메모리 인덱스에서 한다. 앱은 systemd 단일 인스턴스로 뜨고
 * (환율 API 의 client 당 토큰 1개 제약 때문에 이미 그렇게 고정돼 있다)
 * 모든 쓰기가 write-through 라 인덱스와 DB 가 갈라지지 않는다.
 */
async function createState(): Promise<RuntimeGraphState> {
  const base = await loadBaseGraph();
  const persisted = await loadPersistedState();

  const events = new Map(base.events.map((event) => [event.eventId, event]));
  for (const event of persisted.events) events.set(event.eventId, event);

  const evidence = new Map(base.evidence.map((item) => [item.evidenceId, item]));
  for (const item of persisted.evidence) evidence.set(item.evidenceId, item);

  return {
    initializedAt: new Date().toISOString(),
    base,
    artifacts: new Map(persisted.artifacts.map((item) => [item.artifactId, item])),
    artifactHashes: new Set(persisted.artifacts.map((item) => item.contentHash)),
    events,
    evidence,
    proposals: new Map(persisted.proposals.map((item) => [item.mutationId, item])),
    committedIdempotencyKeys: new Set(persisted.committedIdempotencyKeys),
    mirrorOutbox: new Map(),
    runs: new Map(persisted.runs.map((item) => [item.runId, item])),
    signals: new Map(persisted.signals.map((item) => [item.signalId, item])),
    forecasts: new Map(persisted.forecasts.map((item) => [item.eventId, item.forecast])),
    dealContexts: new Map(
      persisted.dealContexts.map((item) => [item.assessment.dealId, item]),
    ),
    reassessments: new Map(
      persisted.reassessments.map((item) => [item.reassessmentId, item]),
    ),
  };
}

export function resetGraphStateForTests(): void {
  delete globalState[stateKey];
}

export async function listDomainEvents(): Promise<DomainEvent[]> {
  return [...(await graphState()).events.values()];
}

export async function getDomainEvent(eventId: string): Promise<DomainEvent | null> {
  return (await graphState()).events.get(eventId) ?? null;
}

/**
 * 이 본문을 이미 수집했는가. 쓰기 없이 확인만 한다.
 *
 * saveArtifact 도 중복을 걸러내지만 그건 **추출이 끝난 뒤**다. 자유 텍스트 소스는
 * 추출에 LLM 호출이 들어가므로, 이미 본 본문을 매 tick 다시 추출하면 30분마다
 * 같은 비용을 낸다(실제로 OpenAI rate limit 에 걸렸다). 추출 전에 여기서 끊는다.
 */
export async function isKnownArtifactHash(contentHash: string): Promise<boolean> {
  return (await graphState()).artifactHashes.has(contentHash);
}

export async function saveArtifact(artifact: SourceArtifact): Promise<"saved" | "duplicate"> {
  const state = await graphState();
  if (state.artifactHashes.has(artifact.contentHash)) return "duplicate";
  await persistArtifact(artifact);
  state.artifacts.set(artifact.artifactId, artifact);
  state.artifactHashes.add(artifact.contentHash);
  return "saved";
}

export async function saveEvidence(evidence: GraphEvidence): Promise<void> {
  const state = await graphState();
  await persistEvidence(evidence);
  state.evidence.set(evidence.evidenceId, evidence);
}

export async function saveProposal(proposal: ProposedGraphMutation): Promise<void> {
  const state = await graphState();
  // 같은 idempotencyKey 가 이미 큐에 있으면 그 행을 갱신한다. mutationId 는 최초 것을
  // 유지해야 검토자가 보던 항목이 새 id 로 갈아치워지지 않는다.
  const existing = [...state.proposals.values()].find(
    (item) => item.idempotencyKey === proposal.idempotencyKey,
  );
  const merged = existing
    ? { ...proposal, mutationId: existing.mutationId }
    : proposal;
  await persistProposal(merged);
  state.proposals.set(merged.mutationId, structuredClone(merged));
}

export interface PendingReviewItem {
  proposal: ProposedGraphMutation;
  runId: string | null;
  artifactId: string;
  runStatus: AgentRun["status"] | null;
}

export async function listPendingProposals(): Promise<PendingReviewItem[]> {
  const state = await graphState();
  const pending = [...state.proposals.values()].filter(
    (proposal) => proposal.approvalStatus === "pending_review",
  );
  const items = await Promise.all(
    pending.map(async (proposal) => {
      const run = await getRunByMutationId(proposal.mutationId);
      return {
        proposal: structuredClone(proposal),
        runId: run?.runId ?? null,
        artifactId: proposal.sourceArtifactId,
        runStatus: run?.status ?? null,
      };
    }),
  );
  return items.sort((left, right) =>
    (left.proposal.review?.queuedAt ?? "").localeCompare(
      right.proposal.review?.queuedAt ?? "",
    ),
  );
}

/**
 * 검토 상태 전이의 단일 쓰기 경계. 승인 전에 commit gate가 검사하는 모든
 * validation flag를 다시 확인해 conflict/invalid proposal은 상태조차 승인으로
 * 바뀌지 않게 한다.
 */
export async function decideProposalReview(input: {
  mutationId: string;
  decision: "approved" | "rejected";
  reviewerId: string;
  note?: string;
}): Promise<ProposedGraphMutation> {
  const state = await graphState();
  const stored = state.proposals.get(input.mutationId);
  if (!stored) throw new Error("review_proposal_not_found");
  if (stored.approvalStatus !== "pending_review") {
    throw new Error("review_proposal_not_pending");
  }
  if (input.decision === "approved") {
    const checks = stored.validationChecks;
    if (
      stored.validationStatus !== "valid" ||
      !checks ||
      !Object.values(checks).every(Boolean) ||
      (stored.validationErrors?.length ?? 0) > 0
    ) {
      throw new Error("review_proposal_not_approvable");
    }
  }

  const reviewed: ProposedGraphMutation = {
    ...structuredClone(stored),
    approvalStatus: input.decision,
    review: {
      queuedAt: stored.review?.queuedAt ?? new Date().toISOString(),
      reviewedAt: new Date().toISOString(),
      decision: input.decision,
      reviewerId: input.reviewerId,
      note: input.note,
      commitStatus: input.decision === "approved" ? "pending" : "not_applicable",
    },
  };
  await persistProposal(reviewed);
  state.proposals.set(reviewed.mutationId, reviewed);
  return structuredClone(reviewed);
}

export async function recordProposalReviewCommitResult(input: {
  mutationId: string;
  committed: boolean;
  error?: string;
}): Promise<ProposedGraphMutation> {
  const state = await graphState();
  const stored = state.proposals.get(input.mutationId);
  if (!stored || stored.approvalStatus !== "approved" || !stored.review) {
    throw new Error("review_commit_audit_state_invalid");
  }
  const updated: ProposedGraphMutation = {
    ...structuredClone(stored),
    // gate가 실패한 승인 시도는 큐로 되돌려 명목상 approved dead-end를 만들지 않는다.
    approvalStatus: input.committed ? "approved" : "pending_review",
    review: {
      ...stored.review,
      commitStatus: input.committed ? "committed" : "failed",
      commitError: input.committed ? undefined : input.error ?? "commit gate rejected",
    },
  };
  await persistProposal(updated);
  state.proposals.set(updated.mutationId, updated);
  return structuredClone(updated);
}

export async function commitProposal(proposal: ProposedGraphMutation): Promise<boolean> {
  const state = await graphState();
  const stored = state.proposals.get(proposal.mutationId);
  const checks = stored?.validationChecks;
  const artifact = stored
    ? state.artifacts.get(stored.sourceArtifactId)
    : undefined;
  if (
    !stored ||
    JSON.stringify(stored) !== JSON.stringify(proposal) ||
    stored.validationStatus !== "valid" ||
    !checks ||
    !Object.values(checks).every(Boolean) ||
    (stored.validationErrors?.length ?? 0) > 0 ||
    !["auto", "approved"].includes(stored.approvalStatus) ||
    (stored.riskLevel === "critical" && stored.approvalStatus !== "approved") ||
    !artifact ||
    !stored.evidenceIds.includes(artifact.evidenceId) ||
    !stored.evidenceIds.every((evidenceId) => state.evidence.has(evidenceId)) ||
    state.committedIdempotencyKeys.has(stored.idempotencyKey)
  ) {
    return false;
  }

  if (stored.operation === "create_node" && stored.payload.nodeType === "DomainEvent") {
    const event = stored.payload.event as DomainEvent;
    if (!event || event.graphLayer !== "historical_domain") {
      throw new Error("Commit gate는 historical_domain DomainEvent만 이 경로로 저장합니다.");
    }
    if (
      !event.evidenceIds.includes(artifact.evidenceId) ||
      !event.evidenceIds.every((evidenceId) => state.evidence.has(evidenceId))
    ) {
      return false;
    }

    // 중복 커밋 방지의 진짜 자물쇠. 위의 Set 검사는 같은 프로세스 안에서만 유효한
    // check-then-act 라, 동시 요청 두 개가 나란히 통과할 수 있다.
    // kg_commits 의 PK 충돌은 DB 가 판정하므로 정확히 하나만 true 를 받는다.
    const claimed = await persistCommit({
      idempotencyKey: stored.idempotencyKey,
      mutationId: stored.mutationId,
      eventId: event.eventId,
    });
    if (!claimed) {
      // 다른 경로가 이미 커밋했다. 메모리 인덱스만 맞춰두고 중복 반영은 하지 않는다.
      state.committedIdempotencyKeys.add(stored.idempotencyKey);
      return false;
    }

    await persistEvent(event);
    state.events.set(event.eventId, event);
  } else {
    return false;
  }

  state.committedIdempotencyKeys.add(stored.idempotencyKey);
  if (tradeGraphConfig.neo4j.uri) {
    state.mirrorOutbox.set(stored.idempotencyKey, {
      proposal: structuredClone(stored),
      status: "pending",
      attempts: 0,
      lastError: null,
      updatedAt: new Date().toISOString(),
    });
  }
  return true;
}

export async function getPendingMirrorProposal(
  idempotencyKey: string,
): Promise<ProposedGraphMutation | null> {
  const item = (await graphState()).mirrorOutbox.get(idempotencyKey);
  return item?.status === "pending" ? structuredClone(item.proposal) : null;
}

export async function recordMirrorResult(
  idempotencyKey: string,
  result: { mirrored: boolean; error?: string },
): Promise<void> {
  const item = (await graphState()).mirrorOutbox.get(idempotencyKey);
  if (!item) return;
  item.status = result.mirrored ? "mirrored" : "pending";
  item.attempts += 1;
  item.lastError = result.mirrored ? null : result.error ?? "unknown mirror error";
  item.updatedAt = new Date().toISOString();
}

export async function saveRun(run: AgentRun): Promise<void> {
  const state = await graphState();
  await persistRun(run);
  state.runs.set(run.runId, run);
}

export async function getRun(runId: string): Promise<AgentRun | null> {
  return (await graphState()).runs.get(runId) ?? null;
}

/**
 * proposal(mutationId) 을 만든 run 을 찾는 단일 구현.
 *
 * mutationId 는 그 proposal 을 처음 제안한 run 의 `proposals` 배열에만 나타난다
 * (재수집으로 idempotencyKey 가 합쳐져도 최초 mutationId 가 유지된다 — saveProposal
 * 참조). listPendingProposals 와 updateRunsAfterProposalReview 가 각자 이 조회를
 * inline 으로 들고 있었는데, 사람 검토 승인 경로(review.ts)도 같은 조회가 필요해
 * 여기 하나로 합친다 — 두 벌이면 한쪽만 고치고 잊는 사고가 난다.
 *
 * getRun 과 같은 규약으로 원본 참조를 그대로 돌려준다(clone하지 않음) —
 * updateRunsAfterProposalReview 가 이 참조를 직접 mutate 한 뒤 persistRun 으로
 * 반영해야 메모리 인덱스와 DB 가 갈라지지 않는다. review.ts 처럼 읽기만 할 곳은
 * 이 반환값을 그대로 저장소에 흘려보내지 말고 필요한 부분만 복사해서 쓴다.
 */
export async function getRunByMutationId(mutationId: string): Promise<AgentRun | null> {
  const state = await graphState();
  return (
    [...state.runs.values()].find((item) =>
      item.proposals.some((candidate) => candidate.mutationId === mutationId),
    ) ?? null
  );
}

export async function updateRunsAfterProposalReview(input: {
  proposal: ProposedGraphMutation;
  committed: boolean;
  eventId: string | null;
  mirrorStatus: "disabled" | "mirrored" | "pending_retry" | "not_applicable";
  downstreamError?: string | null;
}): Promise<string[]> {
  const reviewedAt = input.proposal.review?.reviewedAt ?? new Date().toISOString();
  const run = await getRunByMutationId(input.proposal.mutationId);
  if (!run) return [];

  run.proposals = run.proposals.map((item) =>
    item.mutationId === input.proposal.mutationId
      ? structuredClone(input.proposal)
      : item,
  );
  if (run.mapping.status === "mapped") {
    run.mapping.mutations = run.mapping.mutations.map((item) =>
      item.mutationId === input.proposal.mutationId
        ? structuredClone(input.proposal)
        : item,
    );
  }

  const rejected = input.proposal.approvalStatus === "rejected";
  if (input.committed) {
    if (!run.committedMutationIds.includes(input.proposal.mutationId)) {
      run.committedMutationIds.push(input.proposal.mutationId);
    }
    run.eventId = input.eventId;
    run.status = input.mirrorStatus === "pending_retry" || input.downstreamError
      ? "pending_review"
      : "conditional";
    run.abstainReason = input.mirrorStatus === "pending_retry"
      ? "neo4j_mirror_pending_retry"
      : input.downstreamError
        ? "post_commit_analysis_failed"
        : null;
    run.stages.push({
      agent: "graph_commit_gate",
      status:
        input.mirrorStatus === "pending_retry" || input.downstreamError
          ? "pending_review"
          : "completed",
      note:
        input.mirrorStatus === "pending_retry"
          ? "사람 승인 후 커밋했으며 Neo4j mirror는 outbox 재시도 대기입니다."
          : input.downstreamError
            ? `사람 승인 후 커밋했으나 후속 분석이 실패했습니다: ${input.downstreamError}`
            : "사람 승인 후 기존 validation/commit gate를 통과해 커밋했습니다.",
      at: reviewedAt,
    });
  } else if (rejected) {
    run.status = "rejected";
    run.abstainReason = "human_review_rejected";
    run.stages.push({
      agent: "graph_commit_gate",
      status: "abstained",
      note: "사람 검토에서 거절되어 graph commit을 실행하지 않았습니다.",
      at: reviewedAt,
    });
  }
  run.completedAt = reviewedAt;
  await persistRun(run);
  return [run.runId];
}

export async function saveForecast(
  eventId: string,
  forecast: ForecastDistribution,
): Promise<void> {
  const state = await graphState();
  await persistForecast(eventId, forecast);
  state.forecasts.set(eventId, forecast);
}

export async function getForecast(eventId: string): Promise<ForecastDistribution | null> {
  return (await graphState()).forecasts.get(eventId) ?? null;
}

export async function saveDealContext(context: DealContextRecord): Promise<void> {
  const state = await graphState();
  await persistDealContext(context);
  state.dealContexts.set(context.assessment.dealId, context);
}

export async function getDealContext(dealId: string): Promise<DealContextRecord | null> {
  return (await graphState()).dealContexts.get(dealId) ?? null;
}

function summarize(record: DealReassessment): ReassessmentSummary {
  return {
    reassessmentId: record.reassessmentId,
    dealId: record.dealId,
    eventId: record.eventId,
    eventTitle: record.event.title,
    triggeredAt: record.triggeredAt,
    status: record.assessment.status,
    severity: record.assessment.risk.severity,
    previousScore: record.assessment.risk.previousScore,
    currentScore: record.assessment.risk.currentScore,
    ruleScoreAfter: record.ruleScore.after,
    ruleScoreRecomputed: record.ruleScore.recomputed,
    isMock: record.forecastSummary.isMock,
    approvalStatus: record.harness?.approvalStatus ?? null,
    abstainReason: record.assessment.abstainReason ?? null,
  };
}

/**
 * 직전 재평가의 맥락 위험 점수. 타임라인의 ◆ 궤적을 잇는 값이다.
 *
 * assessment.risk.previousScore 를 그대로 쓰지 않는 이유: 그 값은
 * dealInputFromTwin 이 **규칙 7축의 fx 축 점수**에서 가져온 것이라
 * 맥락 위험의 직전값이 아니다. 둘을 섞으면 궤적이 어긋난다.
 */
export async function previousContextScore(dealId: string): Promise<number | null> {
  const list = await listDealReassessments(dealId);
  return list[0]?.currentScore ?? null;
}

export async function saveDealReassessment(record: DealReassessment): Promise<void> {
  const state = await graphState();
  if (state.reassessments.has(record.reassessmentId)) return;

  // 직전 레코드의 맥락 위험 점수를 previousScore 에 심는다. 조립 시점에는
  // 다른 재평가가 끼어들 수 있어 저장 직전에 읽는 것이 정확하다.
  const previous = await previousContextScore(record.dealId);
  const stamped: DealReassessment = {
    ...record,
    assessment: {
      ...record.assessment,
      risk: { ...record.assessment.risk, previousScore: previous },
    },
  };

  await persistReassessment(stamped);
  state.reassessments.set(stamped.reassessmentId, stamped);
}

export async function listDealReassessments(
  dealId: string,
  limit = 50,
): Promise<ReassessmentSummary[]> {
  const state = await graphState();
  return [...state.reassessments.values()]
    .filter((record) => record.dealId === dealId)
    .sort((a, b) => Date.parse(b.triggeredAt) - Date.parse(a.triggeredAt))
    .slice(0, limit)
    .map(summarize);
}

export async function getDealReassessment(
  dealId: string,
  reassessmentId: string,
): Promise<DealReassessment | null> {
  const record = (await graphState()).reassessments.get(reassessmentId);
  // dealId 를 대조한다. 다른 거래의 재평가를 id 만으로 읽히게 두지 않는다.
  return record && record.dealId === dealId ? record : null;
}

export async function saveSignal(signal: TradeGraphSignal): Promise<void> {
  const state = await graphState();
  await persistSignal(signal);
  state.signals.set(signal.signalId, signal);
}

export async function listSignals(filters: {
  dealId?: string | null;
  eventId?: string | null;
} = {}): Promise<TradeGraphSignal[]> {
  const signals = [...(await graphState()).signals.values()].filter(
    (signal) =>
      (!filters.dealId || signal.dealId === filters.dealId) &&
      (!filters.eventId || signal.eventId === filters.eventId),
  );
  const rank = { critical: 4, caution: 3, watch: 2, low: 1 };
  return signals.sort(
    (a, b) =>
      rank[b.severity] - rank[a.severity] ||
      Date.parse(b.createdAt) - Date.parse(a.createdAt),
  );
}

export async function getSignal(signalId: string): Promise<TradeGraphSignal | null> {
  return (await graphState()).signals.get(signalId) ?? null;
}

export async function graphRepositoryHealth(): Promise<{
  backend: "postgres" | "memory";
  ready: boolean;
  counts: Record<string, number>;
  note: string;
}> {
  const state = await graphState();
  const persisted = storeEnabled();
  return {
    // 무엇으로 돌고 있는지 숨기지 않는다. memory 면 재시작에 사라진다는 뜻이다.
    backend: persisted ? "postgres" : "memory",
    ready: true,
    counts: {
      entities: state.base.entities.length,
      events: state.events.size,
      observations: state.base.observations.length,
      relations: state.base.relations.length,
      evidence: state.evidence.size,
      systemProvenanceEvents: state.base.systemProvenance.length,
      proposedMutations: state.proposals.size,
      signals: state.signals.size,
      dealContexts: state.dealContexts.size,
      reassessments: state.reassessments.size,
      committedMutations: state.committedIdempotencyKeys.size,
      runs: state.runs.size,
      forecasts: state.forecasts.size,
    },
    note: persisted
      ? "Base Graph v0.2는 파일이 정본(해시 검증)이고, 런타임 증분은 Postgres에 " +
        "영속화됩니다. 재시작해도 승인 큐·커밋 이력·시그널이 유지됩니다."
      : "DATABASE_URL이 없어 메모리로만 동작합니다. 프로세스가 재시작하면 " +
        "런타임 상태가 사라집니다 (테스트·로컬 데모 경로).",
  };
}
