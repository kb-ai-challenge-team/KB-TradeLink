/**
 * 관련 시계열(UST2Y·VIX) 조회 — Chronos-2 공변량의 프로덕션 입력.
 *
 * 이 열들을 공변량으로 쓰려면 KG2TS 프레임에 같은 열이 들어가야 한다.
 * 주입 여부는 `TRADEGRAPH_MARKET_COVARIATES` 가 정하고 기본값은 꺼짐이다.
 *
 * 적재는 `pnpm run market:backfill` 이 한다. 여기서는 읽기만 한다 —
 * 요청 경로에서 외부 API 를 부르지 않는다는 이 저장소의 원칙 그대로다.
 */
import { cached } from "@/lib/cache";
import { getSql } from "@/lib/db";
import { dbConfigured } from "@/lib/env";

export interface MarketSeriesPoint {
  date: string;
  value: number;
}

/** seriesId → 관측일 오름차순 포인트. 없으면 빈 Map (0 으로 채우지 않는다). */
export async function loadMarketSeries(): Promise<Map<string, MarketSeriesPoint[]>> {
  if (!dbConfigured()) return new Map();
  return cached("market-series:all", 300_000, async () => {
    const rows = await getSql()<{ series_id: string; d: string; value: number }[]>`
      SELECT series_id, to_char(observed_on, 'YYYY-MM-DD') AS d, value
      FROM market_series ORDER BY series_id, observed_on`;
    const bySeries = new Map<string, MarketSeriesPoint[]>();
    for (const row of rows) {
      const list = bySeries.get(row.series_id) ?? [];
      list.push({ date: row.d, value: Number(row.value) });
      bySeries.set(row.series_id, list);
    }
    return bySeries;
  });
}

/**
 * 영업일 grid 에 맞춰 정렬한다.
 *
 * 결측일은 **직전 관측 유지**(hold_last). 금리·변동성지수는 수준변수라
 * 휴장일에 0 으로 떨어지지 않는다 — 0 으로 채우면 모델이 그 급락을 신호로 읽는다.
 *
 * `asOf` 이후 관측은 **버린다**. 미래 값이 과거 구간에 섞이면 누수다.
 * 채울 직전값이 아예 없으면 null 을 돌려 그 열을 통째로 뺀다.
 */
export function alignToDates(
  points: MarketSeriesPoint[],
  dates: string[],
  asOf: string,
): number[] | null {
  const cutoff = asOf.slice(0, 10);
  const byDate = new Map(
    points.filter((point) => point.date <= cutoff).map((point) => [point.date, point.value]),
  );
  const out: number[] = [];
  let last: number | null = null;
  for (const date of dates) {
    if (date > cutoff) {
      // 기준시점 이후 날짜는 과거 공변량이 될 수 없다.
      if (last === null) return null;
      out.push(last);
      continue;
    }
    const value = byDate.get(date);
    if (value !== undefined) last = value;
    if (last === null) return null;
    out.push(last);
  }
  return out;
}
