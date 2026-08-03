/**
 * 시장 관련 시계열 적재 — Chronos-2 공변량의 입력.
 *
 * Chronos-2 의 강점은 공변량이다. "관련 시계열을 주면 나아지는가"를 확인하려면
 * 먼저 그 입력이 있어야 한다. 이 스크립트가 그 입력을 만든다.
 *
 * 출처는 둘 다 **공식·무료·키 불필요**다. 기획서 13장이 "출처 불명 크롤링 정보는
 * 단독으로 모델 피처에 사용하지 않는다"고 못박았기 때문에, 유료·비공식 대체를
 * 끌어오는 대신 공식으로 받을 수 있는 것부터 넣는다.
 *
 *   UST2Y  미국 재무부 일별 수익률곡선 — 금리 기대의 시장 확인 신호 (기획서 09장)
 *   VIX    CBOE 변동성지수 — risk-off 국면 지표
 *
 * 아직 못 넣은 것: DXY(ICE 독점 지수), USD/CNH(무료 공식 소스 없음).
 * 있는 척 0 으로 채우지 않는다 — 모델이 그 열을 학습 신호로 쓴다.
 *
 * 실행: pnpm run market:backfill
 */
import { getSql } from "@/lib/db";
import { dbConfigured } from "@/lib/env";

interface Row {
  seriesId: string;
  observedOn: string;
  value: number;
  sourceId: string;
  unit: string;
}

/** MM/DD/YYYY → YYYY-MM-DD. 파싱 실패는 버린다(추측하지 않는다). */
function usDate(value: string): string | null {
  const match = value.trim().match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!match) return null;
  return `${match[3]}-${match[1]}-${match[2]}`;
}

function splitCsvLine(line: string): string[] {
  // 재무부 CSV 는 헤더에 따옴표가 있고 값에는 없다. 단순 파서로 충분하다.
  return line.split(",").map((cell) => cell.trim().replace(/^"|"$/g, ""));
}

async function fetchText(url: string, label: string): Promise<string> {
  const response = await fetch(url, {
    cache: "no-store",
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`${label} HTTP ${response.status}`);
  return response.text();
}

/** 미국 재무부 일별 수익률곡선에서 2년물만 뽑는다. 연도별 엔드포인트다. */
async function fetchUst2y(years: number[]): Promise<Row[]> {
  const rows: Row[] = [];
  for (const year of years) {
    const url =
      "https://home.treasury.gov/resource-center/data-chart-center/interest-rates/" +
      `daily-treasury-rates.csv/${year}/all?type=daily_treasury_yield_curve` +
      `&field_tdr_date_value=${year}&page&_format=csv`;
    const text = await fetchText(url, `UST ${year}`);
    const lines = text.trim().split(/\r?\n/);
    const header = splitCsvLine(lines[0]);
    const dateIndex = header.indexOf("Date");
    const yieldIndex = header.indexOf("2 Yr");
    if (dateIndex < 0 || yieldIndex < 0) {
      console.warn(`  ⚠ ${year}: '2 Yr' 열을 찾지 못해 건너뜁니다.`);
      continue;
    }
    for (const line of lines.slice(1)) {
      const cells = splitCsvLine(line);
      const date = usDate(cells[dateIndex] ?? "");
      const value = Number(cells[yieldIndex]);
      if (!date || !Number.isFinite(value)) continue;
      rows.push({
        seriesId: "UST2Y",
        observedOn: date,
        value,
        sourceId: "US_TREASURY",
        unit: "percent",
      });
    }
  }
  return rows;
}

async function fetchVix(from: string): Promise<Row[]> {
  const text = await fetchText(
    "https://cdn.cboe.com/api/global/us_indices/daily_prices/VIX_History.csv",
    "CBOE VIX",
  );
  const lines = text.trim().split(/\r?\n/);
  const header = splitCsvLine(lines[0]);
  const dateIndex = header.indexOf("DATE");
  const closeIndex = header.indexOf("CLOSE");
  const rows: Row[] = [];
  for (const line of lines.slice(1)) {
    const cells = splitCsvLine(line);
    const date = usDate(cells[dateIndex] ?? "");
    const value = Number(cells[closeIndex]);
    // 1990년부터 있는 파일이라 우리 환율 구간만 남긴다.
    if (!date || date < from || !Number.isFinite(value)) continue;
    rows.push({
      seriesId: "VIX",
      observedOn: date,
      value,
      sourceId: "CBOE",
      unit: "index",
    });
  }
  return rows;
}

async function upsert(rows: Row[]): Promise<number> {
  if (!rows.length) return 0;
  const sql = getSql();
  let written = 0;
  // 배치로 나눠 넣는다. 한 번에 수천 행을 파라미터로 밀면 드라이버가 막힌다.
  for (let index = 0; index < rows.length; index += 500) {
    const batch = rows.slice(index, index + 500);
    await sql`
      INSERT INTO market_series ${sql(
        batch.map((row) => ({
          series_id: row.seriesId,
          observed_on: row.observedOn,
          value: row.value,
          source_id: row.sourceId,
          unit: row.unit,
        })),
      )}
      ON CONFLICT (series_id, observed_on) DO UPDATE
        SET value = EXCLUDED.value, fetched_at = now()`;
    written += batch.length;
  }
  return written;
}

async function main(): Promise<number> {
  if (!dbConfigured()) {
    console.error("DATABASE_URL 이 없습니다.");
    return 1;
  }
  const sql = getSql();

  // 환율 시계열과 같은 구간만 채운다. 짝이 없는 공변량은 쓸 데가 없다.
  const [range] = await sql<{ from: string | null }[]>`
    SELECT to_char(min(observed_on), 'YYYY-MM-DD') AS from
      FROM fx_rates WHERE kind = 'daily' AND observed_on IS NOT NULL`;
  const from = range?.from ?? "2023-01-01";
  const years = Array.from(
    { length: new Date().getUTCFullYear() - Number(from.slice(0, 4)) + 1 },
    (_, index) => Number(from.slice(0, 4)) + index,
  );
  console.log(`\n▸ 대상 구간  ${from} ~ (환율 시계열 기준) · 연도 ${years.join(", ")}`);

  for (const [label, loader] of [
    ["UST2Y (미국 재무부 2년물)", () => fetchUst2y(years)],
    ["VIX (CBOE 변동성지수)", () => fetchVix(from)],
  ] as const) {
    try {
      const rows = await loader();
      const written = await upsert(rows.filter((row) => row.observedOn >= from));
      const latest = rows.at(-1);
      console.log(
        `  ✓ ${label.padEnd(24)} ${String(written).padStart(5)}행` +
          (latest ? `  최신 ${latest.observedOn} = ${latest.value}` : ""),
      );
    } catch (error) {
      // 한 소스가 죽어도 나머지는 넣는다. 실패는 감추지 않는다.
      console.log(
        `  ✗ ${label.padEnd(24)} 실패 — ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  const summary = await sql<{ series_id: string; n: string; last: string }[]>`
    SELECT series_id, count(*)::text AS n, to_char(max(observed_on),'YYYY-MM-DD') AS last
    FROM market_series GROUP BY series_id ORDER BY series_id`;
  console.log("\n▸ 적재 현황");
  for (const row of summary) {
    console.log(`  ${row.series_id.padEnd(8)} ${row.n.padStart(5)}행  최신 ${row.last}`);
  }
  console.log(
    "\n  아직 없는 것: DXY(ICE 독점 지수) · USD/CNH(무료 공식 소스 없음).\n" +
      "  0 으로 채우지 않는다 — 모델이 빈 열을 학습 신호로 쓴다.\n",
  );
  await sql.end();
  return 0;
}

main()
  .then((code) => process.exit(code))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
