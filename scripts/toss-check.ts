/**
 * 토스증권 Open API 연결 점검. `pnpm run toss:check`
 *
 * DATA_MODE 와 무관하게 실호출한다 (연결 확인이 목적이므로).
 * 실패 시 원인별 조치를 출력한다 — 특히 403(IP allowlist)이 가장 흔하다.
 */
import { closeDb } from "../lib/db/index";
import { env, tossConfigured } from "../lib/env";
import { fetchExchangeRate, getAccessToken, TossApiError } from "../lib/sources/toss/client";

function line(label: string, value: string) {
  console.log(`  ${label.padEnd(20)} ${value}`);
}

function mask(v: string) {
  return v ? `${v.slice(0, 14)}…(${v.length}자)` : "(없음)";
}

async function publicIp(): Promise<string> {
  try {
    const res = await fetch("https://api.ipify.org?format=json", {
      signal: AbortSignal.timeout(5000),
    });
    return ((await res.json()) as { ip: string }).ip;
  } catch {
    return "(확인 실패)";
  }
}

async function main() {
  console.log("\n▸ 설정");
  line("base url", env.toss.baseUrl);
  line("client_id", mask(env.toss.clientId));
  line("client_secret", mask(env.toss.clientSecret));
  line("이 호스트 공인 IP", await publicIp());

  if (!tossConfigured()) {
    console.log("\n  TOSS_CLIENT_ID / TOSS_CLIENT_SECRET 를 .env 에 채우세요.\n");
    process.exitCode = 1;
    return;
  }

  console.log("\n▸ OAuth");
  let token: string;
  try {
    const started = Date.now();
    token = await getAccessToken(true); // 점검이므로 강제 재발급
    line("토큰 발급", `성공 (${Date.now() - started}ms)`);
    line("토큰", mask(token));
  } catch (error) {
    if (error instanceof TossApiError) {
      line("토큰 발급", `실패 — ${error.status} ${error.code}`);
      console.log(`\n  ${error.hint}`);
      if (error.requestId) console.log(`  requestId: ${error.requestId}`);
      console.log("");
    } else {
      line("토큰 발급", `실패 — ${error instanceof Error ? error.message : error}`);
    }
    process.exitCode = 1;
    return;
  }

  console.log("\n▸ 환율 조회 (USD → KRW)");
  try {
    const started = Date.now();
    const r = await fetchExchangeRate();
    line("응답", `성공 (${Date.now() - started}ms)`);
    line("적용 환율", `${Number(r.rate).toLocaleString("ko-KR")} KRW/USD`);
    line("매매기준율", `${Number(r.midRate).toLocaleString("ko-KR")}`);
    line("스프레드", r.basisPoint);
    line("변동", r.rateChangeType);
    line("유효구간", `${r.validFrom} ~ ${r.validUntil}`);
  } catch (error) {
    if (error instanceof TossApiError) {
      line("응답", `실패 — ${error.status} ${error.code}`);
      console.log(`\n  ${error.hint}\n`);
    } else {
      line("응답", `실패 — ${error instanceof Error ? error.message : error}`);
    }
    process.exitCode = 1;
    return;
  }

  console.log("\n▸ 과거 시점 조회 (백필 경로 확인)");
  try {
    const past = new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString();
    const r = await fetchExchangeRate({ dateTime: past });
    line(past.slice(0, 10), `${Number(r.rate).toLocaleString("ko-KR")} KRW/USD`);
    console.log("\n✓ 백필 가능 — 부트스트랩 시뮬레이션 입력 확보 경로 확인\n");
  } catch (error) {
    const msg = error instanceof TossApiError ? `${error.status} ${error.code}` : String(error);
    line("결과", `실패 — ${msg}`);
    console.log("\n  현재가 조회는 되므로 spot 폴링은 가능합니다.");
    console.log("  과거 시계열은 fixture(usdkrw_daily.csv)로 대체합니다.\n");
  }
}

main()
  .catch((error) => {
    console.error("\n✗ 점검 실패\n", error);
    process.exitCode = 1;
  })
  .finally(() => closeDb());
