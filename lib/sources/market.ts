/**
 * 공개 시장데이터 스냅샷 — 한국은행 ECOS · 한국수출입은행 · UN Comtrade · 기업마당.
 *
 * TradeLink PR #1 (db0c95d) 의 `lib/live-market.ts` 를 이 저장소 구조에 맞게 이식했다.
 * 원본 대비 바뀐 4가지:
 *
 *  1. `process.env` 직접 참조 -> `lib/env.ts` 스키마 경유 (환경변수 접근 지점은 한 곳)
 *  2. 자체 300초 캐시 -> `lib/cache.ts` 의 `cached()` (프로세스 전역 캐시와 TTL 일원화)
 *  3. `createSyntheticWorkspace()` 폴백 -> `lib/sources/fx.ts` 의 DB/fixture 폴백
 *     (합성 데이터 계층을 들여오지 않는다 — 이 저장소는 파생값을 DealTwin 에서만 만든다)
 *  4. 모든 환율 값에 `Provenance` 부착 -> 근거 레지스트리의 출처 배지가 그대로 동작
 *
 * ⚠️ 여기서 오는 값은 **영업일 고시 기준율**이다. 장중 틱 시세가 아니다.
 *    한국수출입은행은 영업일 11시경에야 당일치를 공표하므로, 그 이전 시각에는
 *    ECOS 이력의 마지막 영업일 값이 최신이 된다. 이 경로는 실패가 아니라 정상이다.
 */
import { cached } from "@/lib/cache";
import { env } from "@/lib/env";
import type { Provenance } from "@/lib/models/deal-twin";
import { getEcosHistory } from "@/lib/sources/ecos";
import { getDailySeries, getSpot } from "@/lib/sources/fx";

export type MarketSourceId =
  | "bok"
  | "kexim"
  | "comtrade"
  | "bizinfo"
  | "openai";

export interface MarketSourceStatus {
  id: MarketSourceId;
  label: string;
  status: "live" | "configured" | "unavailable";
  asOf: string | null;
  detail: string;
}

export interface MarketRatePoint {
  date: string;
  rate: number;
  source: "한국은행 ECOS" | "한국수출입은행" | "내부 시계열";
}

export interface SupportProgram {
  id: string;
  title: string;
  agency: string;
  applicationPeriod: string;
  publishedAt: string;
  category: string;
  url: string;
}

export interface TradeStat {
  sourceLabel: "UN Comtrade";
  reporter: string;
  partner: string;
  hsCode: string;
  flow: string;
  period: string;
  primaryValueUsd: number;
  netWeightKg: number | null;
}

export interface MarketSnapshot {
  /** live: 공식 소스 전부 응답 · partial: 일부 · fallback: 공식 환율 없음 */
  mode: "live" | "partial" | "fallback";
  requestedAt: string;
  cacheSeconds: number;
  fx: {
    pair: "USD/KRW";
    rate: number;
    changeAmount: number;
    changePercent: number;
    /** 공표 기준일 — 조회 시각(receivedAt)과 반드시 구분해 표시한다 */
    asOf: string;
    receivedAt: string;
    sourceLabel: string;
    publicationCadence: string;
    isOfficial: boolean;
    history: MarketRatePoint[];
    provenance: Provenance;
  };
  trade: TradeStat | null;
  programs: SupportProgram[];
  sources: MarketSourceStatus[];
}

type KeximRow = { result?: number; cur_unit?: string; deal_bas_r?: string };
type ComtradeRow = { period?: string | number; primaryValue?: number; netWgt?: number };
type BizInfoItem = Record<string, unknown>;

/** 조회 구간 — ECOS 일별 통계는 영업일만 반환하므로 넉넉히 잡는다 */
const HISTORY_LOOKBACK_DAYS = 62;
const HISTORY_KEEP = 31;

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

function parseNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const normalized = String(value).replaceAll(",", "").trim();
  if (!normalized) return null;
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}

async function fetchJson(
  url: URL | string,
  init: RequestInit = {},
  timeoutMs = 12_000,
): Promise<unknown> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...init, cache: "no-store", signal: controller.signal });
    if (!response.ok) throw new Error(`Provider returned ${response.status}`);
    return response.json();
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * 한국은행 ECOS — 원/미국달러 매매기준율 일별 시계열.
 * 실제 호출은 `lib/sources/ecos.ts` 가 한다 (`getSpot()` 과 같은 캐시를 공유하고,
 * fx.ts <-> market.ts 순환 참조를 피하기 위해 분리했다).
 */
async function fetchEcosHistory(): Promise<MarketRatePoint[] | null> {
  const points = await getEcosHistory(HISTORY_LOOKBACK_DAYS, HISTORY_KEEP);
  if (!points?.length) return null;
  return points.map((point) => ({ ...point, source: "한국은행 ECOS" as const }));
}

/**
 * 한국수출입은행 — 최근 영업일 USD 매매기준율.
 * 당일 공표 전이면 빈 배열이 오므로 최대 10일 거슬러 올라간다.
 */
async function fetchKeximLatest(): Promise<MarketRatePoint | null> {
  const apiKey = env.market.keximKey;
  if (!apiKey) return null;

  for (let offset = 0; offset > -10; offset -= 1) {
    const requestDate = koreaDate(offset);
    const url = new URL("https://oapi.koreaexim.go.kr/site/program/financial/exchangeJSON");
    url.searchParams.set("authkey", apiKey);
    url.searchParams.set("searchdate", requestDate);
    url.searchParams.set("data", "AP01");

    const payload = (await fetchJson(url)) as KeximRow[];
    const usd = Array.isArray(payload)
      ? payload.find((row) => row.cur_unit === "USD" && row.result === 1)
      : undefined;
    const rate = parseNumber(usd?.deal_bas_r);
    if (rate !== null) {
      return { date: isoDate(requestDate), rate, source: "한국수출입은행" };
    }
  }
  return null;
}

/** UN Comtrade — 대한민국(410) → 베트남(704) HS 330499 연간 수출 */
async function fetchComtrade(): Promise<TradeStat | null> {
  const subscriptionKey = env.market.comtradeKey;
  if (!subscriptionKey) return null;

  const url = new URL("https://comtradeapi.un.org/public/v1/preview/C/A/HS");
  const query: Record<string, string> = {
    period: "2024",
    reporterCode: "410",
    cmdCode: "330499",
    flowCode: "X",
    partnerCode: "704",
    partner2Code: "0",
    customsCode: "C00",
    motCode: "0",
    maxRecords: "50",
  };
  Object.entries(query).forEach(([key, value]) => url.searchParams.set(key, value));

  const payload = (await fetchJson(
    url,
    { headers: { "Ocp-Apim-Subscription-Key": subscriptionKey } },
    15_000,
  )) as { data?: ComtradeRow[] };

  const row = payload.data?.[0];
  const primaryValueUsd = parseNumber(row?.primaryValue);
  if (!row || primaryValueUsd === null) return null;

  return {
    sourceLabel: "UN Comtrade",
    reporter: "대한민국",
    partner: "베트남",
    hsCode: "330499",
    flow: "수출",
    period: String(row.period ?? query.period),
    primaryValueUsd,
    netWeightKg: parseNumber(row.netWgt),
  };
}

function textField(item: BizInfoItem, ...keys: string[]): string {
  for (const key of keys) {
    const value = item[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

/** 기업마당 — 수출·무역 관련 지원사업 공고 */
async function fetchSupportPrograms(): Promise<SupportProgram[]> {
  const apiKey = env.market.bizinfoKey;
  if (!apiKey) return [];

  const url = new URL("https://www.bizinfo.go.kr/uss/rss/bizinfoApi.do");
  const query: Record<string, string> = {
    crtfcKey: apiKey,
    dataType: "json",
    searchCnt: "40",
    searchLclasId: "04",
    pageUnit: "40",
    pageIndex: "1",
  };
  Object.entries(query).forEach(([key, value]) => url.searchParams.set(key, value));

  const payload = (await fetchJson(url, {}, 15_000)) as {
    jsonArray?: BizInfoItem[] | { item?: BizInfoItem[] | BizInfoItem };
  };
  const root = payload.jsonArray;
  const rawItems = Array.isArray(root)
    ? root
    : Array.isArray(root?.item)
      ? root.item
      : root?.item
        ? [root.item]
        : [];

  const keyword = /수출|무역|해외|금융|환율|글로벌/i;
  const relevant = rawItems.filter((item) =>
    keyword.test(
      [
        textField(item, "title", "pblancNm"),
        textField(item, "description", "bsnsSumryCn"),
        textField(item, "hashTags"),
        textField(item, "lcategory", "pldirSportRealmLclasCodeNm"),
      ].join(" "),
    ),
  );

  return (relevant.length ? relevant : rawItems).slice(0, 5).map((item, index) => ({
    id: textField(item, "seq", "pblancId") || `BIZ-${index + 1}`,
    title: textField(item, "title", "pblancNm") || "지원사업 공고",
    agency: textField(item, "jrsdInsttNm", "author", "excInsttNm") || "기업마당",
    applicationPeriod: textField(item, "reqstBeginEndDe", "reqstDt") || "공고문 확인",
    publishedAt: textField(item, "pubDate", "creatPnttm") || "기준일 미제공",
    category: textField(item, "pldirSportRealmLclasCodeNm", "lcategory") || "수출",
    url:
      textField(item, "pblancUrl", "link") ||
      "https://www.bizinfo.go.kr/web/lay1/bbs/S1T122C128/AS/74/list.do",
  }));
}

/**
 * 공식 소스가 하나도 없을 때의 폴백.
 * 합성 데이터를 만들지 않고 이 저장소의 기존 환율 경로(DB -> fixture)를 그대로 쓴다.
 */
async function fallbackHistory(): Promise<{ points: MarketRatePoint[]; provenance: Provenance }> {
  const [spot, series] = await Promise.all([getSpot(), getDailySeries()]);
  const points = series.dates
    .slice(-HISTORY_KEEP)
    .map((date, index): MarketRatePoint => ({
      date,
      rate: series.rates.slice(-HISTORY_KEEP)[index],
      source: "내부 시계열",
    }));
  if (!points.length) {
    points.push({
      date: spot.provenance.asOf.slice(0, 10),
      rate: spot.rate,
      source: "내부 시계열",
    });
  }
  return { points, provenance: series.dates.length ? series.provenance : spot.provenance };
}

function status(
  id: MarketSourceId,
  label: string,
  ok: boolean,
  asOf: string | null,
  okDetail: string,
  failDetail: string,
): MarketSourceStatus {
  return {
    id,
    label,
    status: ok ? "live" : "unavailable",
    asOf: ok ? asOf : null,
    detail: ok ? okDetail : failDetail,
  };
}

async function buildSnapshot(): Promise<MarketSnapshot> {
  const requestedAt = new Date().toISOString();

  const [ecosResult, keximResult, tradeResult, programsResult] = await Promise.allSettled([
    fetchEcosHistory(),
    fetchKeximLatest(),
    fetchComtrade(),
    fetchSupportPrograms(),
  ]);

  const ecos = ecosResult.status === "fulfilled" ? ecosResult.value : null;
  const kexim = keximResult.status === "fulfilled" ? keximResult.value : null;
  const trade = tradeResult.status === "fulfilled" ? tradeResult.value : null;
  const programs = programsResult.status === "fulfilled" ? programsResult.value : [];

  const hasOfficialFx = Boolean(ecos?.length || kexim);

  /**
   * 이력은 ECOS 가 없으면 항상 내부 시계열로 채운다.
   *
   * 수출입은행만 살아 있는 경우를 `hasOfficialFx` 로 묶어 폴백을 건너뛰면,
   * 이력이 그 1포인트뿐이라 차트가 점 하나로 붕괴한다.
   * 최신값의 출처(공식 고시)와 이력의 출처(내부 적재분)는 별개다 —
   * 각 포인트가 `source` 를 들고 있어 화면에서 구분된다.
   */
  const fallback = ecos?.length ? null : await fallbackHistory();

  let history: MarketRatePoint[] = ecos?.length ? [...ecos] : (fallback?.points ?? []);
  if (kexim) {
    const sameDate = history.findIndex((point) => point.date === kexim.date);
    if (sameDate >= 0) history[sameDate] = kexim;
    else history.push(kexim);
    history.sort((a, b) => a.date.localeCompare(b.date));
  }
  history = history.slice(-HISTORY_KEEP);

  const latest = history.at(-1);
  const previous = history.at(-2);
  const rate = latest?.rate ?? 0;
  const changeAmount = previous && latest ? rate - previous.rate : 0;
  const changePercent = previous && previous.rate > 0 ? (changeAmount / previous.rate) * 100 : 0;

  const sourceLabel =
    ecos?.length && kexim
      ? "한국은행 ECOS · 한국수출입은행"
      : kexim
        ? "한국수출입은행"
        : ecos?.length
          ? "한국은행 ECOS"
          : "내부 시계열";

  const provenance: Provenance = hasOfficialFx
    ? {
        sourceId: ecos?.length ? "BOK_ECOS" : "KEXIM_OPENAPI",
        asOf: latest?.date ?? requestedAt,
        fetchedAt: requestedAt,
        unit: "KRW/USD",
        qualityFlag: "ok",
        license: "public",
      }
    : (fallback?.provenance ?? {
        sourceId: "FIXTURE",
        asOf: requestedAt,
        fetchedAt: requestedAt,
        unit: "KRW/USD",
        qualityFlag: "missing",
        license: "public",
      });

  const liveCount = [Boolean(ecos?.length), Boolean(kexim), Boolean(trade), programs.length > 0]
    .filter(Boolean).length;

  const sources: MarketSourceStatus[] = [
    status(
      "bok",
      "한국은행 ECOS",
      Boolean(ecos?.length),
      ecos?.at(-1)?.date ?? null,
      `원/미국달러 매매기준율 ${ecos?.length ?? 0}개 영업일`,
      env.market.ecosKey ? "공식 환율 이력을 가져오지 못했습니다." : "인증키 미설정",
    ),
    status(
      "kexim",
      "한국수출입은행 현재환율",
      Boolean(kexim),
      kexim?.date ?? null,
      "USD 매매기준율 최신 영업일 고시",
      env.market.keximKey
        ? "당일 고시 전이거나 비영업일입니다 (영업일 11시경 공표)."
        : "인증키 미설정",
    ),
    status(
      "comtrade",
      "UN Comtrade",
      Boolean(trade),
      trade?.period ?? null,
      "대한민국→베트남 HS 330499 연간 수출",
      env.market.comtradeKey ? "무역통계를 가져오지 못했습니다." : "구독키 미설정",
    ),
    status(
      "bizinfo",
      "기업마당 지원사업",
      programs.length > 0,
      programs[0]?.publishedAt ?? null,
      `수출·무역 관련 최신 공고 ${programs.length}건`,
      env.market.bizinfoKey ? "지원사업 공고를 가져오지 못했습니다." : "인증키 미설정",
    ),
    {
      id: "openai",
      label: "OpenAI",
      status: env.openai.apiKey ? "configured" : "unavailable",
      asOf: env.openai.apiKey ? requestedAt : null,
      detail: env.openai.apiKey
        ? "질문 시 Responses API 호출"
        : "키가 없어 도구 응답만 반환합니다.",
    },
  ];

  return {
    mode: !hasOfficialFx ? "fallback" : liveCount === 4 ? "live" : "partial",
    requestedAt,
    cacheSeconds: env.market.cacheSeconds,
    fx: {
      pair: "USD/KRW",
      rate,
      changeAmount,
      changePercent,
      asOf: latest?.date ?? requestedAt.slice(0, 10),
      receivedAt: requestedAt,
      sourceLabel,
      publicationCadence: "공식기관 영업일 고시값 · 장중 틱 시세 아님",
      isOfficial: hasOfficialFx,
      history,
      provenance,
    },
    trade,
    programs,
    sources,
  };
}

export async function getMarketSnapshot(force = false): Promise<MarketSnapshot> {
  if (force) return buildSnapshot();
  return cached("market:snapshot", env.market.cacheSeconds * 1_000, buildSnapshot);
}
