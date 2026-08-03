/**
 * DealTwin 영속화.
 *
 * `deals.twin` (jsonb) 이 단일 사실이다. 모든 파생 계산은 여기서 읽은 twin 의
 * 순수 함수이며, 화면과 챗은 같은 행을 본다.
 *
 * 동시성: 문서 분석과 재계산이 겹칠 수 있다. `updated_at` 비교로 낙관적 잠금을 건다.
 * 잃어버리는 쓰기가 생기면 화면과 DB 가 갈라지고, 그때부터는 무엇이 진짜인지 알 수 없다.
 */
import { asJson, getSql } from "@/lib/db";
import type { DealSummaryRow } from "@/lib/deal/summary";
import type { DealState, DealTwin } from "@/lib/models/deal-twin";

export interface DealRecord {
  dealId: string;
  state: DealState;
  twin: DealTwin;
  createdAt: string;
  /** 표시용 */
  updatedAt: string;
  /** 낙관적 잠금 비교용 — Postgres 가 만든 마이크로초 문자열 그대로 */
  lockToken: string;
}

export class StaleWriteError extends Error {
  constructor(readonly dealId: string) {
    super(`거래 ${dealId} 가 다른 요청에 의해 갱신되었습니다. 다시 읽고 시도하세요.`);
    this.name = "StaleWriteError";
  }
}

function toIso(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value ?? "");
}

/**
 * 낙관적 잠금 토큰.
 *
 * ★ `updated_at` 을 Date 로 받아 toISOString() 하면 안 된다.
 *   Postgres timestamptz 는 마이크로초, JS Date 는 밀리초까지다. 뒤 3자리가 잘리면
 *   `WHERE updated_at = $1` 이 **항상 실패**한다 — 첫 저장부터 StaleWriteError 가 났다.
 *   그래서 비교용 값은 Postgres 가 만든 문자열을 그대로 받아 그대로 돌려준다.
 */
const LOCK_COLUMN = "to_char(updated_at, 'YYYY-MM-DD\"T\"HH24:MI:SS.US OF') AS lock_token";

function toRecord(row: Record<string, unknown>): DealRecord {
  const twin = asJson<DealTwin>(row.twin, null as unknown as DealTwin);
  return {
    dealId: String(row.deal_id),
    state: String(row.state) as DealState,
    twin,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
    lockToken: String(row.lock_token ?? ""),
  };
}

export async function createDeal(twin: DealTwin): Promise<DealRecord> {
  const sql = getSql();
  const rows = await sql`
    INSERT INTO deals (deal_id, company_name, direction, state, twin)
    VALUES (
      ${twin.identity.dealId},
      ${twin.identity.companyName},
      ${twin.identity.direction},
      ${twin.governance.state},
      ${sql.json(twin as never)}
    )
    RETURNING deal_id, state, twin, created_at, updated_at, ${sql.unsafe(LOCK_COLUMN)}
  `;
  return toRecord(rows[0]);
}

export async function getDeal(dealId: string): Promise<DealRecord | null> {
  const rows = await getSql()`
    SELECT deal_id, state, twin, created_at, updated_at, ${getSql().unsafe(LOCK_COLUMN)}
    FROM deals WHERE deal_id = ${dealId}
  `;
  return rows[0] ? toRecord(rows[0]) : null;
}

export interface DealListRow {
  dealId: string;
  companyName: string;
  direction: string;
  state: DealState;
  updatedAt: string;
  country: string;
  amount: number | null;
  currency: string;
  /**
   * 위험 판정이 만들어진 시각. null 이면 **아직 분석하지 않았다**는 뜻이다.
   *
   * 등록만 하고 분석은 AI분석 탭에서 시작하므로, 이 둘은 실제로 다른 상태다.
   * 화면은 이 값으로 "미분석" 배지와 "마지막 분석" 날짜를 가른다.
   */
  analyzedAt: string | null;
  /** 하드블록 건수 — 분석 전에는 항상 0 이다 */
  hardBlockCount: number;
}

export async function listDeals(limit = 50): Promise<DealListRow[]> {
  const rows = await getSql()`
    SELECT deal_id, company_name, direction, state, updated_at,
           twin->'identity'->>'destinationCountry' AS destination,
           twin->'identity'->>'originCountry'      AS origin,
           (twin->'commercial'->'contractAmount'->>'amount')::numeric   AS amount,
            twin->'commercial'->'contractAmount'->>'currency'           AS currency,
            twin->'risk'->>'computedAt'                                 AS analyzed_at,
            COALESCE(jsonb_array_length(twin->'risk'->'hardBlocks'), 0) AS hard_blocks
    FROM deals
    ORDER BY updated_at DESC
    LIMIT ${limit}
  `;
  return rows.map((r) => ({
    dealId: String(r.deal_id),
    companyName: String(r.company_name ?? ""),
    direction: String(r.direction ?? ""),
    state: String(r.state) as DealState,
    updatedAt: toIso(r.updated_at),
    country: String(r.direction === "export" ? r.destination : r.origin),
    // 계약금액이 없으면 null 이다. 0 으로 채우면 "0원짜리 거래"가 화면에 뜬다.
    amount: r.amount === null || r.amount === undefined ? null : Number(r.amount),
    currency: String(r.currency ?? ""),
    // 빈 문자열도 "판정 없음"이다 — 화면에서 날짜 자리에 공백만 남는 걸 막는다
    analyzedAt: r.analyzed_at ? String(r.analyzed_at) : null,
    hardBlockCount: Number(r.hard_blocks ?? 0),
  }));
}

export interface DealTwinRow {
  dealId: string;
  twin: DealTwin;
}

/**
 * 최근 거래의 twin 만 한 번에 읽는다 — 전 거래 일정(/api/timeline) 전용.
 *
 * 이전에는 listDeals(50) 로 목록을 받고 거래마다 getDeal() 을 돌려 51번을 왕복했다.
 * 그 경로는 대시보드 진입과 일정 필터 변경마다 `Cache-Control: no-store` 로 매번
 * 다시 탄다. assembleTimeline() 은 twin 하나만 있으면 되는 순수 함수이므로
 * 왕복할 이유가 없다.
 *
 * getDeal() 과 달리 lock_token 을 뽑지 않는다 — 읽기 전용이고, 이 결과로 저장하는
 * 경로가 생기면 낙관적 잠금 없이 쓰게 되므로 애초에 줄 수 없게 둔다.
 */
export async function listDealTwins(limit = 50): Promise<DealTwinRow[]> {
  const rows = await getSql()`
    SELECT deal_id, twin
      FROM deals
     ORDER BY updated_at DESC
     LIMIT ${limit}
  `;
  return rows.map((r) => ({
    dealId: String(r.deal_id),
    twin: asJson<DealTwin>(r.twin, null as unknown as DealTwin),
  }));
}

/**
 * 대시보드·주의거래 랭킹용 집계 행.
 *
 * 개수는 SQL 에서 센다 — 50건이면 괜찮지만 이 목록은 곧 전체 거래로 자랄 것이고,
 * `twin` 전체를 끌어와 JS 에서 세면 그때 가서 느려진다. jsonb 연산자로 세는 게
 * 지금부터 맞는 방향이다.
 */
export async function listDealSummaryRows(limit = 50): Promise<DealSummaryRow[]> {
  const rows = await getSql()`
    SELECT deal_id, company_name, direction, state, updated_at,
           twin->'commercial'->'contractAmount'->>'currency'          AS currency,
           (twin->'commercial'->'contractAmount'->>'amount')::numeric AS amount,
           CASE WHEN direction = 'export'
                THEN twin->'identity'->>'destinationCountry'
                ELSE twin->'identity'->>'originCountry' END           AS country,
           (twin->'risk'->>'overallScore')::numeric                   AS overall_score,
           COALESCE(jsonb_array_length(twin->'risk'->'hardBlocks'), 0) AS hard_blocks,
           COALESCE(jsonb_array_length(twin->'documents'), 0)          AS documents,
           COALESCE(jsonb_array_length(twin->'discrepancies'), 0)      AS discrepancies,
           (SELECT count(*)
              FROM jsonb_array_elements(COALESCE(twin->'discrepancies', '[]'::jsonb)) d
             WHERE d->>'severity' = 'critical')                        AS criticals
      FROM deals
     ORDER BY updated_at DESC
     LIMIT ${limit}
  `;
  return rows.map((r) => ({
    dealId: String(r.deal_id),
    companyName: String(r.company_name ?? ""),
    direction: String(r.direction ?? ""),
    state: String(r.state),
    updatedAt: toIso(r.updated_at),
    country: String(r.country ?? ""),
    // null 은 "계약금액을 아직 넣지 않았다"이다. overallScore 와 같은 이유로 0 을 쓰지 않는다.
    amount: r.amount === null || r.amount === undefined ? null : Number(r.amount),
    currency: String(r.currency ?? ""),
    // null 은 "아직 위험 판정을 안 했다"이다. Number(null) 은 0 이라 "안전"으로
    // 읽히므로 여기서 null 을 0 으로 바꾸면 안 된다.
    overallScore: r.overall_score === null ? null : Number(r.overall_score),
    hardBlockCount: Number(r.hard_blocks ?? 0),
    documentCount: Number(r.documents ?? 0),
    discrepancyCount: Number(r.discrepancies ?? 0),
    criticalCount: Number(r.criticals ?? 0),
  }));
}

/**
 * twin 저장.
 *
 * @param expectedUpdatedAt 있으면 낙관적 잠금. 그 사이 다른 쓰기가 있었으면 StaleWriteError.
 */
export async function saveDeal(twin: DealTwin, expectedLockToken?: string): Promise<DealRecord> {
  const sql = getSql();
  const next: DealTwin = {
    ...twin,
    governance: { ...twin.governance, updatedAt: new Date().toISOString() },
  };

  const rows = expectedLockToken
    ? await sql`
        UPDATE deals
        SET twin = ${sql.json(next as never)},
            state = ${next.governance.state},
            company_name = ${next.identity.companyName},
            updated_at = now()
        WHERE deal_id = ${next.identity.dealId}
          AND to_char(updated_at, 'YYYY-MM-DD"T"HH24:MI:SS.US OF') = ${expectedLockToken}
        RETURNING deal_id, state, twin, created_at, updated_at, ${sql.unsafe(LOCK_COLUMN)}
      `
    : await sql`
        UPDATE deals
        SET twin = ${sql.json(next as never)},
            state = ${next.governance.state},
            company_name = ${next.identity.companyName},
            updated_at = now()
        WHERE deal_id = ${next.identity.dealId}
        RETURNING deal_id, state, twin, created_at, updated_at, ${sql.unsafe(LOCK_COLUMN)}
      `;

  if (rows.length === 0) {
    if (expectedLockToken) throw new StaleWriteError(next.identity.dealId);
    throw new Error(`거래를 찾을 수 없습니다: ${next.identity.dealId}`);
  }
  return toRecord(rows[0]);
}

export async function setDealState(
  dealId: string,
  state: DealState,
  haltedReason?: string | null,
): Promise<void> {
  await getSql()`
    UPDATE deals
    SET state = ${state},
        twin = jsonb_set(
                 jsonb_set(twin, '{governance,state}', ${JSON.stringify(state)}::jsonb),
                 '{governance,haltedReason}', ${JSON.stringify(haltedReason ?? null)}::jsonb),
        updated_at = now()
    WHERE deal_id = ${dealId}
  `;
}

export async function deleteDeal(dealId: string): Promise<void> {
  await getSql()`DELETE FROM deals WHERE deal_id = ${dealId}`;
}

/**
 * 문서 저장. 원본 PDF 는 저장하지 않는다 — 추출 필드와 좌표만 남는다.
 * 재업로드하면 version 이 올라간다.
 */
export async function saveDocuments(dealId: string, documents: DealTwin["documents"]): Promise<void> {
  const sql = getSql();
  for (const doc of documents) {
    await sql`
      INSERT INTO documents (document_id, deal_id, doc_type, filename, storage_key, page_count, version, fields, uploaded_at)
      VALUES (${doc.documentId}, ${dealId}, ${doc.docType}, ${doc.filename}, ${doc.storageKey ?? null},
              ${doc.pageCount}, ${doc.version}, ${sql.json(doc.fields as never)}, ${doc.uploadedAt})
      ON CONFLICT (document_id) DO UPDATE SET
        doc_type = EXCLUDED.doc_type,
        filename = EXCLUDED.filename,
        -- 원본 보관은 분석보다 늦게 끝난다. 나중에 붙은 키를 재분석이 지우면 안 된다.
        storage_key = COALESCE(EXCLUDED.storage_key, documents.storage_key),
        page_count = EXCLUDED.page_count,
        version = documents.version + 1,
        fields = EXCLUDED.fields,
        uploaded_at = EXCLUDED.uploaded_at
    `;
  }
}

/** 감사 로그. payload 원문이 아니라 해시만 남긴다 (PII 보호). */
export async function recordAudit(
  dealId: string,
  event: { actor: "system" | "user" | "agent"; action: string; node?: string; toolCalls?: string[]; payloadDigest?: string },
): Promise<void> {
  await getSql()`
    INSERT INTO audit_events (deal_id, actor, action, node, tool_calls, payload_digest)
    VALUES (${dealId}, ${event.actor}, ${event.action}, ${event.node ?? null},
            ${event.toolCalls ?? []}, ${event.payloadDigest ?? null})
  `.catch(() => {
    // 감사 기록 실패가 사용자 요청을 깨선 안 된다. 로그만 남긴다.
    console.warn(`[audit] 기록 실패: ${dealId} ${event.action}`);
  });
}
