/**
 * 추천 실행 고정 — 설계 §9.
 *
 * 상품 추천은 에이전트가 원문을 읽고 판정하므로 같은 거래를 다시 계산해도 순위가
 * 달라질 수 있다(비결정적). 재현성을 포기하는 대신, 한 거래(twin 버전)에 대해서는
 * 한 번 계산한 결과를 저장해 두고 다시 열 때 그대로 보여준다 — 시연 안정성이 목적이다.
 *
 * `twinVersion` 은 twin 의 안정적 해시다. 거래 내용이 바뀌면(문서 추가, 위험 재평가 등)
 * 새 버전이 되어 재계산이 자연스럽게 트리거된다.
 */
import { createHash } from "node:crypto";

import { asJson, getSql } from "@/lib/db";
import type { DealTwin } from "@/lib/models/deal-twin";
import type { RecommendationResult } from "./types";

/**
 * 키 순서에 안정적인 JSON 직렬화.
 *
 * `JSON.stringify` 는 객체 키를 삽입 순서대로 직렬화한다. 같은 twin 이라도 어느
 * 코드 경로를 거쳐 만들어졌느냐에 따라 키 순서가 달라질 수 있으므로, 해시 전에
 * 모든 객체 키를 정렬해 순서 차이가 다른 버전으로 오판되지 않게 한다.
 */
function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableStringify(v)).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    const keys = Object.keys(value as Record<string, unknown>).sort();
    const body = keys
      .map((k) => `${JSON.stringify(k)}:${stableStringify((value as Record<string, unknown>)[k])}`)
      .join(",");
    return `{${body}}`;
  }
  return JSON.stringify(value);
}

/**
 * 판정에 영향을 주지 않는 휘발성 필드 — 버전 키에서 뺀다.
 *
 * ⚠️ `governance.updatedAt` 은 **저장할 때마다** 바뀐다(`saveDeal`). 이걸 해시에
 *    넣으면 내용이 하나도 안 바뀌어도 저장만 하면 새 버전이 되어 캐시가 무효화된다.
 *    실측(2026-08-02): 같은 거래에 버전 3개가 쌓였고, 재계산이 미리 저장해 둔
 *    결과가 있는데도 화면이 45초를 다시 썼다.
 *
 * `candidates` 도 뺀다 — 이건 추천의 **결과**다. 결과를 키에 넣으면
 * "저장 → 다음 재계산에서 다른 결과 → 또 새 키"로 영원히 수렴하지 않는다.
 */
const VOLATILE_PATHS: readonly (readonly string[])[] = [
  ["governance", "updatedAt"],
  ["candidates"],
];

function withoutVolatile(twin: DealTwin): unknown {
  const clone = JSON.parse(JSON.stringify(twin)) as Record<string, unknown>;

  for (const path of VOLATILE_PATHS) {
    let node: Record<string, unknown> | undefined = clone;

    for (const key of path.slice(0, -1)) {
      const next: unknown = node?.[key];
      node =
        next !== null && typeof next === "object"
          ? (next as Record<string, unknown>)
          : undefined;
      if (!node) break;
    }

    if (node) delete node[path[path.length - 1]];
  }

  return clone;
}

/**
 * twin 의 안정적 해시. 거래 **내용**이 바뀌면(문서·위험·조건 등) 새 키가 된다.
 *
 * 저장 시각과 이전 판정 결과는 제외한다 — 그것들이 들어가면 키가 저장할 때마다
 * 달라져 고정 저장이 무의미해진다.
 */
export function twinVersion(twin: DealTwin): string {
  const hash = createHash("sha256");
  hash.update(stableStringify(withoutVolatile(twin)));
  return hash.digest("hex");
}

/**
 * 카탈로그 버전 — products 테이블의 최신 갱신 시각.
 *
 * 상품 카탈로그가 갱신되면(신규 상품 적재 등) 저장된 추천이 낡은 카탈로그
 * 기준일 수 있다는 것을 감사에 남기기 위해서만 쓴다 — 자동 재계산 트리거는
 * 아니다(재계산은 명시적 `?recompute=1` 만 허용).
 */
export async function catalogVersion(): Promise<string> {
  const sql = getSql();
  const rows = await sql<{ max_updated_at: string | null }[]>`
    SELECT max(updated_at)::text AS max_updated_at FROM products`;
  return rows[0]?.max_updated_at ?? "empty";
}

export interface SaveRunMeta {
  modelVersion?: string | null;
  catalogVersion?: string | null;
}

/** 저장된 추천 실행을 읽는다. 없으면 null. */
export async function loadRun(
  dealId: string,
  version: string,
): Promise<RecommendationResult | null> {
  const sql = getSql();
  const rows = await sql<{ payload: unknown }[]>`
    SELECT payload FROM recommendation_runs
    WHERE deal_id = ${dealId} AND twin_version = ${version}
    LIMIT 1`;
  if (rows.length === 0) return null;
  return asJson<RecommendationResult>(rows[0].payload, null as unknown as RecommendationResult);
}

/**
 * 추천 실행을 저장한다. 같은 (dealId, twinVersion) 이면 덮어쓴다 —
 * `?recompute=1` 로 명시적으로 다시 계산한 결과가 이전 결과를 대체하는 경로다.
 */
export async function saveRun(
  dealId: string,
  version: string,
  result: RecommendationResult,
  meta: SaveRunMeta = {},
): Promise<void> {
  const sql = getSql();
  await sql`
    INSERT INTO recommendation_runs (deal_id, twin_version, model_version, catalog_version, payload)
    VALUES (
      ${dealId}, ${version}, ${meta.modelVersion ?? null}, ${meta.catalogVersion ?? null},
      ${sql.json(result as never)}
    )
    ON CONFLICT (deal_id, twin_version)
    DO UPDATE SET
      computed_at = now(),
      model_version = EXCLUDED.model_version,
      catalog_version = EXCLUDED.catalog_version,
      payload = EXCLUDED.payload`;
}
