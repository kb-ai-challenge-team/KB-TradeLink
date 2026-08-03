import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

process.env.TRADEGRAPH_MODE = "test";
process.env.CHRONOS_PROVIDER = "mock";
process.env.TRADEGRAPH_REVIEW_TOKEN = "test-review-token-32-bytes-long";

const { runAgentHarness } = await import("../lib/tradegraph/agent-harness.ts");
const { createDemoArtifact } = await import("../lib/tradegraph/demo-fixtures.ts");
const {
  getDealReassessment,
  getDomainEvent,
  getRun,
  getRunByMutationId,
  listPendingProposals,
  resetGraphStateForTests,
  saveDealReassessment,
  saveProposal,
} = await import("../lib/tradegraph/repository.ts");
const { buildReassessment } = await import("../lib/tradegraph/reassessment.ts");
const { isReviewAuthorized } = await import("../lib/tradegraph/review-auth.ts");
const reviewRoute = await import("../app/api/tradegraph/proposals/route.ts");

const token = process.env.TRADEGRAPH_REVIEW_TOKEN;

function externalStructuredArtifact(scenario, suffix) {
  const artifact = createDemoArtifact(scenario);
  artifact.artifactId = `ART-REVIEW-${suffix}`;
  artifact.evidenceId = `EVD-REVIEW-${suffix}`;
  artifact.sourceType = "official";
  artifact.sourceUrl = `https://example.gov/review/${suffix}`;
  artifact.publisher = "Example Official Authority";
  artifact.content = JSON.stringify(artifact.structuredEvent);
  artifact.contentHash = createHash("sha256").update(artifact.content).digest("hex");
  return artifact;
}

function request(method, body, authorization = `Bearer ${token}`) {
  return new Request("http://localhost/api/tradegraph/proposals", {
    method,
    headers: {
      authorization,
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
}

test("검토 게이트는 열려 있지만 인증 여부는 감사 기록에 그대로 남는다", async () => {
  resetGraphStateForTests();

  // 토큰 비교 자체는 그대로 안전해야 한다 — 게이트를 열었다고 비교가 헐거워지면
  // 나중에 SSO 를 붙여 되돌릴 때 그 사실을 아무도 모른다.
  assert.equal(isReviewAuthorized(request("GET", null), token), true);
  assert.equal(isReviewAuthorized(request("GET", null, "Bearer wrong"), token), false);
  assert.equal(isReviewAuthorized(request("GET", null), ""), false);

  // 큐 조회는 토큰 없이도 열린다 (운영 판단 — 공개 IP 에 인증이 전혀 없는 앱이라
  // 이 토큰만 홀로 잠겨 있었고, 그래서 제안이 쌓인 채 파이프라인이 멈췄다).
  const open = await reviewRoute.GET();
  assert.equal(open.status, 200);

  // ★ 게이트를 연 대가로 감사 기록이 거짓말하면 안 된다.
  //   토큰 없이 승인하면 reviewerId 가 인증된 운영자처럼 보이지 않아야 한다.
  const run = await runAgentHarness(externalStructuredArtifact("employment", "OPENGATE"));
  const mutationId = run.proposals[0].mutationId;
  const approved = await reviewRoute.POST(
    request("POST", { mutationId, decision: "approved" }, ""),
  );
  assert.equal(approved.status, 200);
  const body = await approved.json();
  assert.equal(body.data.proposal.review.reviewerId, "operator:unauthenticated");
  assert.doesNotMatch(body.data.proposal.review.reviewerId, /^review-token:/);
});

test("external structured proposal can be listed and approved through the existing commit gate", async () => {
  resetGraphStateForTests();
  const run = await runAgentHarness(externalStructuredArtifact("employment", "APPROVE"));
  assert.equal(run.status, "pending_review");
  assert.equal(run.eventId, null);
  assert.equal(run.proposals[0].approvalStatus, "pending_review");

  const listed = await reviewRoute.GET(request("GET", null));
  assert.equal(listed.status, 200);
  const listBody = await listed.json();
  assert.equal(listBody.data.total, 1);
  assert.equal(listBody.data.items[0].runId, run.runId);

  const mutationId = run.proposals[0].mutationId;
  const approved = await reviewRoute.POST(
    request("POST", { mutationId, decision: "approved", note: "공식 발표 원문 대조 완료" }),
  );
  assert.equal(approved.status, 200);
  const approvedBody = await approved.json();
  assert.equal(approvedBody.data.committed, true);
  assert.ok(approvedBody.data.eventId);
  assert.equal(approvedBody.data.proposal.approvalStatus, "approved");
  assert.equal(approvedBody.data.proposal.review.commitStatus, "committed");
  assert.match(approvedBody.data.proposal.review.reviewerId, /^review-token:[a-f0-9]{12}$/);
  assert.notEqual(approvedBody.data.proposal.review.reviewerId, token);
  assert.ok(await getDomainEvent(approvedBody.data.eventId));

  const auditedRun = await getRun(run.runId);
  assert.ok(auditedRun.committedMutationIds.includes(mutationId));
  assert.equal(auditedRun.eventId, approvedBody.data.eventId);
  assert.ok(
    auditedRun.stages.some(
      (stage) =>
        stage.agent === "graph_commit_gate" &&
        stage.note.includes("사람 승인 후"),
    ),
  );

  const empty = await reviewRoute.GET(request("GET", null));
  assert.equal((await empty.json()).data.total, 0);
});

test("사람 검토로 승인된 proposal 은 harness 를 채울 수 있는 run 에 연결되고, 그 run 으로 만든 재평가는 harness 를 남긴다", async () => {
  // Finding: review.ts 가 analyzeCommittedEventForPersistedDeals 를 run 없이 불러
  // 승인 큐를 거친 재평가는 harness 가 통째로 null 이었다. 이 테스트는 그 연결
  // 지점(mutationId → run 조회, 그리고 그 run 으로 조립한 harness)을 직접 확인한다.
  resetGraphStateForTests();
  const run = await runAgentHarness(externalStructuredArtifact("employment", "HARNESS"));
  const mutationId = run.proposals[0].mutationId;

  const approved = await reviewRoute.POST(
    request("POST", { mutationId, decision: "approved", note: "하네스 연결 확인" }),
  );
  assert.equal(approved.status, 200);
  const approvedBody = await approved.json();
  assert.equal(approvedBody.data.committed, true);
  const event = await getDomainEvent(approvedBody.data.eventId);
  assert.ok(event);

  // review.ts 가 승인된 proposal 의 run 을 실제로 찾을 수 있어야 한다 — 이게 이번에
  // repository.ts 에 새로 뽑아낸 단일 조회 구현(getRunByMutationId)이다.
  const linkedRun = await getRunByMutationId(mutationId);
  assert.ok(linkedRun, "승인된 proposal 에 연결된 run 을 찾아야 harness 를 채울 수 있다");
  // updateRunsAfterProposalReview 가 commit 이후 run.proposals 를 approved 로
  // 동기화해뒀는지도 함께 확인한다. review.ts 가 이 순서를 잘못 타면(즉 갱신 전
  // proposal 상태를 넘기면) harness.approvalStatus 가 pending_review 로 굳는다.
  const syncedProposal = linkedRun.proposals.find((item) => item.mutationId === mutationId);
  assert.equal(syncedProposal?.approvalStatus, "approved");

  // 이 테스트 환경엔 영속 DealTwin 이 없다(DATABASE_URL 미설정 — DATA_MODE=fixture 가
  // 정상 경로, lib/env.ts 참조). 그래서 analyzeCommittedEventForPersistedDeals 의
  // dealRefresh.eligibleDeals 는 항상 0이고 거래별 레코드가 실제로 저장되지는 않는다.
  // review.ts 가 실제로 찾아 넘기는 것과 같은 원천(linkedRun)으로 buildReassessment 를
  // 직접 호출해, 그 결과 레코드의 harness 가 null 이 아님을 확인한다 — run 을 안
  // 넘기면(수정 전 review.ts) 이 값은 영영 null 로 굳는다(append-only 라 나중에
  // 채울 수도 없다).
  const record = buildReassessment({
    event,
    analogs: [],
    novelty: {
      nearestSimilarity: 0,
      analogCoverage: 0,
      ontologyCoverage: 1,
      unseenEntities: [],
      unseenRelations: [],
      status: "partially_covered",
    },
    forecast: {
      distributionId: "FCD-HARNESS-TEST",
      asOf: event.releasedAt,
      status: "calibrated",
      confidence: 0.6,
      disagreementScore: 0.1,
      intervalExpansionFactor: 1.1,
      evidenceIds: event.evidenceIds,
    },
    provider: "mock-random-walk",
    isMock: true,
    leakageCheck: { passed: true, violations: [] },
    assessment: {
      dealId: "TEST-DEAL-HARNESS",
      asOf: event.releasedAt,
      exposure: { currency: "USD", netAmount: 1, direction: "receivable", dueDate: "2026-10-28" },
      forecast: { p10: 1, p50: 2, p90: 3 },
      risk: { previousScore: null, currentScore: 55, severity: "watch", tail: "lower_receipt" },
      analogs: [],
      drivers: [],
      evidenceIds: event.evidenceIds,
      status: "conditional",
    },
    contextRunId: "CTX-RUN-HARNESS-TEST",
    run: linkedRun,
    ruleScore: { before: null, after: null, recomputed: false, reason: "test" },
    dataMode: "fixture",
    triggeredAt: new Date().toISOString(),
  });

  assert.ok(record.harness, "사람 검토를 거쳐 커밋된 재평가는 harness 를 반드시 가져야 한다");
  assert.equal(record.harness.approvalStatus, "approved");
  // Finding 2: commitProposal 은 auto·approved 인 proposal 만 커밋하므로(repository.ts)
  // 화면에 뜨는 레코드의 approvalStatus 는 pending_review 일 수 없다.
  assert.notEqual(record.harness.approvalStatus, "pending_review");

  await saveDealReassessment(record);
  const saved = await getDealReassessment(record.dealId, record.reassessmentId);
  assert.ok(saved?.harness, "저장된 재평가에도 harness 가 남아 있어야 한다");
});

test("rejection is audited and never commits an event", async () => {
  resetGraphStateForTests();
  const run = await runAgentHarness(externalStructuredArtifact("tariff", "REJECT"));
  const proposal = run.proposals[0];
  const eventId = proposal.payload.event.eventId;

  const rejected = await reviewRoute.POST(
    request("POST", {
      mutationId: proposal.mutationId,
      decision: "rejected",
      note: "원문과 구조화 수치 불일치",
    }),
  );
  assert.equal(rejected.status, 200);
  const body = await rejected.json();
  assert.equal(body.status, "rejected");
  assert.equal(body.data.committed, false);
  assert.equal(body.data.mirrorStatus, "not_applicable");
  assert.equal(await getDomainEvent(eventId), null);

  const auditedRun = await getRun(run.runId);
  assert.equal(auditedRun.status, "rejected");
  assert.equal(auditedRun.abstainReason, "human_review_rejected");
  assert.deepEqual(auditedRun.committedMutationIds, []);
});

test("conflicting or invalid proposals cannot transition to approved", async () => {
  for (const invalidKind of ["conflict", "invalid"]) {
    resetGraphStateForTests();
    const run = await runAgentHarness(
      externalStructuredArtifact("logistics", invalidKind.toUpperCase()),
    );
    const blocked = structuredClone(run.proposals[0]);
    blocked.approvalStatus = "pending_review";
    if (invalidKind === "conflict") {
      blocked.validationChecks.conflictFree = false;
    } else {
      blocked.validationStatus = "invalid";
      blocked.validationErrors = ["synthetic validation failure"];
    }
    await saveProposal(blocked);

    const response = await reviewRoute.POST(
      request("POST", { mutationId: blocked.mutationId, decision: "approved" }),
    );
    assert.equal(response.status, 409);
    const body = await response.json();
    assert.equal(body.data.error.code, "proposal_not_approvable");
    const pending = await listPendingProposals();
    assert.equal(pending[0].proposal.approvalStatus, "pending_review");
    assert.equal(await getDomainEvent(blocked.payload.event.eventId), null);
  }
});

test("a late commit-gate rejection returns the proposal to the review queue", async () => {
  resetGraphStateForTests();
  const run = await runAgentHarness(externalStructuredArtifact("logistics", "LATE-GATE"));
  const blocked = structuredClone(run.proposals[0]);
  blocked.operation = "create_relation";
  blocked.payload = { from: "A", to: "B", relationType: "SAME_AS" };
  await saveProposal(blocked);

  const response = await reviewRoute.POST(
    request("POST", { mutationId: blocked.mutationId, decision: "approved" }),
  );
  assert.equal(response.status, 409);
  assert.equal((await response.json()).data.error.code, "commit_gate_rejected");
  const pending = await listPendingProposals();
  assert.equal(pending.length, 1);
  assert.equal(pending[0].proposal.approvalStatus, "pending_review");
  assert.equal(pending[0].proposal.review.commitStatus, "failed");
});
