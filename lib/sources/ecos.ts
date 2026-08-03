/**
 * 한국은행 ECOS — 원/미국달러 매매기준율 (공식 고시).
 *
 * 이 저장소의 **공식 환율 기준**이다. 토스는 장중 보조 소스로 남는다.
 * 근거 배지에 "한국은행 ECOS"라고 쓰려면 값도 실제로 여기서 와야 한다 —
 * 값은 토스에서 오는데 근거만 ECOS 로 표시하던 과거 버그의 재발을 막는다.
 * (lib/evidence/registry.ts 상단 주석 참고)
 *
 * ⚠️ 영업일 고시값이다. 장중 틱 시세가 아니다.
 *
 * 요청 행 범위는 URL 경로에 들어간다. 예전에는 `/1/100/` 이 박혀 있어서 100행이
 * 한계라고 적혀 있었는데, 그건 ECOS 가 아니라 이 파일의 제약이었다 —
 * 열어 보니 3년치(876행)가 한 번에 온다 (2026-08-02 실측, 5개 통화 전부).
 * 그래서 `getEcosRange()` 는 백필용 장기 시계열을 한 번에 받아 온다.
 */
import { cached } from "@/lib/cache";
import { canCallExternal, ecosConfigured, env } from "@/lib/env";

export interface EcosPoint {
  date: string;
  rate: number;
}

function koreaDate(offsetDays = 0): string {
  const koreaNow = new Date(Date.now() + 9 * 60 * 60 * 1_000);
  koreaNow.setUTCDate(koreaNow.getUTCDate() + offsetDays);
  const year = koreaNow.getUTCFullYear();
  const month = String(koreaNow.getUTCMonth() + 1).padStart(2, "0");
  const day = String(koreaNow.getUTCDate()).padStart(2, "0");
  return `${year}${month}${day}`;
}

function isoDate(value: string): string {
  if (!/^\d{8}$/.test(value)) return value;
  return `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`;
}

/**
 * ECOS 원시 조회. 실패하면 null 을 반환하고 절대 예외를 던지지 않는다 —
 * 키가 없거나 ECOS 가 죽어도 화면은 DB/fixture 로 완주해야 한다.
 *
 * @param from  YYYYMMDD
 * @param to    YYYYMMDD
 * @param maxRows 요청 종료 행 번호. 구간이 넓으면 그만큼 키워야 뒤가 잘리지 않는다.
 */
async function fetchRange(
  from: string,
  to: string,
  itemCode: string,
  maxRows: number,
  timeoutMs: number,
): Promise<EcosPoint[] | null> {
  if (!ecosConfigured() || !canCallExternal()) return null;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const url =
      `https://ecos.bok.or.kr/api/StatisticSearch/${encodeURIComponent(env.market.ecosKey)}` +
      `/json/kr/1/${maxRows}/${env.market.ecosStatCode}/D/${from}/${to}/` +
      `${itemCode}`;

    const response = await fetch(url, { cache: "no-store", signal: controller.signal });
    if (!response.ok) return null;

    const payload = (await response.json()) as {
      StatisticSearch?: { row?: { TIME?: string; DATA_VALUE?: string }[] };
      // ECOS 는 오류도 HTTP 200 으로 준다 — RESULT 가 최상위면 실패다
      RESULT?: { CODE?: string; MESSAGE?: string };
    };
    if (payload.RESULT) return null;

    const points = (payload.StatisticSearch?.row ?? [])
      .map((row): EcosPoint | null => {
        const rate = Number(String(row.DATA_VALUE ?? "").replaceAll(",", "").trim());
        if (!row.TIME || !Number.isFinite(rate) || rate <= 0) return null;
        return { date: isoDate(row.TIME), rate };
      })
      .filter((point): point is EcosPoint => point !== null)
      .sort((a, b) => a.date.localeCompare(b.date));

    return points.length ? points : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * 최근 `lookbackDays` 달력일을 훑어 마지막 `keep` 개만 남긴다 (화면용 단기 구간).
 *
 * 요청 행 수를 달력일 수에 맞춘다. 100 으로 고정하면 ECOS 가 **오래된 쪽부터** 100행을
 * 주므로 구간이 넓어질수록 `slice(-keep)` 이 과거 구간을 최신인 양 반환한다.
 * 90영업일 조회(달력 145일)가 이미 그 경계에 있었다.
 */
async function loadHistory(
  lookbackDays: number,
  keep: number,
  itemCode: string,
): Promise<EcosPoint[] | null> {
  const maxRows = Math.max(100, lookbackDays + 10);
  const points = await fetchRange(koreaDate(-lookbackDays), koreaDate(), itemCode, maxRows, 12_000);
  return points ? points.slice(-keep) : null;
}

/**
 * 백필용 장기 구간. 캐시하지 않는다 — 적재 스크립트가 한 번 부르고 끝이라
 * 캐시에 3년치를 얹어 둘 이유가 없다.
 *
 * @param from ISO 날짜 (YYYY-MM-DD)
 * @param to   ISO 날짜 (YYYY-MM-DD)
 */
export async function getEcosRange(
  itemCode: string,
  from: string,
  to: string,
): Promise<EcosPoint[] | null> {
  const compact = (iso: string) => iso.replaceAll("-", "");
  // 일별 계열이라 달력일 수보다 많은 행이 올 수 없다. 넉넉히 잡아 뒤가 잘리지 않게 한다.
  const days = Math.ceil((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
  const maxRows = Math.max(100, days + 10);
  // 3년치 한 번에 받으므로 화면 조회보다 여유를 준다
  return fetchRange(compact(from), compact(to), itemCode, maxRows, 30_000);
}

/**
 * 공식 고시는 영업일 단위라 5분 캐시로 충분하다.
 * `getSpot()` 의 10초 캐시에 얹으면 요청마다 외부 호출이 나가므로 여기서 따로 잡는다.
 *
 * `itemCode` 를 주면 그 통화의 계열을 읽는다 (기본값은 원/달러).
 * 캐시 키에 항목코드가 들어간다 — 빠뜨리면 먼저 조회한 통화의 곡선이 모든 통화에 뜬다.
 */
export async function getEcosHistory(
  lookbackDays = 62,
  keep = 31,
  itemCode = env.market.ecosItemCode,
): Promise<EcosPoint[] | null> {
  return cached(
    `ecos:history:${itemCode}:${lookbackDays}:${keep}`,
    env.market.cacheSeconds * 1_000,
    () => loadHistory(lookbackDays, keep, itemCode),
  );
}

/**
 * 대시보드 환율 카드가 쓰는 관측 구간.
 *
 * 일별 고시값은 장중에 바뀌지 않는다. 통화 수만큼 외부 호출이 나가므로 캐시를 30분으로
 * 길게 잡는다 — 5분 캐시로 두면 대시보드를 열 때마다 통화별 왕복이 반복된다.
 * ECOS 는 한 번에 100행이 한계라 이 구간이 사실상 최대 조회폭이다.
 */
export async function getEcosSeries(itemCode: string, businessDays = 90): Promise<EcosPoint[] | null> {
  // 주말·공휴일을 감안해 달력일 기준으로 넉넉히 되돌아본다 (영업일 ≈ 달력일 × 0.69)
  const lookback = Math.ceil(businessDays * 1.5) + 10;
  return cached(`ecos:series:${itemCode}:${businessDays}`, 30 * 60 * 1_000, () =>
    loadHistory(lookback, businessDays, itemCode),
  );
}

/** 최신 영업일 고시값 */
export async function getEcosLatest(itemCode = env.market.ecosItemCode): Promise<EcosPoint | null> {
  const history = await getEcosHistory(62, 31, itemCode);
  return history?.at(-1) ?? null;
}
