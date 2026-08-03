/**
 * 리콜 눈검사. `pnpm run recall:check`
 *
 * 대표 거래 3건에 대해 무엇이 리콜되는지 출력한다.
 * 자동 판정이 아니라 사람이 보고 "이게 빠지면 안 되는데"를 발견하는 용도다.
 */
import { closeDb } from "../lib/db/index";
import { recallProducts } from "../lib/rag/recall";
import type { DealFacts } from "../lib/rules/eligibility";

const CASES: { label: string; facts: DealFacts }[] = [
  {
    label: "수출 · 선적 후 · USD · 자금공백 60일",
    facts: {
      direction: "export", currency: "USD", amount: 500_000, tenorDays: 90,
      paymentMethod: "LC_USANCE", destinationCountry: "VN", companySize: "small",
      expectedPaymentDate: "2026-11-01", netExposureUsd: 500_000, stage: "post_shipment",
      documentTypes: ["BILL_OF_LADING"], criticalDiscrepancyCount: 0, fundingGapDays: 60,
    },
  },
  {
    label: "수출 · 선적 전 · 중소기업",
    facts: {
      direction: "export", currency: "USD", amount: 300_000, tenorDays: 60,
      paymentMethod: "LC_SIGHT", destinationCountry: "CN", companySize: "small",
      expectedPaymentDate: "2026-10-01", netExposureUsd: 300_000, stage: "pre_shipment",
      documentTypes: [], criticalDiscrepancyCount: 0, fundingGapDays: 0,
    },
  },
  {
    label: "수입 · KRW 결제 · 환노출 없음",
    facts: {
      direction: "import", currency: "KRW", amount: 200_000_000, tenorDays: 30,
      paymentMethod: "TT", destinationCountry: "JP", companySize: "medium",
      expectedPaymentDate: "2026-09-15", netExposureUsd: 0, stage: "import",
      documentTypes: [], criticalDiscrepancyCount: 0, fundingGapDays: 0,
    },
  },
];

async function main() {
  for (const { label, facts } of CASES) {
    const result = await recallProducts(facts, { k: 8, perCategory: 3 });
    console.log(`\n▸ ${label}`);
    console.log(`  질의: ${result.query}`);
    if (result.textOnly) console.log("  ⚠ 임베딩 없이 전문 검색만 실행됨");
    console.log("");
    result.products.forEach((p, i) => {
      console.log(
        `  ${String(i + 1).padStart(2)}. [${p.matchedBy.padEnd(6)}] ${p.category.padEnd(14)} ${p.productName}`,
      );
    });
    if (result.products.length === 0) console.log("  (결과 없음)");
  }
  console.log("");
}

main()
  .catch((error) => {
    console.error("\n✗ 리콜 확인 실패\n", error);
    process.exitCode = 1;
  })
  .finally(() => closeDb());
