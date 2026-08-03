/**
 * 과거 일별 환율 백필. `pnpm run fx:backfill [from] [to]`
 *
 * 기본 범위는 .env 의 FX_BACKFILL_FROM / FX_BACKFILL_TO.
 * 3 req/sec 제한 때문에 3년치면 약 4~5분 걸린다.
 * 중단해도 이미 적재된 날짜는 건너뛰므로 그대로 재실행하면 이어서 진행한다.
 */
import { closeDb } from "../lib/db/index";
import { backfillDaily } from "../lib/jobs/fx";
import { getDailySeries } from "../lib/sources/fx";
import { TossApiError } from "../lib/sources/toss/client";

function parseDate(value: string | undefined, fallback: string): Date {
  const raw = value ?? fallback;
  const d = new Date(`${raw}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) throw new Error(`날짜 형식 오류: ${raw}`);
  return d;
}

async function main() {
  const from = parseDate(process.argv[2] ?? process.env.FX_BACKFILL_FROM, "2023-08-01");
  const to = parseDate(process.argv[3] ?? process.env.FX_BACKFILL_TO, "2026-07-31");

  console.log(
    `\n▸ 백필 ${from.toISOString().slice(0, 10)} ~ ${to.toISOString().slice(0, 10)}\n`,
  );

  const started = Date.now();
  let lastLogged = 0;

  try {
    const summary = await backfillDaily(from, to, (p, done, total) => {
      // 25건마다 한 줄 (로그 폭주 방지)
      if (done - lastLogged >= 25 || done === total) {
        lastLogged = done;
        const pct = ((done / total) * 100).toFixed(0).padStart(3);
        const elapsed = ((Date.now() - started) / 1000).toFixed(0);
        const rate = p.rate ? `${p.rate.toLocaleString("ko-KR")}` : p.status;
        console.log(`  ${pct}%  ${done}/${total}  ${p.date}  ${rate}  (${elapsed}s)`);
      }
      if (p.status === "failed") console.log(`  ⚠ ${p.date} 실패 — ${p.error}`);
    });

    console.log(
      `\n  요청 ${summary.requested} · 적재 ${summary.inserted} · ` +
        `기존 ${summary.skipped} · 실패 ${summary.failed}`,
    );
  } catch (error) {
    if (error instanceof TossApiError) {
      console.error(`\n✗ 중단 — ${error.status} ${error.code}\n  ${error.hint}\n`);
    } else {
      console.error("\n✗ 중단 —", error instanceof Error ? error.message : error);
    }
    process.exitCode = 1;
  }

  const series = await getDailySeries();
  console.log(`\n▸ 시계열 확보`);
  console.log(`  관측치        ${series.rates.length}건`);
  console.log(`  로그수익률     ${series.logReturns.length}건`);
  if (series.rates.length) {
    const mean = series.logReturns.reduce((a, b) => a + b, 0) / series.logReturns.length;
    const sd = Math.sqrt(
      series.logReturns.reduce((a, b) => a + (b - mean) ** 2, 0) /
        Math.max(1, series.logReturns.length - 1),
    );
    console.log(`  기간          ${series.dates[0]} ~ ${series.dates.at(-1)}`);
    console.log(`  연율 변동성    ${(sd * Math.sqrt(252) * 100).toFixed(2)}%`);
    console.log(`  품질          ${series.provenance.qualityFlag}`);
  }
  console.log(
    series.rates.length >= 250
      ? "\n✓ 부트스트랩 시뮬레이션 입력 준비 완료\n"
      : "\n⚠ 관측치 250건 미만 — 시뮬레이션 신뢰도가 낮습니다\n",
  );
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => closeDb());
