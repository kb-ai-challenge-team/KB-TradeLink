import type { DealTwin } from "@/lib/models/deal-twin";
import type { DailySeries, SpotRate } from "@/lib/sources/fx";
import { fixtureUsdKrwSeries } from "@/lib/tradegraph/event-study";

type DemoRuntimeMode = "demo" | "test" | "live" | "mixed";

const DEMO_AS_OF = "2026-07-30T00:00:00.000Z";
const DEMO_DUE_DATE = "2026-10-28";

interface DemoDealDefinition {
  direction: "export" | "import";
  companyName: string;
  counterpartyCountry: string;
  counterpartyName: string;
}

const DEMO_DEALS = {
  "DEMO-EXPORT-USDKRW": {
    direction: "export",
    companyName: "TradeGraph 수출기업 (DEMO)",
    counterpartyCountry: "US",
    counterpartyName: "US Demo Buyer",
  },
  "DEMO-IMPORT-USDKRW": {
    direction: "import",
    companyName: "TradeGraph 수입기업 (DEMO)",
    counterpartyCountry: "US",
    counterpartyName: "US Demo Supplier",
  },
} satisfies Record<string, DemoDealDefinition>;

export type TradeGraphDemoDealId = keyof typeof DEMO_DEALS;

export const TRADEGRAPH_DEMO_HEDGE_NOTICE =
  "DEMO FIXTURE: 거래·현금흐름·USD/KRW 시계열은 파이프라인 검증용 합성 데이터입니다. 네 가지 대안은 비교 시뮬레이션이며 자동 추천·승인·체결이 아닙니다.";

export function isTradeGraphDemoDealId(dealId: string): dealId is TradeGraphDemoDealId {
  return Object.hasOwn(DEMO_DEALS, dealId);
}

function buildDemoTwin(dealId: TradeGraphDemoDealId): DealTwin {
  const definition = DEMO_DEALS[dealId];
  const receivable = definition.direction === "export";
  const counterpartyCountry = definition.counterpartyCountry;
  const evidenceId = `EVD-${dealId}-SCHEDULE`;

  return {
    identity: {
      dealId,
      companyId: `CO-${dealId}`,
      companyName: definition.companyName,
      companySize: "small",
      direction: definition.direction,
      productDesc: "TradeGraph Live 환위험 연결 데모",
      originCountry: receivable ? "KR" : counterpartyCountry,
      destinationCountry: receivable ? counterpartyCountry : "KR",
      counterpartyName: definition.counterpartyName,
      counterpartyCountry,
    },
    commercial: {
      contractAmount: { amount: 250_000, currency: "USD" },
      paymentMethod: receivable ? "LC_USANCE" : "OA",
      contractDate: "2026-07-30",
      expectedPaymentDate: DEMO_DUE_DATE,
      tenorDays: 90,
      evidenceIds: [evidenceId],
    },
    documents: [],
    cashflows: receivable
      ? [
          {
            cashflowId: `CF-RECEIVABLE-${dealId}`,
            direction: "receivable",
            amount: { amount: 250_000, currency: "USD" },
            dueDate: DEMO_DUE_DATE,
            probability: 0.86,
            source: "deal",
            naturalHedgeRef: `CF-PAYABLE-${dealId}`,
            evidenceIds: [evidenceId],
          },
          {
            cashflowId: `CF-PAYABLE-${dealId}`,
            direction: "payable",
            amount: { amount: 45_000, currency: "USD" },
            dueDate: "2026-10-14",
            probability: 1,
            source: "user_input",
            naturalHedgeRef: `CF-RECEIVABLE-${dealId}`,
            evidenceIds: [evidenceId],
          },
        ]
      : [
          {
            cashflowId: `CF-PAYABLE-${dealId}`,
            direction: "payable",
            amount: { amount: 170_000, currency: "USD" },
            dueDate: DEMO_DUE_DATE,
            probability: 1,
            source: "deal",
            naturalHedgeRef: null,
            evidenceIds: [evidenceId],
          },
        ],
    risk: null,
    hedge: null,
    candidates: [],
    discrepancies: [],
    timeline: [],
    tradeGraph: null,
    governance: {
      createdAt: DEMO_AS_OF,
      updatedAt: DEMO_AS_OF,
      state: "ANALYZE",
      haltedReason: null,
      sources: [
        {
          sourceId: "TRADEGRAPH_DEMO_FIXTURE",
          asOf: DEMO_AS_OF,
          fetchedAt: DEMO_AS_OF,
          unit: "USD",
          basis: "synthetic-demo",
          qualityFlag: "missing",
          license: "internal",
        },
      ],
      approvals: [],
      audit: [
        {
          eventId: `AE-${dealId}-FIXTURE`,
          at: DEMO_AS_OF,
          actor: "system",
          action: "tradegraph.demo_fixture.materialize",
          toolCalls: [],
        },
      ],
      modelVersions: { demoFixture: "tradegraph-demo-deal-v1" },
      disclaimer:
        "공모전용 합성 데모 — 실제 상품 적격성·가격·승인·거래는 KB국민은행 및 관계기관의 최종 확인 대상",
    },
  };
}

/**
 * DB 없는 발표 환경만을 위한 DealTwin. live/mixed에서는 같은 DEMO-* ID도 절대
 * materialize하지 않아 운영의 404/DB 오류 의미를 바꾸지 않는다.
 */
export function resolveTradeGraphDemoTwin(
  dealId: string,
  runtimeMode: DemoRuntimeMode,
): DealTwin | null {
  if ((runtimeMode !== "demo" && runtimeMode !== "test") || !isTradeGraphDemoDealId(dealId)) {
    return null;
  }
  return structuredClone(buildDemoTwin(dealId));
}

/** DB-free Hedge Lab도 실제 analyzeHedge 계산기를 사용하되 입력 시계열만 명시적 fixture로 주입한다. */
export function tradeGraphDemoHedgeMarketData(): { spot: SpotRate; series: DailySeries } {
  const points = fixtureUsdKrwSeries().filter((point) => point.date <= DEMO_AS_OF.slice(0, 10));
  const dates = points.map((point) => point.date);
  const rates = points.map((point) => point.rate);
  const logReturns = rates.slice(1).map((rate, index) => Math.log(rate / rates[index]));
  const last = points.at(-1);
  if (!last) throw new Error("TradeGraph demo USD/KRW fixture가 비어 있습니다.");

  const provenance = {
    sourceId: "TRADEGRAPH_SYNTHETIC_USDKRW_FIXTURE",
    asOf: `${last.date}T00:00:00.000Z`,
    fetchedAt: DEMO_AS_OF,
    unit: "KRW/USD",
    basis: "synthetic-demo-series",
    qualityFlag: "missing" as const,
    license: "internal" as const,
  };

  return {
    spot: {
      pair: "USDKRW",
      rate: last.rate,
      midRate: last.rate,
      provenance,
    },
    series: { dates, rates, logReturns, provenance },
  };
}
