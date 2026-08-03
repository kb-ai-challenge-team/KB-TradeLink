import assert from "node:assert/strict";
import test from "node:test";

import { simulateForProduct } from "../lib/sim/adapters.ts";

function facts(overrides = {}) {
  return {
    direction: "export",
    currency: "USD",
    amount: 500_000,
    tenorDays: 180,
    paymentMethod: "LC_SIGHT",
    destinationCountry: "US",
    companySize: "small",
    expectedPaymentDate: "2026-12-01",
    netExposureUsd: 500_000,
    stage: "pre_shipment",
    documentTypes: [],
    criticalDiscrepancyCount: 0,
    fundingGapDays: 0,
    ...overrides,
  };
}

/** 결정적 로그수익률 시계열 (Math.random 금지 — 재현성 검증용) */
function logReturns(n = 300) {
  return Array.from({ length: n }, (_, i) => 0.004 * Math.sin(i * 0.37) + 0.0005 * Math.cos(i));
}

function ctx(overrides = {}) {
  return {
    facts: facts(),
    logReturns: logReturns(),
    spot: 1350,
    horizonDays: 90,
    ...overrides,
  };
}

test("fx_hedge + 정상 입력 → deltaCVaR 이 숫자, unavailable false", () => {
  const out = simulateForProduct({ productId: "P_FX", category: "fx_hedge" }, ctx());
  assert.equal(out.unavailable, false);
  assert.equal(out.unavailableReason, null);
  assert.equal(typeof out.deltaCVaR, "number");
  assert.ok(Number.isFinite(out.deltaCVaR));
  assert.ok(out.assumptions.length > 0);
});

test("fx_hedge → unit 은 KRW, cvarBasis 는 bootstrap", () => {
  const out = simulateForProduct({ productId: "P_FX", category: "fx_hedge" }, ctx());
  assert.equal(out.unit, "KRW");
  assert.equal(out.cvarBasis, "bootstrap");
});

test("fx_hedge + logReturns 없음 → unavailable true, deltaCVaR 은 null (0 아님)", () => {
  const out = simulateForProduct(
    { productId: "P_FX", category: "fx_hedge" },
    ctx({ logReturns: undefined }),
  );
  assert.equal(out.unavailable, true);
  assert.ok(out.unavailableReason && out.unavailableReason.length > 0);
  assert.equal(out.deltaCVaR, null);
  assert.notEqual(out.deltaCVaR, 0);
  assert.equal(out.unit, null);
  assert.equal(out.cvarBasis, null);
});

test("원화 거래 + fx_hedge → unavailable true", () => {
  const out = simulateForProduct(
    { productId: "P_FX", category: "fx_hedge" },
    ctx({ facts: facts({ currency: "KRW", netExposureUsd: 0 }) }),
  );
  assert.equal(out.unavailable, true);
  assert.ok(out.unavailableReason);
  assert.equal(out.unit, null);
  assert.equal(out.cvarBasis, null);
});

test("fx_loan 도 fx_hedge 와 같은 경로를 탄다", () => {
  const out = simulateForProduct({ productId: "P_LOAN", category: "fx_loan" }, ctx());
  assert.equal(out.unavailable, false);
  assert.equal(typeof out.deltaCVaR, "number");
});

test("trade_finance + fundingGapDays 60 → netBenefit 이 숫자, baselineCVaR 은 null", () => {
  const out = simulateForProduct(
    { productId: "P_TF", category: "trade_finance" },
    ctx({ facts: facts({ fundingGapDays: 60 }) }),
  );
  assert.equal(out.unavailable, false);
  assert.equal(out.baselineCVaR, null);
  assert.equal(out.withProductCVaR, null);
  assert.equal(out.deltaCVaR, null);
  assert.equal(typeof out.netBenefit, "number");
  assert.ok(out.netBenefit > 0);
  assert.equal(out.unit, "USD");
  assert.equal(out.cvarBasis, null);
});

test("trade_finance + fundingGapDays 0 → unavailable true", () => {
  const out = simulateForProduct(
    { productId: "P_TF", category: "trade_finance" },
    ctx({ facts: facts({ fundingGapDays: 0 }) }),
  );
  assert.equal(out.unavailable, true);
  assert.equal(out.netBenefit, null);
  assert.equal(out.unit, null);
  assert.equal(out.cvarBasis, null);
});

test("policy_fund → netBenefit 이 숫자, CVaR 은 null", () => {
  const out = simulateForProduct(
    { productId: "P_PF", category: "policy_fund" },
    ctx({ facts: facts({ tenorDays: 365 }) }),
  );
  assert.equal(out.unavailable, false);
  assert.equal(out.baselineCVaR, null);
  assert.equal(out.deltaCVaR, null);
  assert.equal(typeof out.netBenefit, "number");
  assert.ok(out.netBenefit > 0);
  assert.equal(out.unit, "USD");
  assert.equal(out.cvarBasis, null);
});

test("policy_fund + tenorDays 0 → unavailable true", () => {
  const out = simulateForProduct(
    { productId: "P_PF", category: "policy_fund" },
    ctx({ facts: facts({ tenorDays: 0 }) }),
  );
  assert.equal(out.unavailable, true);
  assert.equal(out.netBenefit, null);
  assert.equal(out.unit, null);
  assert.equal(out.cvarBasis, null);
});

test("insurance → deltaCVaR 이 숫자이고 assumptions 에 부보율 가정이 들어 있다", () => {
  const out = simulateForProduct({ productId: "P_INS", category: "insurance" }, ctx());
  assert.equal(out.unavailable, false);
  assert.equal(typeof out.deltaCVaR, "number");
  assert.ok(out.deltaCVaR > 0);
  assert.ok(out.assumptions.some((a) => a.includes("부보율")));
  assert.equal(out.unit, "USD");
  assert.equal(out.cvarBasis, "deterministic_cap");
});

test("guarantee 도 insurance 와 같은 경로를 탄다", () => {
  const out = simulateForProduct({ productId: "P_GRT", category: "guarantee" }, ctx());
  assert.equal(out.unavailable, false);
  assert.equal(typeof out.deltaCVaR, "number");
});

test("insurance + 순노출 0 → unavailable true", () => {
  const out = simulateForProduct(
    { productId: "P_INS", category: "insurance" },
    ctx({ facts: facts({ netExposureUsd: 0 }) }),
  );
  assert.equal(out.unavailable, true);
  assert.equal(out.unit, null);
  assert.equal(out.cvarBasis, null);
});

test("같은 입력을 두 번 돌리면 같은 결과 (재현성)", () => {
  const a = simulateForProduct({ productId: "P_FX", category: "fx_hedge" }, ctx());
  const b = simulateForProduct({ productId: "P_FX", category: "fx_hedge" }, ctx());
  assert.deepEqual(a, b);
});

test("모르는 카테고리 → unavailable: true (죽지 않는다)", () => {
  const out = simulateForProduct({ productId: "P_X", category: "mystery" }, ctx());
  assert.equal(out.unavailable, true);
  assert.ok(out.unavailableReason);
  assert.equal(out.deltaCVaR, null);
  assert.equal(out.netBenefit, null);
  assert.equal(out.unit, null);
  assert.equal(out.cvarBasis, null);
});
