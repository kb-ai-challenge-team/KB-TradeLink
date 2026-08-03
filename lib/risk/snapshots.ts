/**
 * 위험 스냅샷 — 변화를 말하려면 이전 값이 남아 있어야 한다.
 *
 * recomputeDeal 은 twin.risk 를 매번 덮어쓴다. 그래서 "전일 대비 위험 변화"
 * (요약본 10장 Risk Radar 확장 요구)를 계산할 방법이 없었다.
 * 재계산마다 여기에 append 하고, 화면은 직전 스냅샷과 비교한다.
 *
 * 0 으로 채우지 않는다. 보류 축은 score 가 null 로 남고, null 과 비교하면
 * delta 도 null 이다 — "위험 없음"과 "판단 근거 없음"이 같아 보이면 안 된다.
 */
import { getSql } from "@/lib/db";
import { dbConfigured } from "@/lib/env";
import type { RiskProfile } from "@/lib/models/deal-twin";

export interface RiskDelta {
  /** 직전 스냅샷 시각. 없으면 비교 불가 */
  previousAt: string | null;
  overall: number | null;
  byAxis: Record<string, number | null>;
}

type AxisRow = Record<string, { score: number | null; abstained: boolean }>;

function axesOf(risk: RiskProfile): AxisRow {
  const out: AxisRow = {};
  for (const axis of risk.axes) {
    out[axis.axis] = { score: axis.score, abstained: axis.abstained };
  }
  return out;
}

export async function saveRiskSnapshot(
  dealId: string,
  risk: RiskProfile,
  trigger: string,
): Promise<void> {
  if (!dbConfigured()) return;
  const sql = getSql();
  await sql`
    INSERT INTO deal_risk_snapshots (deal_id, overall_score, overall_level, axes, trigger)
    VALUES (${dealId}, ${risk.overallScore}, ${risk.overallLevel},
            ${sql.json(axesOf(risk) as never)}, ${trigger})`;
}

/**
 * 현재 위험과 **직전** 스냅샷의 차이.
 *
 * 방금 저장한 스냅샷과 비교하면 항상 0 이 나오므로 offset 1 을 쓴다.
 * 스냅샷이 하나뿐이면(최초 계산) previousAt 이 null 이고 화면은 배지를 감춘다.
 */
export async function riskDelta(
  dealId: string,
  current: RiskProfile,
): Promise<RiskDelta> {
  const empty: RiskDelta = { previousAt: null, overall: null, byAxis: {} };
  if (!dbConfigured()) return empty;

  const rows = await getSql()<
    { computed_at: string; overall_score: number | null; axes: AxisRow }[]
  >`
    SELECT computed_at, overall_score, axes
    FROM deal_risk_snapshots
    WHERE deal_id = ${dealId}
    ORDER BY computed_at DESC
    LIMIT 1 OFFSET 1`;
  const previous = rows[0];
  if (!previous) return empty;

  const byAxis: Record<string, number | null> = {};
  for (const axis of current.axes) {
    const before = previous.axes?.[axis.axis];
    // 어느 한쪽이라도 보류였으면 변화를 만들지 않는다. 보류→판정을 "위험 급증"으로
    // 표시하면 데이터가 생긴 것을 위험이 커진 것으로 오독하게 된다.
    byAxis[axis.axis] =
      axis.score !== null && before?.score !== null && before?.score !== undefined
        ? Number((axis.score - before.score).toFixed(1))
        : null;
  }

  return {
    previousAt: previous.computed_at,
    overall:
      current.overallScore !== null && previous.overall_score !== null
        ? Number((current.overallScore - previous.overall_score).toFixed(1))
        : null,
    byAxis,
  };
}

export interface RiskSnapshotPoint {
  computedAt: string;
  overallScore: number | null;
  trigger: string;
}

/** 스냅샷 한 장 전체. 축별 점수까지 들어 있다 — 그래야 "그때 진단"을 다시 그린다. */
export interface RiskSnapshotDetail extends RiskSnapshotPoint {
  overallLevel: string;
  axes: Record<string, { score: number | null; abstained: boolean }>;
}

/**
 * 주어진 시각 **직전**의 스냅샷.
 *
 * "재평가되기 전 진단"을 화면에 되살리기 위한 것이다. 재평가는 규칙 점수를
 * 다시 계산하며 twin.risk 를 덮어쓰므로, 그 전 상태는 여기 말고는 남지 않는다.
 *
 * 경계는 `<` 다. 재평가가 남긴 스냅샷의 computed_at 은 triggeredAt 과 같거나
 * 그보다 뒤이므로, `<=` 로 잡으면 재평가 **후** 상태를 재평가 전이라고 보여주게 된다.
 *
 * DB 가 없으면 null 이 아니라 예외다 — "보관된 것이 없다"와 "물어볼 곳이 없다"는
 * 다른 말이고, 화면은 그 둘을 다르게 말해야 한다.
 */
export async function snapshotBefore(
  dealId: string,
  before: string,
): Promise<RiskSnapshotDetail | null> {
  if (!dbConfigured()) throw new Error("데이터베이스가 연결되지 않아 과거 진단을 보관하지 않습니다.");

  const rows = await getSql()<
    {
      computed_at: string;
      overall_score: number | null;
      overall_level: string | null;
      axes: AxisRow | null;
      trigger: string | null;
    }[]
  >`
    SELECT computed_at, overall_score, overall_level, axes, trigger
    FROM deal_risk_snapshots
    WHERE deal_id = ${dealId} AND computed_at < ${before}
    ORDER BY computed_at DESC
    LIMIT 1`;

  const row = rows[0];
  if (!row) return null;

  return {
    computedAt: row.computed_at,
    overallScore: row.overall_score,
    overallLevel: row.overall_level ?? "unknown",
    axes: row.axes ?? {},
    trigger: row.trigger ?? "input",
  };
}

/**
 * 규칙 7축 점수의 궤적. 오래된 → 최신 순으로 돌려준다 (차트가 그 순서로 그린다).
 *
 * riskDelta 는 직전 1건만 본다. 타임라인을 그리려면 구간이 필요하다.
 * overallScore 가 null 인 스냅샷도 그대로 남긴다 — 화면이 그 지점에서 선을
 * 끊어야 하기 때문이다. 걸러내면 보류 구간이 보간된 직선으로 이어진다.
 */
export async function listRiskSnapshots(
  dealId: string,
  limit = 30,
): Promise<RiskSnapshotPoint[]> {
  if (!dbConfigured()) return [];
  const rows = await getSql()<
    { computed_at: string; overall_score: number | null; trigger: string | null }[]
  >`
    SELECT computed_at, overall_score, trigger
    FROM deal_risk_snapshots
    WHERE deal_id = ${dealId}
    ORDER BY computed_at DESC
    LIMIT ${limit}`;
  return rows
    .map((row) => ({
      computedAt: row.computed_at,
      overallScore: row.overall_score,
      trigger: row.trigger ?? "input",
    }))
    .reverse();
}
