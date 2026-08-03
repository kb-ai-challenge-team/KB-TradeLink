/**
 * 참조 데이터 신선도 — 분석을 시작할 때 **실제로 상류에 물어본다.**
 *
 * 여태 위험 7축은 미리 적재된 참조 테이블만 읽었다. 값 자체는 근거가 확실했지만,
 * 그 값이 **지금도 최신인지**는 아무도 묻지 않았다. 실측하면 이렇다:
 *
 *   OFAC 제재명단   적재 2026-07-29 / 19,175건  ←→  배포 2026-07-30 / 19,181건
 *   K-SURE 국가등급 적재 2026-02-06
 *   K-SURE 위험지수 적재 2023-12-31   (2년 7개월 전)
 *
 * 2년 7개월 된 국가위험지수를 아무 말 없이 현재값처럼 쓰는 것이 지금까지의 동작이었다.
 * 이 모듈은 그것을 사실로 만들어 화면까지 올린다.
 *
 * ## 왜 어떤 소스는 라이브가 아닌가
 *
 * 라이브로 확인할 수 있는 것과 없는 것이 갈린다. 없는 쪽은 키가 없어서다 —
 * 코드로 해결되지 않으므로 "확인할 수 없었다"고 정직하게 표시한다:
 *
 *  · OFAC SDN   → 공개 배포본. 키 없이 발행일·건수 확인 가능 (lib/sources/ofac.ts)
 *  · 환율        → 한국은행 ECOS. 키 보유, 이미 라이브
 *  · 국가등급/위험지수/관세율 → 공공데이터포털. DATA_GO_KR_SERVICE_KEY 미설정이고
 *    해당 API 는 계정에서 "활용신청"이 필요하다 (.env.example 참조). 상류에 물어볼
 *    방법 자체가 없으므로, 적재 기준일의 경과일수만 계산해 노출한다.
 */
import { getSql } from "@/lib/db";
// 판정 결과의 형태는 DealTwin 이 정한다 — twin 에 저장되는 값이라 모델이 정본이다
import type { FreshnessEntry, ReferenceFreshness } from "@/lib/models/deal-twin";
import { getEcosLatest } from "@/lib/sources/ecos";
import { getOfacPublication } from "@/lib/sources/ofac";

export type { FreshnessEntry, ReferenceFreshness };

function daysSince(iso: string | null): number | null {
  if (!iso) return null;
  const t = new Date(`${iso.slice(0, 10)}T00:00:00Z`).getTime();
  if (!Number.isFinite(t)) return null;
  return Math.max(0, Math.floor((Date.now() - t) / 86_400_000));
}

/** 적재된 참조 테이블의 기준일·건수 (한 번에 읽는다) */
async function loadedState(): Promise<Record<string, { asOf: string | null; count: number }>> {
  try {
    const sql = getSql();
    const [sanctions, grades, riskIndex] = await Promise.all([
      sql<{ as_of: string | null; n: string }[]>`
        SELECT max(as_of)::text AS as_of, count(*)::text AS n FROM sanctions_entities`,
      sql<{ as_of: string | null; n: string }[]>`
        SELECT max(as_of)::text AS as_of, count(*)::text AS n FROM country_grades`,
      sql<{ as_of: string | null; n: string }[]>`
        SELECT max(as_of)::text AS as_of, count(*)::text AS n FROM country_risk_index`,
    ]);
    const pick = (rows: { as_of: string | null; n: string }[]) => ({
      asOf: rows[0]?.as_of ? String(rows[0].as_of).slice(0, 10) : null,
      count: Number(rows[0]?.n ?? 0),
    });
    return {
      sanctions: pick(sanctions),
      grades: pick(grades),
      riskIndex: pick(riskIndex),
    };
  } catch {
    const empty = { asOf: null, count: 0 };
    return { sanctions: empty, grades: empty, riskIndex: empty };
  }
}

/**
 * 상류에 실제로 물어보고 적재분과 대조한다.
 *
 * 외부 호출이 실패해도 예외를 던지지 않는다 — 분석은 적재분으로 완주해야 하고,
 * 확인하지 못했다는 사실만 `unverified` 로 남는다.
 */
export async function checkReferenceFreshness(): Promise<ReferenceFreshness> {
  const started = Date.now();

  const [loaded, ofac, ecos] = await Promise.all([
    loadedState(),
    getOfacPublication(),
    getEcosLatest(),
  ]);

  const entries: FreshnessEntry[] = [];

  // --- OFAC 제재명단 — 유일하게 상류 판본을 직접 확인할 수 있는 참조 데이터 ---
  {
    const loadedAsOf = loaded.sanctions.asOf;
    const liveAsOf = ofac?.publishDate ?? null;
    const ageDays = daysSince(loadedAsOf);

    let status: FreshnessEntry["status"];
    let detail: string;

    if (!loadedAsOf) {
      status = "missing";
      detail = "제재명단이 적재되지 않았습니다. 준법 축은 판정 보류로 남습니다.";
    } else if (!liveAsOf) {
      status = "unverified";
      detail =
        `적재분 ${loadedAsOf} 기준으로 대조했습니다. ` +
        "OFAC 배포 서버에 확인하지 못해 이것이 최신 판본인지는 알 수 없습니다.";
    } else if (liveAsOf > loadedAsOf) {
      status = "behind";
      detail =
        `적재분은 ${loadedAsOf} (${loaded.sanctions.count.toLocaleString("en-US")}건) 인데 ` +
        `OFAC 은 ${liveAsOf} (${ofac!.recordCount.toLocaleString("en-US")}건) 을 배포 중입니다. ` +
        "이 심사는 한 판본 이전 명단으로 이뤄졌습니다 — pnpm seed:reference 로 갱신하세요.";
    } else {
      status = "live";
      detail =
        `OFAC 배포 판본과 같습니다 (${liveAsOf} · ` +
        `${ofac!.recordCount.toLocaleString("en-US")}건). 방금 배포 서버에서 확인했습니다.`;
    }

    entries.push({
      sourceId: "OFAC_SDN",
      label: "OFAC 제재명단",
      loadedAsOf,
      liveAsOf,
      status,
      ageDays,
      detail,
    });
  }

  // --- 환율 — ECOS 는 키가 있어 매번 최신 고시를 직접 받는다 ---
  {
    const liveAsOf = ecos?.date ?? null;
    entries.push({
      sourceId: "BOK_ECOS",
      label: "원/달러 매매기준율",
      loadedAsOf: liveAsOf,
      liveAsOf,
      status: liveAsOf ? "live" : "unverified",
      ageDays: daysSince(liveAsOf),
      detail: liveAsOf
        ? `한국은행 공식 고시 ${liveAsOf} 을 방금 조회했습니다 (영업일 고시값).`
        : "한국은행 ECOS 조회에 실패해 적재된 시계열로 판정합니다.",
    });
  }

  /*
   * --- 공공데이터포털 계열 — 상류에 물어볼 수단이 없다 ---
   *
   * DATA_GO_KR_SERVICE_KEY 가 비어 있고, K-SURE 국가목록 API 는 계정에서 활용신청까지
   * 필요하다. 키를 넣는다고 코드가 바뀌지 않으므로 여기서는 "확인 불가"로 두되,
   * **몇 년 된 값인지는 반드시 말한다.** 지금까지는 그 말이 없었다.
   */
  for (const spec of [
    {
      key: "grades" as const,
      sourceId: "KSURE_COUNTRY_GRADE_FILE",
      label: "K-SURE 국가신용등급",
      cadence: "연 1회 평가",
    },
    {
      key: "riskIndex" as const,
      sourceId: "KSURE_RISK_INDEX_FILE",
      label: "K-SURE 국가위험지수",
      cadence: "연 1회 공표",
    },
  ]) {
    const loadedAsOf = loaded[spec.key].asOf;
    const ageDays = daysSince(loadedAsOf);
    entries.push({
      sourceId: spec.sourceId,
      label: spec.label,
      loadedAsOf,
      liveAsOf: null,
      status: loadedAsOf ? "unverified" : "missing",
      ageDays,
      detail: loadedAsOf
        ? `적재분 ${loadedAsOf} 기준 (${ageDays}일 경과 · ${spec.cadence}). ` +
          "공공데이터포털 API 키가 없어 최신 여부를 확인하지 못했습니다."
        : `${spec.label}이 적재되지 않아 해당 축은 판정 보류로 남습니다.`,
    });
  }

  return {
    entries,
    checkedAt: new Date().toISOString(),
    elapsedMs: Date.now() - started,
  };
}

/** 진행 표시에 쓸 한 줄 요약 */
export function freshnessNote(result: ReferenceFreshness): string {
  const behind = result.entries.filter((e) => e.status === "behind");
  const live = result.entries.filter((e) => e.status === "live");
  const unverified = result.entries.filter((e) => e.status === "unverified");

  const parts = [`상류 확인 ${live.length}건`];
  if (behind.length > 0) parts.push(`갱신 필요 ${behind.length}건`);
  if (unverified.length > 0) parts.push(`확인 불가 ${unverified.length}건`);
  return parts.join(" · ");
}
