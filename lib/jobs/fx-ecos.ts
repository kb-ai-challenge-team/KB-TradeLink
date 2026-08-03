/**
 * 다통화 환율 백필 — 한국은행 ECOS 731Y001 → fx_rates 테이블.
 *
 * 토스증권 Open API 는 KRW↔USD 만 지원한다. JPY·EUR·CNY·VND 는 토스로 채울 수 없어
 * 공식 고시(매매기준율)를 그대로 적재한다. 앱은 여전히 fx_rates 만 읽는다.
 *
 * ⚠️ **고시 단위를 반드시 정규화한다.** ECOS 는 엔·동·루피아를 100단위로 고시한다
 *    (엔 902.13원/100엔). 고시값 그대로 넣으면 fx_rates.rate 의 의미가 통화마다
 *    달라져서 노출액 환산이 조용히 100배 틀린다. 여기서 원/1통화단위로 나눠 넣는다.
 */
import { getSql } from "@/lib/db";
import { currencySpec, fxPair } from "@/lib/fx/currencies";
import { getEcosRange } from "@/lib/sources/ecos";

/** ECOS 로 적재한 행의 출처. 토스 적재분과 행 단위로 구분된다. */
export const ECOS_SOURCE_ID = "BOK_ECOS";

export interface EcosBackfillSummary {
  currency: string;
  pair: string;
  /** ECOS 가 돌려준 관측치 수 */
  fetched: number;
  inserted: number;
  /** 이미 적재되어 있던 날짜 (토스 USD 행 포함) */
  skipped: number;
  from: string | null;
  to: string | null;
  error?: string;
}

/**
 * 통화 1개의 일별 고시를 적재한다.
 *
 * 이미 있는 날짜는 partial unique index (pair, observed_on) where kind='daily' 로
 * 걸러진다 — `ON CONFLICT DO NOTHING` 이라 기존 토스 USD 782행은 덮이지 않고
 * 빈 날짜만 메워진다. 재실행해도 안전하다.
 */
export async function backfillEcosDaily(
  code: string,
  from: string,
  to: string,
): Promise<EcosBackfillSummary> {
  const spec = currencySpec(code);
  const pair = fxPair(code);
  const empty: EcosBackfillSummary = {
    currency: code.toUpperCase(),
    pair,
    fetched: 0,
    inserted: 0,
    skipped: 0,
    from: null,
    to: null,
  };

  if (!spec) {
    return { ...empty, error: `ECOS 항목코드가 없는 통화입니다 (lib/fx/currencies.ts)` };
  }

  const points = await getEcosRange(spec.ecosItemCode, from, to);
  if (!points || points.length === 0) {
    return { ...empty, error: "ECOS 응답이 비었습니다 (키·구간·항목코드 확인)" };
  }

  const sql = getSql();

  const existing = new Set(
    (
      await sql<{ observed_on: string }[]>`
        SELECT to_char(observed_on, 'YYYY-MM-DD') AS observed_on
        FROM fx_rates WHERE pair = ${pair} AND kind = 'daily'`
    ).map((row) => row.observed_on),
  );

  const fresh = points.filter((p) => !existing.has(p.date));

  // 고시 단위 정규화 — 원/100엔 → 원/엔. 이 나눗셈이 이 잡의 존재 이유다.
  const rows = fresh.map((p) => ({
    pair,
    kind: "daily" as const,
    rate: p.rate / spec.perUnits,
    // ECOS 는 매매기준율만 고시한다 — 적용환율과 같은 값을 넣는다 (스프레드 없음)
    mid_rate: p.rate / spec.perUnits,
    observed_on: p.date,
    source_id: ECOS_SOURCE_ID,
  }));

  // 876행을 한 건씩 넣으면 왕복만 876번이다. 한 문장으로 보낸다.
  const CHUNK = 500;
  let inserted = 0;
  for (let i = 0; i < rows.length; i += CHUNK) {
    const chunk = rows.slice(i, i + CHUNK);
    const result = await sql`
      INSERT INTO fx_rates ${sql(chunk, "pair", "kind", "rate", "mid_rate", "observed_on", "source_id")}
      ON CONFLICT DO NOTHING`;
    inserted += result.count;
  }

  return {
    currency: spec.code,
    pair,
    fetched: points.length,
    inserted,
    skipped: points.length - inserted,
    from: points[0].date,
    to: points[points.length - 1].date,
  };
}
