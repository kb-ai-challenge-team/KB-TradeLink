/**
 * 영속성 검증 — "재시작하면 사라지는가"에 답한다.
 *
 * 원래 repository 는 globalThis 의 Map 이 전부였다. 이 스크립트가 하는 일은
 * 하네스를 실제로 한 번 돌린 뒤 **프로세스 재시작을 흉내내고**(메모리 인덱스 폐기)
 * 다시 읽어 같은 것이 나오는지 보는 것이다.
 *
 * 메모리 구현이었다면 2단계에서 전부 0 이 나온다.
 *
 * 실행: pnpm run tradegraph:persist-check
 */
import { demoScenarios } from "@/lib/tradegraph/demo-fixtures";
import {
  graphState,
  listSignals,
  getDealContext,
  getForecast,
  resetGraphStateForTests,
} from "@/lib/tradegraph/repository";
import { ingestDemoScenario, assertDemoScenario } from "@/lib/tradegraph/service";
import { storeEnabled } from "@/lib/tradegraph/store";

function line(label: string, value: unknown): void {
  console.log(`  ${label.padEnd(26)} ${String(value)}`);
}

async function snapshot() {
  const state = await graphState();
  return {
    events: state.events.size,
    evidence: state.evidence.size,
    artifacts: state.artifacts.size,
    proposals: state.proposals.size,
    committed: state.committedIdempotencyKeys.size,
    runs: state.runs.size,
    forecasts: state.forecasts.size,
    signals: state.signals.size,
    dealContexts: state.dealContexts.size,
  };
}

async function main(): Promise<number> {
  console.log("\n▸ 저장 백엔드");
  line("storeEnabled", storeEnabled());
  if (!storeEnabled()) {
    console.error(
      "\n  ✗ DATABASE_URL 이 없어 메모리로 동작합니다. 이 검증은 의미가 없습니다.",
    );
    return 1;
  }

  const scenario = assertDemoScenario(demoScenarios[0].id);
  console.log(`\n▸ 하네스 1회 실행 (시나리오 ${scenario})`);
  const result = await ingestDemoScenario(scenario);
  const eventId = result.analysis?.event.eventId ?? null;
  line("run status", result.run.status);
  line("eventId", eventId ?? "(커밋 없음)");

  const before = await snapshot();
  console.log("\n▸ 실행 직후 (메모리 인덱스)");
  for (const [key, value] of Object.entries(before)) line(key, value);

  // ── 프로세스 재시작 흉내 ──────────────────────────────────────────────
  // 메모리 인덱스를 통째로 버린다. 다음 graphState() 는 Base Graph 파일 +
  // Postgres 에서 처음부터 다시 만든다.
  resetGraphStateForTests();
  console.log("\n▸ 재시작 흉내 — 메모리 인덱스 폐기 후 재적재");

  const after = await snapshot();
  for (const [key, value] of Object.entries(after)) line(key, value);

  console.log("\n▸ 판정");
  const checks: Array<[string, boolean, string]> = [];

  // Base Graph 는 파일에서 다시 오므로 항상 같아야 한다.
  checks.push([
    "Base Graph 재적재",
    after.events >= 57 && after.evidence >= 41,
    `events ${after.events} · evidence ${after.evidence}`,
  ]);

  // 런타임 증분이 살아남았는가 — 이게 이번 작업의 핵심이다.
  for (const key of ["artifacts", "proposals", "runs", "forecasts", "signals"] as const) {
    checks.push([
      `${key} 생존`,
      after[key] >= before[key] && before[key] > 0,
      `${before[key]} → ${after[key]}`,
    ]);
  }

  if (eventId) {
    const forecast = await getForecast(eventId);
    checks.push([
      "예측분포 재조회",
      Boolean(forecast?.distributionId),
      forecast?.distributionId ?? "없음",
    ]);
  }

  const signals = await listSignals();
  checks.push(["시그널 재조회", signals.length > 0, `${signals.length}건`]);

  // 거래 컨텍스트는 메모리 인덱스에서 거래 id 를 뽑아 DB 왕복을 확인한다.
  const dealId = [...(await graphState()).dealContexts.keys()][0];
  if (dealId) {
    const context = await getDealContext(dealId);
    checks.push([
      "거래 컨텍스트 재조회",
      Boolean(context),
      context ? `${dealId} · ${context.assessment.status}` : "없음",
    ]);
  }

  let failed = 0;
  for (const [label, ok, detail] of checks) {
    console.log(`  ${ok ? "✓" : "✗"} ${label.padEnd(24)} ${detail}`);
    if (!ok) failed += 1;
  }

  console.log(
    failed === 0
      ? "\n✓ 재시작 후에도 런타임 원장이 유지됩니다.\n"
      : `\n✗ ${failed}건 실패 — 영속화되지 않은 경로가 있습니다.\n`,
  );
  return failed === 0 ? 0 : 1;
}

main()
  .then((code) => process.exit(code))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
