/**
 * 최소 입력 → DealTwin 초안.
 *
 * 이 함수가 파이프라인의 시작점이다. 이전에는 `defaultDeal` 상수가 그 자리에 있었고
 * 사용자가 무엇을 입력하든 계산에 닿지 않았다.
 *
 * 원칙
 *  · 입력하지 않은 값은 만들지 않는다. undefined 로 두고 하위 모듈이 abstain 한다.
 *  · 모든 필드에 출처(USER_INPUT)를 붙인다. 나중에 문서에서 추출한 값과 충돌하면
 *    어느 쪽이 원본인지 근거 드로어에서 구분할 수 있어야 한다.
 *  · 국가는 ISO alpha-2 로 정규화한다. 한국어/영문/코드 어느 쪽으로 들어와도 같다.
 */
import { randomUUID } from "node:crypto";

import {
  DISCLAIMER,
  type CashFlow,
  type DealTwin,
  type Direction,
  type PaymentMethod,
  type Provenance,
} from "@/lib/models/deal-twin";
import { resolveCountryInput } from "@/lib/reference/countries";
import { SETTLEMENT_PROFILE } from "@/lib/quant/exposure";

export interface DealIntake {
  companyName: string;
  companySize?: "small" | "medium" | "large";
  direction: Direction;
  /** 한국어·영문 국가명 또는 ISO alpha-2 */
  counterpartyCountry: string;
  counterpartyName?: string;
  currency: string;
  amount: number;
  paymentMethod?: PaymentMethod;
  latestShipmentDate?: string; // YYYY-MM-DD
  expectedPaymentDate?: string;
  contractDate?: string;
  lcExpiryDate?: string;
  incoterms?: string;
  hsCode?: string;
  productDesc?: string;
  /** 같은 통화의 반대방향 흐름 — 자연헤지 상계 대상 */
  offsettingFlows?: { amount: number; dueDate: string; note?: string }[];
}

export interface IntakeIssue {
  field: string;
  message: string;
  severity: "error" | "warning";
}

export interface IntakeResult {
  twin: DealTwin;
  issues: IntakeIssue[];
}

const CURRENCY_RE = /^[A-Z]{3}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function userProvenance(now: Date): Provenance {
  const at = now.toISOString();
  return {
    sourceId: "USER_INPUT",
    asOf: at,
    fetchedAt: at,
    qualityFlag: "ok",
    license: "internal",
  };
}

export function buildDealId(now: Date): string {
  const stamp = now.toISOString().slice(2, 10).replace(/-/g, "");
  return `TP-${stamp}-${randomUUID().slice(0, 6).toUpperCase()}`;
}

/**
 * 유전스 일수를 결제방식과 날짜에서 도출한다.
 * 입력으로 받지 않는 이유: 사용자가 결제일과 유전스를 따로 넣으면 두 값이 어긋난다.
 */
function deriveTenorDays(intake: DealIntake): number | undefined {
  if (!intake.latestShipmentDate || !intake.expectedPaymentDate) return undefined;
  const ship = new Date(intake.latestShipmentDate).getTime();
  const pay = new Date(intake.expectedPaymentDate).getTime();
  if (!Number.isFinite(ship) || !Number.isFinite(pay)) return undefined;
  const days = Math.round((pay - ship) / 86_400_000);
  return days >= 0 ? days : undefined;
}

export function buildTwinFromIntake(intake: DealIntake, now = new Date()): IntakeResult {
  const issues: IntakeIssue[] = [];
  const prov = userProvenance(now);
  const dealId = buildDealId(now);

  // --- 정규화 ---------------------------------------------------------------
  const currency = intake.currency?.trim().toUpperCase() ?? "";
  if (!CURRENCY_RE.test(currency)) {
    issues.push({ field: "currency", message: "통화는 ISO 4217 3자리여야 합니다.", severity: "error" });
  }

  const iso = resolveCountryInput(intake.counterpartyCountry ?? "");
  if (!iso) {
    issues.push({
      field: "counterpartyCountry",
      message: `국가를 ISO 코드로 해석하지 못했습니다: "${intake.counterpartyCountry}". 국가 위험 축이 보류됩니다.`,
      severity: "warning",
    });
  }

  if (!Number.isFinite(intake.amount) || intake.amount <= 0) {
    issues.push({ field: "amount", message: "거래금액은 0보다 커야 합니다.", severity: "error" });
  }

  for (const [field, value] of Object.entries({
    latestShipmentDate: intake.latestShipmentDate,
    expectedPaymentDate: intake.expectedPaymentDate,
    contractDate: intake.contractDate,
    lcExpiryDate: intake.lcExpiryDate,
  })) {
    if (value && !DATE_RE.test(value)) {
      issues.push({ field, message: `날짜 형식이 YYYY-MM-DD 가 아닙니다: ${value}`, severity: "error" });
    }
  }

  if (intake.latestShipmentDate && intake.expectedPaymentDate) {
    if (intake.expectedPaymentDate < intake.latestShipmentDate) {
      issues.push({
        field: "expectedPaymentDate",
        message: "결제예정일이 선적일보다 빠릅니다. 선수금 구조가 아니라면 확인이 필요합니다.",
        severity: "warning",
      });
    }
  }

  if (intake.hsCode && !/^\d{6,10}$/.test(intake.hsCode)) {
    issues.push({ field: "hsCode", message: "HS 코드는 6~10자리 숫자여야 합니다.", severity: "warning" });
  }

  // --- 캐시플로 -------------------------------------------------------------
  // 결제방식별 이행확률은 SETTLEMENT_PROFILE 이 소유한다(단일 진실 원천).
  const profile = intake.paymentMethod ? SETTLEMENT_PROFILE[intake.paymentMethod] : undefined;
  const cashflows: CashFlow[] = [];

  if (intake.expectedPaymentDate && Number.isFinite(intake.amount)) {
    cashflows.push({
      cashflowId: `CF-MAIN-${dealId}`,
      direction: intake.direction === "export" ? "receivable" : "payable",
      amount: { amount: intake.amount, currency },
      dueDate: intake.expectedPaymentDate,
      probability: profile?.probability ?? 0.9,
      source: "deal",
      naturalHedgeRef: null,
      evidenceIds: ["DEAL-INTAKE"],
    });
  }

  for (const [i, flow] of (intake.offsettingFlows ?? []).entries()) {
    if (!Number.isFinite(flow.amount) || flow.amount <= 0 || !DATE_RE.test(flow.dueDate)) {
      issues.push({
        field: `offsettingFlows[${i}]`,
        message: "상계 흐름의 금액 또는 만기일이 올바르지 않아 제외했습니다.",
        severity: "warning",
      });
      continue;
    }
    cashflows.push({
      cashflowId: `CF-OFFSET-${i + 1}-${dealId}`,
      direction: intake.direction === "export" ? "payable" : "receivable",
      amount: { amount: flow.amount, currency },
      dueDate: flow.dueDate,
      // 사용자가 직접 넣은 흐름은 계약 근거가 약하다. 확률을 낮게 잡는다.
      probability: 0.85,
      source: "user_input",
      naturalHedgeRef: null,
      evidenceIds: ["DEAL-INTAKE"],
    });
  }

  if (cashflows.length === 0) {
    issues.push({
      field: "expectedPaymentDate",
      message: "결제예정일이 없어 캐시플로를 만들 수 없습니다. 헤지 분석이 보류됩니다.",
      severity: "warning",
    });
  }

  // --- Twin ----------------------------------------------------------------
  const at = now.toISOString();
  const twin: DealTwin = {
    identity: {
      dealId,
      companyId: `CO-${dealId}`,
      companyName: intake.companyName?.trim() || "미입력",
      companySize: intake.companySize ?? "small",
      direction: intake.direction,
      productDesc: intake.productDesc?.trim() || undefined,
      hsCode: intake.hsCode?.trim() || undefined,
      // 수출이면 출발지가 한국, 수입이면 목적지가 한국이다.
      originCountry: intake.direction === "export" ? "KR" : (iso ?? ""),
      destinationCountry: intake.direction === "export" ? (iso ?? "") : "KR",
      counterpartyName: intake.counterpartyName?.trim() || undefined,
      counterpartyCountry: iso ?? undefined,
    },
    commercial: {
      contractAmount: { amount: intake.amount, currency },
      incoterms: intake.incoterms?.trim() || undefined,
      paymentMethod: intake.paymentMethod,
      contractDate: intake.contractDate,
      latestShipmentDate: intake.latestShipmentDate,
      lcExpiryDate: intake.lcExpiryDate,
      expectedPaymentDate: intake.expectedPaymentDate,
      tenorDays: deriveTenorDays(intake),
      evidenceIds: ["DEAL-INTAKE"],
    },
    documents: [],
    cashflows,
    risk: null,
    hedge: null,
    candidates: [],
    discrepancies: [],
    timeline: [],
    governance: {
      createdAt: at,
      updatedAt: at,
      state: "INTAKE",
      haltedReason: null,
      sources: [prov],
      approvals: [],
      audit: [
        {
          eventId: `AE-${randomUUID().slice(0, 8)}`,
          at,
          actor: "user",
          action: "deal.create",
          toolCalls: [],
        },
      ],
      modelVersions: {},
      disclaimer: DISCLAIMER,
    },
  };

  return { twin, issues };
}
