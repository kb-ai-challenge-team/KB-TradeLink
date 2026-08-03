/** 현재 환율 1건 적재. `pnpm run fx:poll` (운영에서는 5분 cron) */
import { closeDb } from "../lib/db/index";
import { pollSpot } from "../lib/jobs/fx";
import { getFxCoverage, getSpot } from "../lib/sources/fx";
import { TossApiError } from "../lib/sources/toss/client";

async function main() {
  try {
    const result = await pollSpot();
    console.log(
      `✓ ${result.rate.toLocaleString("ko-KR")} KRW/USD  (기준 ${result.validFrom})`,
    );
  } catch (error) {
    if (error instanceof TossApiError) {
      console.error(`✗ ${error.status} ${error.code} — ${error.hint}`);
    } else {
      console.error("✗", error instanceof Error ? error.message : error);
    }
    process.exitCode = 1;
  }

  const [spot, coverage] = await Promise.all([getSpot(), getFxCoverage()]);
  console.log(
    `  앱이 읽는 값: ${spot.rate.toLocaleString("ko-KR")} ` +
      `(${spot.provenance.sourceId}, ${spot.provenance.qualityFlag})`,
  );
  console.log(
    `  적재: spot ${coverage.spotCount}건 · daily ${coverage.dailyCount}건` +
      (coverage.dailyFrom ? ` (${coverage.dailyFrom} ~ ${coverage.dailyTo})` : ""),
  );
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => closeDb());
