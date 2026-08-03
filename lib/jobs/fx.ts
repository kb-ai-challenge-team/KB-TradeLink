/**
 * 환율 수집기 — 토스증권 Open API → fx_rates 테이블.
 *
 * 앱은 이 테이블만 읽는다. 요청 경로에서 토스를 부르지 않는 이유는
 * design/09-live-service-plan §3.2 참조 (IP allowlist · 토큰 1개 · rate limit).
 */
import { getSql } from "@/lib/db";
import { env } from "@/lib/env";
import { fetchExchangeRate, TossApiError } from "@/lib/sources/toss/client";

const PAIR = "USDKRW";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface PollResult {
  rate: number;
  midRate: number;
  validFrom: string;
  fetchedAt: string;
}

/** 현재 환율 스냅샷 1건 적재. cron: 5분 주기 */
export async function pollSpot(): Promise<PollResult> {
  const r = await fetchExchangeRate();
  const sql = getSql();

  const rate = Number(r.rate);
  const midRate = Number(r.midRate);

  await sql`
    INSERT INTO fx_rates
      (pair, kind, rate, mid_rate, basis_point, change_type,
       valid_from, valid_until, source_id, fetched_at)
    VALUES
      (${PAIR}, 'spot', ${rate}, ${midRate}, ${Number(r.basisPoint)},
       ${r.rateChangeType}, ${r.validFrom}, ${r.validUntil},
       'TOSS_OPENAPI', now())`;

  return {
    rate,
    midRate,
    validFrom: r.validFrom,
    fetchedAt: new Date().toISOString(),
  };
}

function* eachWeekday(from: Date, to: Date): Generator<Date> {
  const cursor = new Date(from);
  cursor.setUTCHours(6, 0, 0, 0); // KST 15:00 — 장중 시각으로 고정
  while (cursor <= to) {
    const day = cursor.getUTCDay();
    if (day !== 0 && day !== 6) yield new Date(cursor);
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
}

export interface BackfillProgress {
  date: string;
  rate?: number;
  status: "inserted" | "skipped" | "failed";
  error?: string;
}

export interface BackfillSummary {
  requested: number;
  inserted: number;
  skipped: number;
  failed: number;
}

/**
 * 과거 일별 환율 백필. 부트스트랩 시뮬레이션의 입력이 된다.
 *
 * MARKET_INFO 는 3 req/sec 이므로 기본 350ms 간격.
 * 3년(≈780영업일)이면 약 4.5분 소요된다.
 * 이미 적재된 날짜는 partial unique index 로 건너뛴다 — 중단 후 재개해도 안전하다.
 */
export async function backfillDaily(
  from: Date,
  to: Date,
  onProgress?: (p: BackfillProgress, done: number, total: number) => void,
): Promise<BackfillSummary> {
  const sql = getSql();
  const days = [...eachWeekday(from, to)];
  const summary: BackfillSummary = {
    requested: days.length,
    inserted: 0,
    skipped: 0,
    failed: 0,
  };

  // 이미 있는 날짜는 API 호출조차 하지 않는다 (재개 시 rate limit 절약)
  const existing = new Set(
    (
      await sql<{ observed_on: string }[]>`
        SELECT to_char(observed_on, 'YYYY-MM-DD') AS observed_on
        FROM fx_rates WHERE pair = ${PAIR} AND kind = 'daily'`
    ).map((row) => row.observed_on),
  );

  let done = 0;
  for (const day of days) {
    const observedOn = day.toISOString().slice(0, 10);
    done += 1;

    if (existing.has(observedOn)) {
      summary.skipped += 1;
      onProgress?.({ date: observedOn, status: "skipped" }, done, days.length);
      continue;
    }

    try {
      const r = await fetchExchangeRate({ dateTime: day.toISOString() });
      const rate = Number(r.rate);

      await sql`
        INSERT INTO fx_rates
          (pair, kind, rate, mid_rate, basis_point, change_type,
           valid_from, valid_until, observed_on, source_id, fetched_at)
        VALUES
          (${PAIR}, 'daily', ${rate}, ${Number(r.midRate)}, ${Number(r.basisPoint)},
           ${r.rateChangeType}, ${r.validFrom}, ${r.validUntil},
           ${observedOn}, 'TOSS_OPENAPI', now())
        ON CONFLICT DO NOTHING`;

      summary.inserted += 1;
      onProgress?.({ date: observedOn, rate, status: "inserted" }, done, days.length);
    } catch (error) {
      summary.failed += 1;
      const message =
        error instanceof TossApiError
          ? `${error.status} ${error.code}`
          : error instanceof Error
            ? error.message
            : String(error);
      onProgress?.({ date: observedOn, status: "failed", error: message }, done, days.length);

      // 인증·권한 문제는 계속해도 의미가 없다
      if (error instanceof TossApiError && [401, 403].includes(error.status)) throw error;
    }

    await sleep(env.toss.rateLimitDelayMs);
  }

  return summary;
}
