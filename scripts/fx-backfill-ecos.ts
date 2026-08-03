/**
 * 다통화 환율 백필. `pnpm run fx:backfill:ecos [통화...] [--from=YYYY-MM-DD] [--to=YYYY-MM-DD]`
 *
 * 인자가 없으면 `CURRENCIES` 전부(20종)를 적재한다.
 *
 * 기본 통화 5종만 넣으면 나머지 통화의 거래·차트가 조용히 빈 화면이 된다 —
 * 화면과 리스크 엔진이 모두 fx_rates 를 읽으므로, 목록에 있는 통화는 다 채워 둔다.
 * ECOS 호출 1회/통화라 전부 넣어도 20회면 끝난다.
 *
 * 기본 구간은 기존 USDKRW 적재 창과 같은 2023-08-01 ~ 오늘 — 통화 간 변동성을
 * 비교하려면 관측 구간이 같아야 한다.
 *
 * 이미 적재된 날짜는 건너뛴다. USD 는 토스 행이 그대로 남고 빈 날짜만 메워진다.
 */
import { closeDb } from "../lib/db/index";
import { CURRENCIES, fxPair } from "../lib/fx/currencies";
import { backfillEcosDaily } from "../lib/jobs/fx-ecos";
import { getDailySeries } from "../lib/sources/fx";

function todayIso(): string {
  const korea = new Date(Date.now() + 9 * 60 * 60 * 1_000);
  return korea.toISOString().slice(0, 10);
}

function annualVol(logReturns: number[]): number | null {
  if (logReturns.length < 2) return null;
  const mean = logReturns.reduce((a, b) => a + b, 0) / logReturns.length;
  const variance =
    logReturns.reduce((a, b) => a + (b - mean) ** 2, 0) / (logReturns.length - 1);
  return Math.sqrt(variance) * Math.sqrt(252);
}

async function main() {
  const args = process.argv.slice(2);
  const flag = (name: string) =>
    args.find((a) => a.startsWith(`--${name}=`))?.split("=")[1];

  const from = flag("from") ?? process.env.FX_BACKFILL_FROM ?? "2023-08-01";
  const to = flag("to") ?? todayIso();
  const codes = args.filter((a) => !a.startsWith("--")).map((a) => a.toUpperCase());
  const targets = codes.length ? codes : CURRENCIES.map((c) => c.code);

  console.log(`\n▸ ECOS 백필 ${from} ~ ${to}  ·  ${targets.join(" ")}\n`);

  let failed = 0;
  for (const code of targets) {
    const s = await backfillEcosDaily(code, from, to);
    if (s.error) {
      failed += 1;
      console.log(`  ✗ ${code.padEnd(4)} ${s.error}`);
      continue;
    }
    console.log(
      `  ✓ ${s.currency.padEnd(4)} ${s.pair.padEnd(7)} ` +
        `수신 ${String(s.fetched).padStart(4)} · 적재 ${String(s.inserted).padStart(4)} · ` +
        `기존 ${String(s.skipped).padStart(4)}  (${s.from} ~ ${s.to})`,
    );
  }

  console.log(`\n▸ 시계열 확보`);
  for (const code of targets) {
    const series = await getDailySeries(fxPair(code));
    const vol = annualVol(series.logReturns);
    const ready = series.rates.length >= 250 ? "✓" : "⚠";
    console.log(
      `  ${ready} ${code.padEnd(4)} ${String(series.rates.length).padStart(4)}건  ` +
        `${series.dates[0] ?? "-"} ~ ${series.dates.at(-1) ?? "-"}  ` +
        `연율변동성 ${vol === null ? "-" : `${(vol * 100).toFixed(2)}%`}  ` +
        `출처 ${series.provenance.sourceId} · ${series.provenance.qualityFlag}`,
    );
  }

  console.log(
    failed
      ? `\n⚠ ${failed}개 통화 실패\n`
      : "\n✓ 부트스트랩 시뮬레이션 입력 준비 완료\n",
  );
  if (failed) process.exitCode = 1;
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => closeDb());
