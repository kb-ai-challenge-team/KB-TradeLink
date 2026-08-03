/**
 * 토스증권 Open API 클라이언트.
 *
 * ⚠️ 이 모듈은 요청 경로(Route Handler)에서 직접 쓰지 않는다.
 *    수집기(lib/jobs/fx.ts)만 호출하고, 앱은 fx_rates 테이블을 읽는다.
 *    이유: ① IP allowlist ② client 당 토큰 1개 ③ rate limit 3 req/sec
 *    (design/09-live-service-plan §3.2)
 */
import { getSql } from "@/lib/db";
import { env, tossConfigured } from "@/lib/env";

const PROVIDER = "toss";

export class TossApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly requestId?: string,
    readonly data?: unknown,
  ) {
    super(message);
    this.name = "TossApiError";
  }

  /** 사용자/로그에 보여줄 한 줄 진단 */
  get hint(): string {
    switch (this.status) {
      case 401:
        return "인증 실패 — TOSS_CLIENT_ID / TOSS_CLIENT_SECRET 를 확인하세요.";
      case 403:
        return (
          "IP 차단 — 호출한 서버의 공인 IP 가 토스증권 Open API 허용 목록에 없습니다. " +
          "WTS > 설정 > Open API 에서 등록하세요."
        );
      case 429:
        return "rate limit 초과 — MARKET_INFO 는 3 req/sec 입니다.";
      default:
        return this.message;
    }
  }
}

interface TossErrorBody {
  error?: { requestId?: string; code?: string; message?: string; data?: unknown };
}

async function toError(res: Response): Promise<TossApiError> {
  let body: TossErrorBody = {};
  try {
    body = (await res.json()) as TossErrorBody;
  } catch {
    /* 본문이 JSON 이 아닐 수 있다 */
  }
  const e = body.error;
  return new TossApiError(
    res.status,
    e?.code ?? `http-${res.status}`,
    e?.message ?? res.statusText,
    e?.requestId ?? res.headers.get("x-request-id") ?? undefined,
    e?.data,
  );
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * access token 획득.
 *
 * 토스는 client 당 유효 토큰이 1개다 — 새로 발급하면 기존 토큰이 죽는다.
 * api_tokens 행을 FOR UPDATE 로 잠가 동시 발급을 막는다.
 * (인스턴스를 1대로 고정하는 운영 전제와 함께 동작한다)
 */
export async function getAccessToken(forceRefresh = false): Promise<string> {
  if (!tossConfigured()) {
    throw new Error(
      "TOSS_CLIENT_ID / TOSS_CLIENT_SECRET 가 없습니다. .env 를 확인하세요.",
    );
  }

  const sql = getSql();

  return sql.begin(async (tx) => {
    const rows = await tx<{ access_token: string; expires_at: Date }[]>`
      SELECT access_token, expires_at FROM api_tokens
      WHERE provider = ${PROVIDER}
      FOR UPDATE`;

    const cached = rows[0];
    const stillValid =
      cached && cached.expires_at.getTime() > Date.now() + 60_000;

    if (cached && stillValid && !forceRefresh) return cached.access_token;

    const res = await fetch(`${env.toss.baseUrl}/oauth2/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: env.toss.clientId,
        client_secret: env.toss.clientSecret,
      }),
    });

    if (!res.ok) throw await toError(res);

    const json = (await res.json()) as {
      access_token: string;
      token_type: string;
      expires_in: number;
    };

    // 만료 직전이 아니라 수명의 80% 시점에 갱신한다
    const expiresAt = new Date(
      Date.now() + json.expires_in * 1000 * env.toss.tokenRefreshRatio,
    );

    await tx`
      INSERT INTO api_tokens (provider, access_token, expires_at, issued_at)
      VALUES (${PROVIDER}, ${json.access_token}, ${expiresAt}, now())
      ON CONFLICT (provider) DO UPDATE
        SET access_token = EXCLUDED.access_token,
            expires_at   = EXCLUDED.expires_at,
            issued_at    = now()`;

    return json.access_token;
  });
}

async function tossGet<T>(
  path: string,
  params: Record<string, string> = {},
  retried = false,
): Promise<T> {
  const token = await getAccessToken();
  const qs = new URLSearchParams(params).toString();
  const url = `${env.toss.baseUrl}${path}${qs ? `?${qs}` : ""}`;

  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(15_000),
  });

  if (res.ok) return (await res.json()) as T;

  // 토큰이 다른 곳에서 무효화됐을 수 있다 — 1회만 재발급 후 재시도 (재귀 금지)
  if (res.status === 401 && !retried) {
    await getAccessToken(true);
    return tossGet<T>(path, params, true);
  }

  if (res.status === 429 && !retried) {
    const waitSec = Number(res.headers.get("Retry-After")) || 1;
    await sleep(waitSec * 1000);
    return tossGet<T>(path, params, true);
  }

  throw await toError(res);
}

export interface TossExchangeRate {
  baseCurrency: string;
  quoteCurrency: string;
  /** 적용 환율 */
  rate: string;
  /** 매매기준율 */
  midRate: string;
  /** 스프레드 */
  basisPoint: string;
  rateChangeType: "UP" | "DOWN" | "EQUAL";
  validFrom: string;
  validUntil: string;
}

/**
 * 환율 조회. MARKET_INFO 그룹 — 3 req/sec.
 *
 * ⚠️ 토스 API 는 KRW ↔ USD 만 지원한다. 다른 통화는 ECOS / 수출입은행 보조 소스를 쓴다.
 *
 * @param dateTime 지정하면 해당 시점 환율 (과거 백필 경로)
 */
export async function fetchExchangeRate(opts: {
  baseCurrency?: "USD" | "KRW";
  quoteCurrency?: "USD" | "KRW";
  dateTime?: string;
} = {}): Promise<TossExchangeRate> {
  const { baseCurrency = "USD", quoteCurrency = "KRW", dateTime } = opts;

  const body = await tossGet<{ result: TossExchangeRate }>("/api/v1/exchange-rate", {
    baseCurrency,
    quoteCurrency,
    ...(dateTime ? { dateTime } : {}),
  });

  return body.result;
}
