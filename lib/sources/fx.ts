/**
 * 앱 측 환율 읽기. 요청 경로에서는 반드시 이 모듈만 쓴다 (토스 직접 호출 금지).
 *
 * 모든 값에 Provenance 를 붙여 반환한다 — UI 의 출처/기준시각 배지가 이걸 그대로 쓴다.
 *
 * spot 우선순위: 한국은행 ECOS(공식 고시) -> DB(토스 적재) -> fixture.
 * 공표 기관 기준율이 금융 시연에서 방어 가능하기 때문이다. 토스는 장중 보조로 남는다.
 *
 * 단, `getDailySeries()` 는 계속 DB 만 읽는다 — 적재된 것을 읽는 것과 매 요청마다
 * 외부를 부르는 것은 다르고, 부트스트랩은 전자여야 한다.
 *
 * USD 외 통화(JPY·EUR·CNY·VND)도 같은 경로를 탄다. 토스가 KRW↔USD 전용이라
 * daily 적재만 ECOS 로 하고(`lib/jobs/fx-ecos.ts`), 읽는 쪽은 여기 하나다.
 */
import { cached } from "@/lib/cache";
import { getSql } from "@/lib/db";
import { env } from "@/lib/env";
import { currencySpec } from "@/lib/fx/currencies";
import type { Provenance } from "@/lib/models/deal-twin";
import { getEcosLatest } from "@/lib/sources/ecos";

const PAIR = "USDKRW";

/**
 * 실데이터가 없을 때 쓰는 최후 수단. 화면에 FIXTURE 배지가 뜬다.
 * 원/1통화단위 — fx_rates 저장 단위와 같다 (엔은 원/100엔이 아니다).
 */
const FIXTURE_SPOT: Record<string, number> = {
  USDKRW: 1371.8,
  JPYKRW: 9.0213,
  EURKRW: 1661.16,
  CNYKRW: 213.56,
  VNDKRW: 0.0548,
};

/** pair 앞 3글자가 기준통화다 — 'USDKRW' -> 'USD' */
function baseCurrency(pair: string): string {
  return pair.slice(0, 3).toUpperCase();
}

/** 근거 배지에 붙는 단위. 통화마다 달라야 한다. */
function unitOf(pair: string): string {
  return `KRW/${baseCurrency(pair)}`;
}

export interface SpotRate {
  pair: string;
  rate: number;
  midRate: number | null;
  provenance: Provenance;
}

function fixtureProvenance(pair: string): Provenance {
  const now = new Date().toISOString();
  return {
    sourceId: "FIXTURE",
    asOf: now,
    fetchedAt: now,
    unit: unitOf(pair),
    qualityFlag: "missing",
    license: "public",
  };
}

/** 최신 spot 환율. 없으면 fixture 로 강등하되 절대 예외를 던지지 않는다. */
export async function getSpot(pair = PAIR): Promise<SpotRate> {
  return cached(`fx:spot:${pair}`, 10_000, () => loadSpot(pair));
}

async function loadSpot(pair: string): Promise<SpotRate> {
  // 1순위: 한국은행 공식 고시. 실패하면 조용히 다음 순위로 내려간다.
  // 통화를 가리지 않는다 — ECOS 항목코드가 있는 통화면 USD 와 같은 경로를 탄다.
  const spec = currencySpec(baseCurrency(pair));
  if (spec) {
    const ecos = await getEcosLatest(spec.ecosItemCode);
    if (ecos) {
      const now = new Date().toISOString();
      // 고시 단위 정규화 — 원/100엔 → 원/엔. fx_rates 저장 단위와 맞춘다.
      const rate = ecos.rate / spec.perUnits;
      return {
        pair,
        rate,
        midRate: rate,
        provenance: {
          sourceId: "BOK_ECOS",
          asOf: `${ecos.date}T00:00:00+09:00`,
          fetchedAt: now,
          unit: unitOf(pair),
          // 영업일 고시라 '오래됨'이 정상이다 — 시각이 아니라 공표 주기로 판단한다
          qualityFlag: "ok",
          license: "public",
        },
      };
    }
  }

  try {
    const sql = getSql();
    const rows = await sql<
      {
        rate: number;
        mid_rate: number | null;
        valid_from: Date | null;
        fetched_at: Date;
        source_id: string;
      }[]
    >`
      SELECT rate, mid_rate, valid_from, fetched_at, source_id
      FROM fx_rates
      WHERE pair = ${pair} AND kind = 'spot'
      ORDER BY fetched_at DESC
      LIMIT 1`;

    const row = rows[0];
    if (!row) {
      return {
        pair,
        rate: FIXTURE_SPOT[pair] ?? 0,
        midRate: null,
        provenance: fixtureProvenance(pair),
      };
    }

    const ageMinutes = (Date.now() - row.fetched_at.getTime()) / 60_000;

    return {
      pair,
      rate: Number(row.rate),
      midRate: row.mid_rate === null ? null : Number(row.mid_rate),
      provenance: {
        sourceId: row.source_id,
        asOf: (row.valid_from ?? row.fetched_at).toISOString(),
        fetchedAt: row.fetched_at.toISOString(),
        unit: unitOf(pair),
        // 이 플래그가 곧 UI 배지다 (09 §3.4)
        qualityFlag: ageMinutes > env.toss.staleThresholdMin ? "stale" : "ok",
        license: "partner",
      },
    };
  } catch {
    return {
      pair,
      rate: FIXTURE_SPOT[pair] ?? 0,
      midRate: null,
      provenance: fixtureProvenance(pair),
    };
  }
}

export interface DailySeries {
  dates: string[];
  rates: number[];
  /** 부트스트랩 입력용 일별 로그수익률 */
  logReturns: number[];
  provenance: Provenance;
}

/**
 * 일별 시계열. 부트스트랩 시뮬레이션(06-quant-spec §2)의 입력.
 * 데이터가 부족하면 빈 배열을 반환하고, 호출부가 fixture CSV 로 강등한다.
 */
export async function getDailySeries(pair = PAIR, limit = 1000): Promise<DailySeries> {
  // 782행 조회는 한 요청 안에서 여러 번 필요하다 — 매번 다시 읽을 이유가 없다
  return cached(`fx:series:${pair}:${limit}`, 60_000, () => loadDailySeries(pair, limit));
}

async function loadDailySeries(pair: string, limit: number): Promise<DailySeries> {
  const sql = getSql();
  const rows = await sql<{ observed_on: string; rate: number; source_id: string }[]>`
    SELECT to_char(observed_on, 'YYYY-MM-DD') AS observed_on, rate, source_id
    FROM fx_rates
    WHERE pair = ${pair} AND kind = 'daily' AND observed_on IS NOT NULL
    ORDER BY observed_on ASC
    LIMIT ${limit}`;

  const dates = rows.map((r) => r.observed_on);
  const rates = rows.map((r) => Number(r.rate));

  const logReturns: number[] = [];
  for (let i = 1; i < rates.length; i += 1) {
    if (rates[i] > 0 && rates[i - 1] > 0) {
      logReturns.push(Math.log(rates[i] / rates[i - 1]));
    }
  }

  const now = new Date().toISOString();

  // 출처는 적재된 행에서 읽는다. 하드코딩하면 ECOS 로 적재한 통화에 토스 배지가 붙는다 —
  // "값은 한 곳에서 오는데 근거는 다른 곳으로 표시"하던 버그의 재발이다
  // (lib/sources/ecos.ts 상단 주석).
  const sourceIds = new Set(rows.map((r) => r.source_id));
  const sourceId = !rows.length
    ? "FIXTURE"
    : sourceIds.size === 1
      ? [...sourceIds][0]
      // USD 는 토스 백필 위에 ECOS 가 빈 날짜를 메운다 — 둘 다라고 정직하게 쓴다
      : [...sourceIds].sort().join("+");

  return {
    dates,
    rates,
    logReturns,
    provenance: {
      sourceId,
      asOf: dates.at(-1) ?? now,
      fetchedAt: now,
      unit: unitOf(pair),
      qualityFlag: rows.length >= 250 ? "ok" : "low_confidence",
      license: sourceIds.has("TOSS_OPENAPI") ? "partner" : "public",
    },
  };
}

export interface FxCoverage {
  spotCount: number;
  dailyCount: number;
  latestSpotAt: string | null;
  dailyFrom: string | null;
  dailyTo: string | null;
}

/** /api/health 용 적재 현황 */
export async function getFxCoverage(pair = PAIR): Promise<FxCoverage> {
  const sql = getSql();
  const [row] = await sql<
    {
      spot_count: string;
      daily_count: string;
      latest_spot_at: Date | null;
      daily_from: string | null;
      daily_to: string | null;
    }[]
  >`
    SELECT
      count(*) FILTER (WHERE kind = 'spot')::text  AS spot_count,
      count(*) FILTER (WHERE kind = 'daily')::text AS daily_count,
      max(fetched_at) FILTER (WHERE kind = 'spot') AS latest_spot_at,
      to_char(min(observed_on) FILTER (WHERE kind = 'daily'), 'YYYY-MM-DD') AS daily_from,
      to_char(max(observed_on) FILTER (WHERE kind = 'daily'), 'YYYY-MM-DD') AS daily_to
    FROM fx_rates WHERE pair = ${pair}`;

  return {
    spotCount: Number(row.spot_count),
    dailyCount: Number(row.daily_count),
    latestSpotAt: row.latest_spot_at?.toISOString() ?? null,
    dailyFrom: row.daily_from,
    dailyTo: row.daily_to,
  };
}
