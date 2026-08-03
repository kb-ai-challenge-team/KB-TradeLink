/**
 * TradeGraph 런타임 원장의 영속 계층.
 *
 * 원래 repository.ts 는 `globalThis` 의 Map 12개가 전부였다. 프로세스가 재시작하면
 * 승인 대기 큐·커밋 이력·시그널·예측이 전부 사라진다. systemd 가 앱을 재시작하는
 * 순간 감사 기록이 증발한다는 뜻이라, 기획서 13장의 감사 가능성 요구를 만족할 수 없다.
 *
 * 그래서 쓰기는 여기를 거쳐 Postgres 로 나가고, 부팅 때 다시 읽어 들인다.
 *
 * 두 가지를 의도적으로 지킨다.
 *
 *  1. **Base Graph 는 여기 오지 않는다.** v0.2 는 MANIFEST 해시로 바이트 검증되는
 *     불변 아티팩트다. DB 로 복제하면 정본이 둘이 되고 해시 검증이 무의미해진다.
 *     파일이 정본이고, 이 테이블에는 커밋 게이트를 통과한 **런타임 증분**만 남는다.
 *
 *  2. **DATABASE_URL 이 없으면 조용히 메모리로 동작한다.** 테스트와 로컬 데모가
 *     DB 없이 돌아야 하기 때문이다. 대신 무엇으로 돌고 있는지는
 *     `/api/tradegraph/health` 의 backend 필드에 그대로 노출한다 —
 *     "저장되고 있다"고 착각하게 두지 않는다.
 */
import { getSql } from "@/lib/db";
import { dbConfigured } from "@/lib/env";
import type {
  AgentRun,
  DealContextRecord,
  DealReassessment,
  DomainEvent,
  ForecastDistribution,
  GraphEvidence,
  ProposedGraphMutation,
  SourceArtifact,
  TradeGraphSignal,
} from "@/lib/tradegraph/types";

export function storeEnabled(): boolean {
  return dbConfigured();
}

/** 부팅 때 한 번 읽어 들이는 가변 상태 전부. */
export interface PersistedState {
  artifacts: SourceArtifact[];
  evidence: GraphEvidence[];
  events: DomainEvent[];
  proposals: ProposedGraphMutation[];
  committedIdempotencyKeys: string[];
  runs: AgentRun[];
  forecasts: Array<{ eventId: string; forecast: ForecastDistribution }>;
  dealContexts: DealContextRecord[];
  signals: TradeGraphSignal[];
  reassessments: DealReassessment[];
}

const EMPTY: PersistedState = {
  artifacts: [],
  evidence: [],
  events: [],
  proposals: [],
  committedIdempotencyKeys: [],
  runs: [],
  forecasts: [],
  dealContexts: [],
  signals: [],
  reassessments: [],
};

/** ISO 문자열이 아니거나 파싱 불가면 null. 잘못된 값으로 컬럼을 채우지 않는다. */
function ts(value: string | null | undefined): string | null {
  if (!value) return null;
  return Number.isFinite(Date.parse(value)) ? value : null;
}

export async function loadPersistedState(): Promise<PersistedState> {
  if (!storeEnabled()) return EMPTY;
  const sql = getSql();

  const [
    artifacts,
    evidence,
    events,
    proposals,
    commits,
    runs,
    forecasts,
    dealContexts,
    signals,
    reassessments,
  ] = await Promise.all([
    sql<{ payload: SourceArtifact }[]>`SELECT payload FROM kg_artifacts`,
    sql<{ payload: GraphEvidence }[]>`SELECT payload FROM kg_evidence`,
    sql<{ payload: DomainEvent }[]>`SELECT payload FROM kg_events`,
    sql<{ payload: ProposedGraphMutation }[]>`SELECT payload FROM kg_mutations`,
    sql<{ idempotency_key: string }[]>`SELECT idempotency_key FROM kg_commits`,
    sql<{ payload: AgentRun }[]>`SELECT payload FROM kg_runs`,
    sql<{ event_id: string; payload: ForecastDistribution }[]>`
      SELECT event_id, payload FROM tg_forecasts`,
    sql<{ payload: DealContextRecord }[]>`SELECT payload FROM tg_deal_contexts`,
    sql<{ payload: TradeGraphSignal }[]>`SELECT payload FROM tg_signals`,
    sql<{ payload: DealReassessment }[]>`
      SELECT payload FROM tg_deal_reassessments ORDER BY triggered_at ASC`,
  ]);

  return {
    artifacts: artifacts.map((row) => row.payload),
    evidence: evidence.map((row) => row.payload),
    events: events.map((row) => row.payload),
    proposals: proposals.map((row) => row.payload),
    committedIdempotencyKeys: commits.map((row) => row.idempotency_key),
    runs: runs.map((row) => row.payload),
    forecasts: forecasts.map((row) => ({
      eventId: row.event_id,
      forecast: row.payload,
    })),
    dealContexts: dealContexts.map((row) => row.payload),
    signals: signals.map((row) => row.payload),
    reassessments: reassessments.map((row) => row.payload),
  };
}

// ---------- 쓰기 ----------
// 전부 upsert 다. 하네스는 같은 대상을 여러 단계에서 갱신하고,
// 재시도가 정상 경로이므로 두 번 써도 같은 결과여야 한다.

export async function persistArtifact(artifact: SourceArtifact): Promise<void> {
  if (!storeEnabled()) return;
  await getSql()`
    INSERT INTO kg_artifacts (artifact_id, content_hash, evidence_id, payload)
    VALUES (${artifact.artifactId}, ${artifact.contentHash},
            ${artifact.evidenceId ?? null}, ${getSql().json(artifact as never)})
    ON CONFLICT (artifact_id) DO NOTHING`;
}

export async function persistEvidence(evidence: GraphEvidence): Promise<void> {
  if (!storeEnabled()) return;
  await getSql()`
    INSERT INTO kg_evidence (evidence_id, payload)
    VALUES (${evidence.evidenceId}, ${getSql().json(evidence as never)})
    ON CONFLICT (evidence_id) DO UPDATE SET payload = EXCLUDED.payload`;
}

export async function persistEvent(event: DomainEvent): Promise<void> {
  if (!storeEnabled()) return;
  await getSql()`
    INSERT INTO kg_events (event_id, graph_layer, event_time, released_at, payload)
    VALUES (${event.eventId}, ${event.graphLayer ?? "historical_domain"},
            ${ts(event.eventTime)}, ${ts(event.releasedAt)},
            ${getSql().json(event as never)})
    ON CONFLICT (event_id) DO UPDATE
      SET payload = EXCLUDED.payload, graph_layer = EXCLUDED.graph_layer`;
}

export async function persistProposal(proposal: ProposedGraphMutation): Promise<void> {
  if (!storeEnabled()) return;
  await getSql()`
    INSERT INTO kg_mutations (
      mutation_id, idempotency_key, approval_status, validation_status,
      risk_level, queued_at, payload, updated_at)
    VALUES (${proposal.mutationId}, ${proposal.idempotencyKey},
            ${proposal.approvalStatus}, ${proposal.validationStatus},
            ${proposal.riskLevel ?? null}, ${ts(proposal.review?.queuedAt)},
            ${getSql().json(proposal as never)}, now())
    -- 충돌 기준이 mutation_id 가 아니라 idempotency_key 다.
    -- 같은 발표는 tick 을 몇 번 돌든 큐에 한 줄만 남는다 (mutation_id 는 최초 것을 유지).
    ON CONFLICT (idempotency_key) DO UPDATE
      SET approval_status   = EXCLUDED.approval_status,
          validation_status = EXCLUDED.validation_status,
          risk_level        = EXCLUDED.risk_level,
          queued_at         = EXCLUDED.queued_at,
          payload           = EXCLUDED.payload,
          updated_at        = now()`;
}

/**
 * 커밋 확정. **중복 커밋 방지가 여기 있다.**
 *
 * 메모리 구현은 `Set.has()` 로 검사한 뒤 `add()` 하는 check-then-act 였다.
 * PK 충돌로 바꾸면 동시 요청에서도 정확히 한 번만 통과한다.
 *
 * @returns 이번 호출이 실제로 커밋을 확정했으면 true, 이미 커밋돼 있었으면 false
 */
export async function persistCommit(input: {
  idempotencyKey: string;
  mutationId: string;
  eventId: string | null;
}): Promise<boolean> {
  if (!storeEnabled()) return true;
  const rows = await getSql()`
    INSERT INTO kg_commits (idempotency_key, mutation_id, event_id)
    VALUES (${input.idempotencyKey}, ${input.mutationId}, ${input.eventId})
    ON CONFLICT (idempotency_key) DO NOTHING
    RETURNING idempotency_key`;
  return rows.length > 0;
}

export async function persistRun(run: AgentRun): Promise<void> {
  if (!storeEnabled()) return;
  await getSql()`
    INSERT INTO kg_runs (run_id, status, event_id, payload, updated_at)
    VALUES (${run.runId}, ${run.status}, ${run.eventId ?? null},
            ${getSql().json(run as never)}, now())
    ON CONFLICT (run_id) DO UPDATE
      SET status = EXCLUDED.status, event_id = EXCLUDED.event_id,
          payload = EXCLUDED.payload, updated_at = now()`;
}

export async function persistForecast(
  eventId: string,
  forecast: ForecastDistribution,
): Promise<void> {
  if (!storeEnabled()) return;
  await getSql()`
    INSERT INTO tg_forecasts (event_id, distribution_id, status, as_of, payload, updated_at)
    VALUES (${eventId}, ${forecast.distributionId}, ${forecast.status},
            ${ts(forecast.asOf)}, ${getSql().json(forecast as never)}, now())
    ON CONFLICT (event_id) DO UPDATE
      SET distribution_id = EXCLUDED.distribution_id,
          status          = EXCLUDED.status,
          as_of           = EXCLUDED.as_of,
          payload         = EXCLUDED.payload,
          updated_at      = now()`;
}

export async function persistDealContext(context: DealContextRecord): Promise<void> {
  if (!storeEnabled()) return;
  await getSql()`
    INSERT INTO tg_deal_contexts (deal_id, event_id, run_id, payload, updated_at)
    VALUES (${context.assessment.dealId}, ${context.eventId}, ${context.contextRunId},
            ${getSql().json(context as never)}, now())
    ON CONFLICT (deal_id) DO UPDATE
      SET event_id = EXCLUDED.event_id, run_id = EXCLUDED.run_id,
          payload = EXCLUDED.payload, updated_at = now()`;
}

export async function persistSignal(signal: TradeGraphSignal): Promise<void> {
  if (!storeEnabled()) return;
  await getSql()`
    INSERT INTO tg_signals (
      signal_id, deal_id, event_id, severity, status, created_at, payload)
    VALUES (${signal.signalId}, ${signal.dealId ?? null}, ${signal.eventId ?? null},
            ${signal.severity}, ${signal.status},
            ${ts(signal.createdAt) ?? new Date().toISOString()},
            ${getSql().json(signal as never)})
    ON CONFLICT (signal_id) DO UPDATE
      SET severity = EXCLUDED.severity, status = EXCLUDED.status,
          payload = EXCLUDED.payload`;
}

/**
 * DO NOTHING 이다 — DO UPDATE 가 아니다.
 *
 * 이 테이블은 "그때 사용자에게 무엇을 보여줬는가"의 기록이다. 같은 재평가가
 * 다시 들어오면 나중 값으로 덮어쓰는 게 아니라 처음 것을 지켜야 한다.
 */
export async function persistReassessment(record: DealReassessment): Promise<void> {
  if (!storeEnabled()) return;
  await getSql()`
    INSERT INTO tg_deal_reassessments (
      reassessment_id, deal_id, event_id, context_run_id,
      forecast_distribution_id, triggered_at, as_of, status, severity,
      previous_score, current_score, payload)
    VALUES (${record.reassessmentId}, ${record.dealId}, ${record.eventId},
            ${record.contextRunId}, ${record.forecastDistributionId},
            ${ts(record.triggeredAt) ?? new Date().toISOString()},
            ${ts(record.assessment.asOf) ?? new Date().toISOString()},
            ${record.assessment.status}, ${record.assessment.risk.severity},
            ${record.assessment.risk.previousScore},
            ${record.assessment.risk.currentScore},
            ${getSql().json(record as never)})
    ON CONFLICT (reassessment_id) DO NOTHING`;
}
