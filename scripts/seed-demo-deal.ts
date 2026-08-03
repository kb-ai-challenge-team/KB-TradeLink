/**
 * 시연 거래 시드. `pnpm run seed:demo`
 *
 * ★ 이 스크립트가 `lib/fixtures/demo-deal.ts` 를 대체한다.
 *
 *   이전에는 데모 거래가 코드 상수였고, 모든 모듈이 그 상수를 import 했다.
 *   그래서 사용자가 새 거래를 등록해도 위험·헤지·후보가 바뀌지 않았다.
 *
 *   이제 데모 거래는 **DB 의 한 행**이다. 신규 등록과 코드 경로가 100% 같다 —
 *   같은 intake → 같은 recompute → 같은 저장. 시연용 우회로가 없다.
 *
 * 기본은 베트남 K-뷰티 수출 거래이고, `--sanctioned` 로 하드블록 시연용 거래도 만든다.
 */
import { buildTwinFromIntake, type DealIntake } from "../lib/deal/intake";
import { recomputeTwin } from "../lib/deal/recompute";
import { createDeal, saveDeal } from "../lib/deal/repository";
import { closeDb } from "../lib/db/index";
import { dbConfigured } from "../lib/env";

/** 오늘 기준 상대 날짜 — 시드를 언제 돌려도 기한이 미래로 유지된다 */
function plusDays(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
}

const DEMO: DealIntake = {
  companyName: "케이뷰티랩",
  companySize: "small",
  direction: "export",
  counterpartyCountry: "베트남",
  counterpartyName: "HANOI BEAUTY TRADING JSC",
  currency: "USD",
  amount: 250_000,
  paymentMethod: "LC_USANCE",
  latestShipmentDate: plusDays(50),
  expectedPaymentDate: plusDays(90),
  contractDate: plusDays(-20),
  lcExpiryDate: plusDays(72),
  incoterms: "FOB",
  hsCode: "3304101000",
  productDesc: "베트남 K-뷰티 수출",
  // 같은 통화 지급 — 자연헤지 상계 대상. 만기가 달라 부분 상계로 처리된다.
  offsettingFlows: [{ amount: 80_000, dueDate: plusDays(45), note: "원재료 대금" }],
};

/**
 * 하드블록 시연용. OFAC SDN 에 실제로 등재된 상호를 쓴다.
 * 제재 판정이 임의 문자열 매칭이 아니라 19,175건 명단 조회임을 보여준다.
 */
const SANCTIONED: DealIntake = {
  companyName: "케이뷰티랩",
  companySize: "small",
  direction: "export",
  counterpartyCountry: "쿠바",
  counterpartyName: "AEROCARIBBEAN AIRLINES",
  currency: "USD",
  amount: 120_000,
  paymentMethod: "OA",
  latestShipmentDate: plusDays(30),
  expectedPaymentDate: plusDays(90),
};

async function seed(intake: DealIntake, label: string) {
  const { twin, issues } = buildTwinFromIntake(intake);
  const errors = issues.filter((i) => i.severity === "error");
  if (errors.length > 0) {
    console.error(`✗ ${label} — 입력 오류`, errors);
    return;
  }

  const record = await createDeal(twin);
  const result = await recomputeTwin(record.twin);
  const saved = await saveDeal(result.twin, record.lockToken);

  console.log(`\n▸ ${label}  ${saved.dealId}  [${saved.state}]`);
  for (const w of issues.filter((i) => i.severity === "warning")) {
    console.log(`    ⚠ ${w.field}: ${w.message}`);
  }
  for (const s of result.steps) {
    console.log(`    ${s.ran ? "✓" : "·"} ${s.step.padEnd(11)} ${s.note ?? ""}`);
  }

  const risk = saved.twin.risk;
  if (risk) {
    console.log(
      `    위험 종합 ${risk.overallScore ?? "—"} (${risk.overallLevel}) · ` +
        `판정 ${risk.assessedAxes} / 보류 ${risk.abstainedAxes}`,
    );
    for (const axis of risk.axes) {
      const value = axis.abstained ? `보류 — ${axis.abstainReason}` : `${axis.score} (${axis.level})`;
      console.log(`      ${axis.axis.padEnd(13)} ${value}`);
    }
    for (const block of risk.hardBlocks) {
      console.log(`    ⛔ ${block.message}`);
    }
  }
  console.log(`    /analysis/${saved.dealId}`);
}

async function main() {
  if (!dbConfigured()) {
    console.error("DATABASE_URL 이 없습니다.");
    process.exitCode = 1;
    return;
  }

  await seed(DEMO, "시연 거래 (베트남 수출)");
  if (process.argv.includes("--sanctioned")) {
    await seed(SANCTIONED, "하드블록 시연 (제재 대상 거래처)");
  }
  console.log("");
}

main()
  .catch((error) => {
    console.error("\n✗ 시드 실패\n", error);
    process.exitCode = 1;
  })
  .finally(() => closeDb());
