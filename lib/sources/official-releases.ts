/**
 * 공식 발표 실감시 — Source Watcher 의 진짜 입구.
 *
 * 지금까지 하네스는 market_series 테이블을 읽는 "DB 리더"였다. 수집기가 채운 걸
 * 다시 읽는 구조라 기획서 07장의 "공식 발표를 스스로 감지"가 아니었다.
 * 여기서는 **공식 엔드포인트를 직접 호출**한다.
 *
 * 소스 선택 기준: 요약본 11장 "출처 불명 크롤링 정보는 단독으로 모델 피처에
 * 사용하지 않는다". 그래서 기관이 직접 운영하는 API 만 쓰고, HTML 스크래핑은 안 한다.
 *
 *   BLS Public Data API v1 — 미국 노동통계국. 키 불필요, 공식 JSON.
 *     CUUR0000SA0  도시 소비자물가지수(CPI-U, 전 품목)
 *     LNS14000000  실업률
 *
 * 발표 시각을 알 수 없는 한계가 있다(월 단위 period 만 제공). 그래서 releasedAt 을
 * 지어내지 않고 **관측 월의 말일**을 쓰며, 그 사실을 이벤트 description 에 남긴다.
 */

/**
 * 연준 통화정책 보도자료 RSS.
 *
 * ★ 위 주석의 "HTML 스크래핑은 안 한다"와의 경계를 분명히 해둔다.
 *   RSS 자체는 연준이 직접 운영하는 공식 피드이고, 본문도 연준 도메인의 공식
 *   보도자료 페이지다 — 출처 불명 크롤링이 아니다. 다만 본문이 JSON 이 아니라
 *   HTML 이라 파싱이 필요하고, 그건 구조가 바뀌면 깨질 수 있는 취약한 경로다.
 *   그래서 셋을 지킨다:
 *     · 링크 호스트를 federalreserve.gov 로 고정한다. 피드가 오염돼도 임의 URL 을
 *       따라가지 않는다.
 *     · 본문을 못 뽑으면 그 항목을 버린다. 제목만으로 사건을 만들지 않는다.
 *     · 추출은 자유 텍스트 경로(withExtractedEvent)로 보낸다. 인용 대조를 통과한
 *       값만 남고, 자유 텍스트는 auto-commit 임계값에 닿지 않아 항상 사람 승인이다.
 */
const FOMC_FEED_URL = "https://www.federalreserve.gov/feeds/press_monetary.xml";
const FOMC_HOST = "www.federalreserve.gov";

export interface FomcRelease {
  title: string;
  sourceUrl: string;
  publisher: string;
  /** RSS pubDate (ISO 로 정규화) */
  publishedAt: string;
  /** 보도자료 본문 — contentHash 의 기준이다 */
  body: string;
}

function cdata(value: string): string {
  return value
    .replace(/^\s*<!\[CDATA\[/, "")
    .replace(/\]\]>\s*$/, "")
    .trim();
}

function decodeEntities(value: string): string {
  return value
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) =>
      String.fromCharCode(parseInt(code, 16)),
    );
}

function tagOf(item: string, tag: string): string | null {
  const match = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, "i").exec(item);
  return match ? decodeEntities(cdata(match[1])) : null;
}

/**
 * 보도자료 본문만 남긴다.
 *
 * 연준 페이지는 본문을 `<div id="article">` 에 담는다. 그 컨테이너를 못 찾으면
 * 페이지 전체를 텍스트로 밀지 않고 null 을 돌려준다 — 메뉴·푸터가 본문으로
 * 둔갑하면 추출기가 엉뚱한 문장을 인용 대조에 넘기게 된다.
 */
export function extractReleaseBody(html: string): string | null {
  const start = /<div[^>]*id="article"[^>]*>/i.exec(html);
  if (!start) return null;
  const text = html
    .slice(start.index + start[0].length)
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ");
  const cleaned = decodeEntities(text).replace(/\s+/g, " ").trim();
  // 너무 짧으면 본문을 못 잡은 것으로 본다. 제목만 남은 껍데기를 사건으로 만들지 않는다.
  return cleaned.length >= 200 ? cleaned : null;
}

/**
 * 최신 통화정책 보도자료를 본문까지 채워 돌려준다.
 *
 * 실패하면 그 항목만 건너뛴다. 피드 전체가 죽어도 빈 배열일 뿐, 값을 지어내지 않는다.
 */
export async function fetchFomcReleases(limit = 5): Promise<FomcRelease[]> {
  let xml: string;
  try {
    const response = await fetch(FOMC_FEED_URL, {
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) return [];
    xml = await response.text();
  } catch {
    return [];
  }

  const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)]
    .map((match) => match[1])
    .slice(0, Math.max(0, limit));

  const out: FomcRelease[] = [];
  for (const item of items) {
    const title = tagOf(item, "title");
    const link = tagOf(item, "link");
    const pubDate = tagOf(item, "pubDate");
    if (!title || !link) continue;

    let url: URL;
    try {
      url = new URL(link);
    } catch {
      continue;
    }
    // 피드가 오염돼도 연준 밖으로 나가지 않는다.
    if (url.protocol !== "https:" || url.hostname !== FOMC_HOST) continue;

    const published = pubDate ? new Date(pubDate) : null;
    if (!published || Number.isNaN(published.getTime())) continue;

    try {
      const page = await fetch(url.toString(), {
        cache: "no-store",
        signal: AbortSignal.timeout(20_000),
      });
      if (!page.ok) continue;
      const body = extractReleaseBody(await page.text());
      if (!body) continue;

      out.push({
        title,
        sourceUrl: url.toString(),
        publisher: "Board of Governors of the Federal Reserve System",
        publishedAt: published.toISOString(),
        body,
      });
    } catch {
      // 본문을 못 받으면 그 항목만 버린다.
    }
  }
  return out;
}

export interface OfficialRelease {
  seriesId: string;
  label: string;
  /** 관측 기간 (YYYY-MM) */
  period: string;
  value: number;
  previous: number | null;
  publisher: string;
  sourceUrl: string;
  /** 발표시각을 모를 때의 대체 기준일과 그 사유 */
  asOfDate: string;
  asOfNote: string;
}

const SERIES: { id: string; label: string }[] = [
  { id: "CUUR0000SA0", label: "미국 소비자물가지수(CPI-U)" },
  { id: "LNS14000000", label: "미국 실업률" },
];

const MONTH: Record<string, string> = {
  M01: "01", M02: "02", M03: "03", M04: "04", M05: "05", M06: "06",
  M07: "07", M08: "08", M09: "09", M10: "10", M11: "11", M12: "12",
};

/** 그 달의 말일. 발표시각 미상일 때 쓰는 보수적 기준일이다. */
function endOfMonth(year: string, month: string): string {
  const last = new Date(Date.UTC(Number(year), Number(month), 0)).getUTCDate();
  return `${year}-${month}-${String(last).padStart(2, "0")}`;
}

interface BlsRow {
  year: string;
  period: string;
  value: string;
  latest?: string;
}

/**
 * 최신 관측 1건과 직전 1건을 돌려준다.
 * 실패하면 그 시리즈만 건너뛴다 — 한 소스가 죽어도 나머지는 돈다.
 */
export async function fetchOfficialReleases(): Promise<OfficialRelease[]> {
  const out: OfficialRelease[] = [];
  for (const series of SERIES) {
    try {
      const response = await fetch(
        `https://api.bls.gov/publicAPI/v1/timeseries/data/${series.id}`,
        { cache: "no-store", signal: AbortSignal.timeout(20_000) },
      );
      if (!response.ok) continue;
      const body = (await response.json()) as {
        status?: string;
        Results?: { series?: { data?: BlsRow[] }[] };
      };
      if (body.status !== "REQUEST_SUCCEEDED") continue;

      const rows = body.Results?.series?.[0]?.data ?? [];
      const current = rows[0];
      const previous = rows[1];
      const month = MONTH[current?.period ?? ""];
      if (!current || !month) continue;
      const value = Number(current.value);
      if (!Number.isFinite(value)) continue;

      out.push({
        seriesId: series.id,
        label: series.label,
        period: `${current.year}-${month}`,
        value,
        previous: previous && Number.isFinite(Number(previous.value))
          ? Number(previous.value)
          : null,
        publisher: "U.S. Bureau of Labor Statistics",
        sourceUrl: `https://data.bls.gov/timeseries/${series.id}`,
        asOfDate: endOfMonth(current.year, month),
        asOfNote:
          "BLS Public API v1 은 발표시각을 제공하지 않아 관측 월의 말일을 기준일로 사용합니다.",
      });
    } catch {
      // 네트워크 실패는 이번 tick 을 건너뛸 뿐이다. 값을 만들어내지 않는다.
    }
  }
  return out;
}
