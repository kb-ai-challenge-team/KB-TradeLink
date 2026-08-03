/**
 * 문서 추출값 → DealTwin 병합.
 *
 * 파이프라인에서 가장 조심해야 하는 지점이다. 문서에서 뽑은 값이 사용자가 입력한
 * 값과 다를 때 **조용히 덮어쓰면 안 된다.** 그 차이 자체가 서비스가 잡아야 할
 * 정보이기 때문이다 (계약금액 250,000 vs 입력 300,000).
 *
 * 규칙 3가지
 *  1. 비어 있던 필드만 채운다.
 *  2. 값이 있는데 다르면 채우지 않고 `Discrepancy` 로 올린다.
 *  3. 추출 신뢰도가 낮은 필드(<임계값)는 아예 채우지 않는다 — 사용자 확인 대상이다.
 */
import { randomUUID } from "node:crypto";

import { env } from "@/lib/env";
import {
  normalizeAmount,
  normalizeCurrency,
  normalizeDate,
  normalizeDays,
} from "@/lib/documents/normalize";
import type {
  DealTwin,
  Discrepancy,
  ExtractedField,
  TradeDocument,
} from "@/lib/models/deal-twin";

export interface MergeResult {
  twin: DealTwin;
  /** 입력값과 문서값이 충돌해 생긴 불일치 */
  conflicts: Discrepancy[];
  /** 비어 있어서 채운 필드 */
  filled: { field: string; value: string; from: string }[];
  /** 신뢰도가 낮아 채우지 않은 필드 */
  deferred: { field: string; confidence: number; from: string }[];
}

interface FieldSource {
  docType: TradeDocument["docType"];
  fieldName: string;
  /** twin 상의 경로 */
  target: "latestShipmentDate" | "lcExpiryDate" | "contractDate" | "presentationPeriodDays" | "amount" | "currency";
  label: string;
}

/**
 * 어느 문서의 어느 필드가 어느 조건을 채우는가.
 *
 * 신용장이 계약서보다 우선한다 — 은행이 지급을 확약하는 문서가 L/C 이므로,
 * 실제 이행 기한은 L/C 조건이 정한다. 계약서와 다르면 그것이 곧 조건변경 사유다.
 */
const SOURCES: FieldSource[] = [
  { docType: "LETTER_OF_CREDIT", fieldName: "latest_shipment_date", target: "latestShipmentDate", label: "최종 선적일" },
  { docType: "CONTRACT", fieldName: "shipment_date", target: "latestShipmentDate", label: "최종 선적일" },
  { docType: "LETTER_OF_CREDIT", fieldName: "expiry_date", target: "lcExpiryDate", label: "신용장 유효기일" },
  { docType: "LETTER_OF_CREDIT", fieldName: "presentation_period", target: "presentationPeriodDays", label: "서류 제시기간" },
  { docType: "CONTRACT", fieldName: "contract_date", target: "contractDate", label: "계약일" },
  { docType: "CONTRACT", fieldName: "total_amount", target: "amount", label: "계약금액" },
  { docType: "LETTER_OF_CREDIT", fieldName: "amount", target: "amount", label: "계약금액" },
  { docType: "CONTRACT", fieldName: "currency", target: "currency", label: "통화" },
];

function findField(
  docs: TradeDocument[],
  docType: string,
  name: string,
): { doc: TradeDocument; field: ExtractedField } | null {
  for (const doc of docs) {
    if (doc.docType !== docType) continue;
    const field = doc.fields.find((f) => f.name === name);
    if (field) return { doc, field };
  }
  return null;
}

function normalizeFor(target: FieldSource["target"], raw: string): string | number | null {
  switch (target) {
    case "latestShipmentDate":
    case "lcExpiryDate":
    case "contractDate":
      return normalizeDate(raw);
    case "presentationPeriodDays":
      return normalizeDays(raw);
    case "amount":
      return normalizeAmount(raw);
    case "currency":
      return normalizeCurrency(raw);
  }
}

function currentValue(twin: DealTwin, target: FieldSource["target"]): string | number | undefined {
  switch (target) {
    case "latestShipmentDate":
      return twin.commercial.latestShipmentDate;
    case "lcExpiryDate":
      return twin.commercial.lcExpiryDate;
    case "contractDate":
      return twin.commercial.contractDate;
    case "presentationPeriodDays":
      return twin.commercial.presentationPeriodDays;
    case "amount":
      return twin.commercial.contractAmount.amount;
    case "currency":
      return twin.commercial.contractAmount.currency;
  }
}

function applyValue(twin: DealTwin, target: FieldSource["target"], value: string | number): void {
  switch (target) {
    case "latestShipmentDate":
      twin.commercial.latestShipmentDate = String(value);
      break;
    case "lcExpiryDate":
      twin.commercial.lcExpiryDate = String(value);
      break;
    case "contractDate":
      twin.commercial.contractDate = String(value);
      break;
    case "presentationPeriodDays":
      twin.commercial.presentationPeriodDays = Number(value);
      break;
    case "amount":
      twin.commercial.contractAmount.amount = Number(value);
      break;
    case "currency":
      twin.commercial.contractAmount.currency = String(value);
      break;
  }
}

/** 금액은 소수점 오차가 있으므로 허용 범위를 둔다. 날짜·통화는 정확히 같아야 한다. */
function differs(target: FieldSource["target"], a: string | number, b: string | number): boolean {
  if (target === "amount") {
    const x = Number(a);
    const y = Number(b);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return true;
    return Math.abs(x - y) > Math.max(1, Math.abs(y) * 0.001);
  }
  return String(a) !== String(b);
}

export function mergeDocumentsIntoTwin(input: DealTwin, documents: TradeDocument[]): MergeResult {
  const twin = structuredClone(input);
  const conflicts: Discrepancy[] = [];
  const filled: MergeResult["filled"] = [];
  const deferred: MergeResult["deferred"] = [];
  const threshold = env.doc.lowConfidenceThreshold;

  twin.documents = documents;

  // 같은 target 을 여러 문서가 채울 수 있다. SOURCES 순서가 우선순위다.
  const handled = new Set<FieldSource["target"]>();

  for (const source of SOURCES) {
    const hit = findField(documents, source.docType, source.fieldName);
    if (!hit) continue;

    const { doc, field } = hit;
    const value = field.value ?? normalizeFor(source.target, field.rawValue);

    // 정규화 실패는 불일치로 올리지 않는다. 오탐이 신뢰를 가장 빨리 깎는다.
    if (value === null || value === undefined || value === "") continue;

    if (field.confidence < threshold && !field.userConfirmed) {
      deferred.push({ field: source.label, confidence: field.confidence, from: doc.filename });
      continue;
    }

    const existing = currentValue(twin, source.target);

    if (existing === undefined || existing === null || existing === "") {
      applyValue(twin, source.target, value);
      handled.add(source.target);
      filled.push({ field: source.label, value: String(value), from: doc.filename });
      continue;
    }

    if (handled.has(source.target)) continue; // 더 우선순위 높은 문서가 이미 처리했다

    if (differs(source.target, value, existing)) {
      conflicts.push({
        discrepancyId: `DISC-INTAKE-${source.target}-${randomUUID().slice(0, 6)}`,
        severity: source.target === "amount" || source.target === "currency" ? "high" : "medium",
        ruleId: `DOC.INTAKE.MISMATCH.${source.target.toUpperCase()}`,
        checkType: "deterministic",
        title: `${source.label} — 등록 정보와 서류가 다릅니다`,
        detail:
          `등록 시 입력값 "${existing}" 과 ${doc.filename} 의 "${value}" 가 일치하지 않습니다. ` +
          "서류가 실제 이행 조건이므로, 등록 정보를 수정하거나 서류 조건변경이 필요한지 확인하세요.",
        docRefs: [
          {
            documentId: doc.documentId,
            fieldName: field.name,
            page: field.page,
            bbox: field.bbox,
            value: String(value),
          },
        ],
        suggestedFix: "거래 등록 정보를 서류 기준으로 수정하거나, 서류 조건변경을 요청하세요.",
        regulationRefs: [],
        evidenceIds: ["DOC-EXTRACT"],
      });
      handled.add(source.target);
    }
  }

  // 유전스는 선적일·결제일에서 다시 도출한다 (둘 중 하나가 문서로 채워졌을 수 있다)
  const ship = twin.commercial.latestShipmentDate;
  const pay = twin.commercial.expectedPaymentDate;
  if (ship && pay) {
    const days = Math.round((new Date(pay).getTime() - new Date(ship).getTime()) / 86_400_000);
    if (Number.isFinite(days) && days >= 0) twin.commercial.tenorDays = days;
  }

  // 계약금액이 바뀌었으면 캐시플로도 따라가야 한다.
  // 여기를 빠뜨리면 헤지 계산이 옛 금액으로 돈다.
  const currency = twin.commercial.contractAmount.currency;
  for (const flow of twin.cashflows ?? []) {
    if (flow.source === "deal") {
      flow.amount = { amount: twin.commercial.contractAmount.amount, currency };
      if (pay) flow.dueDate = pay;
    }
  }

  return { twin, conflicts, filled, deferred };
}
