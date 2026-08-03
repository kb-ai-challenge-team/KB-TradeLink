/**
 * 교차문서 검증 규칙 12종. 전부 결정적 함수 — LLM 개입 없음.
 * design/07-document-guard §3
 *
 * 설계 우선순위: 문서 자동요약보다 **중요한 불일치를 놓치지 않는 것**.
 *
 * Critical 은 반드시 결정적 규칙이 근거여야 한다.
 * LLM 판정은 severity 를 critical 로 올릴 수 없다(§4).
 */
import type { Discrepancy, DocRef, ExtractedField, TradeDocument } from "@/lib/models/deal-twin";
import {
  addressTokens,
  daysBetween,
  normalizeAmount,
  normalizeBool,
  normalizeCurrency,
  normalizeDate,
  normalizeDays,
  normalizeIncoterms,
  normalizeParty,
  normalizePort,
  normalizeTolerance,
  tokenSimilarity,
} from "./normalize";

type Severity = Discrepancy["severity"];

interface FieldHit {
  doc: TradeDocument;
  field: ExtractedField;
}

function find(docs: TradeDocument[], docType: string, name: string): FieldHit | null {
  const doc = docs.find((d) => d.docType === docType);
  if (!doc) return null;
  const field = doc.fields.find((f) => f.name === name);
  return field ? { doc, field } : null;
}

function ref(hit: FieldHit): DocRef {
  return {
    documentId: hit.doc.documentId,
    fieldName: hit.field.name,
    page: hit.field.page,
    bbox: hit.field.bbox,
    value: hit.field.rawValue,
  };
}

/** 정규화 실패는 불일치가 아니라 확인 필요다 — 오탐을 만들지 않는다 */
function unparsed(...values: (unknown | null)[]): boolean {
  return values.some((v) => v === null || v === undefined);
}

interface RuleContext {
  docs: TradeDocument[];
  presentationDefaultDays: number;
}

type Rule = (ctx: RuleContext) => Discrepancy | null;

let seq = 0;
function make(
  ruleId: string,
  severity: Severity,
  title: string,
  detail: string,
  docRefs: DocRef[],
  suggestedFix: string,
  regulationRefs: string[] = [],
  amendmentDraft?: string,
): Discrepancy {
  seq += 1;
  return {
    discrepancyId: `DISC-${String(seq).padStart(3, "0")}`,
    severity,
    ruleId,
    checkType: "deterministic",
    title,
    detail,
    docRefs,
    suggestedFix,
    amendmentDraft: amendmentDraft ?? null,
    regulationRefs,
    evidenceIds: ["E-06"],
  };
}

// ── Critical ────────────────────────────────────────────────────────────────

/** B/L 선적일이 L/C 최종선적일보다 늦으면 은행이 지급을 거절할 수 있다 */
const shipmentAfterLatest: Rule = ({ docs }) => {
  const bl = find(docs, "BILL_OF_LADING", "shipped_on_board_date");
  const lc = find(docs, "LETTER_OF_CREDIT", "latest_shipment_date");
  if (!bl || !lc) return null;

  const lcNo = find(docs, "LETTER_OF_CREDIT", "lc_number")?.field.rawValue ?? "(신용장 번호 확인 필요)";

  const shipped = normalizeDate(bl.field.rawValue);
  const latest = normalizeDate(lc.field.rawValue);
  if (unparsed(shipped, latest)) return null;
  if (daysBetween(latest!, shipped!) <= 0) return null;

  const late = daysBetween(latest!, shipped!);
  return make(
    "DOC.CRIT.SHIPMENT_AFTER_LATEST",
    "critical",
    `B/L 선적일이 L/C 최종선적일보다 ${late}일 늦습니다`,
    `B/L 본선적재일 ${shipped}, L/C 44C 최종선적일 ${latest}. ` +
      "지정은행이 하자(discrepancy)로 처리해 지급을 거절할 수 있습니다.",
    [ref(bl), ref(lc)],
    "선적 전이라면 L/C 조건변경(amendment)으로 최종선적일을 연장하고, " +
      "선적 후라면 개설은행의 하자 수락 여부를 먼저 확인하세요.",
    ["UCP 600 Art.20(a)(ii)", "UCP 600 Art.14"],
    [
      "AMENDMENT REQUEST",
      `Re: L/C No. ${lcNo}`,
      "We request to extend:",
      `  Field 44C (Latest Date of Shipment): ${latest} -> ${shipped}`,
      "  Field 31D (Date and Place of Expiry): to be extended accordingly",
      "All other terms and conditions remain unchanged.",
    ].join("\n"),
  );
};

/** 서류제시 예정일이 L/C 유효기일을 넘으면 제시 자체가 불가하다 */
const expiryPassed: Rule = ({ docs, presentationDefaultDays }) => {
  const bl = find(docs, "BILL_OF_LADING", "shipped_on_board_date");
  const lc = find(docs, "LETTER_OF_CREDIT", "expiry_date");
  const period = find(docs, "LETTER_OF_CREDIT", "presentation_period");
  if (!bl || !lc) return null;

  const shipped = normalizeDate(bl.field.rawValue);
  const expiry = normalizeDate(lc.field.rawValue);
  if (unparsed(shipped, expiry)) return null;

  const days = period ? normalizeDays(period.field.rawValue) ?? presentationDefaultDays : presentationDefaultDays;
  const deadline = new Date(Date.parse(`${shipped}T00:00:00Z`) + days * 86_400_000)
    .toISOString()
    .slice(0, 10);

  if (daysBetween(expiry!, deadline) <= 0) return null;

  return make(
    "DOC.CRIT.EXPIRY_PASSED",
    "critical",
    "서류제시 기한이 L/C 유효기일을 초과합니다",
    `선적일 ${shipped} + 제시기간 ${days}일 = ${deadline} 이지만 L/C 유효기일은 ${expiry} 입니다.`,
    [ref(bl), ref(lc)],
    "L/C 유효기일 연장을 요청하거나 서류 제시를 앞당기세요.",
    ["UCP 600 Art.6(d)", "UCP 600 Art.14(c)"],
  );
};

/** 선적일로부터 제시기간을 넘기면 stale B/L 로 거절된다 */
const presentationWindow: Rule = ({ docs, presentationDefaultDays }) => {
  const bl = find(docs, "BILL_OF_LADING", "shipped_on_board_date");
  const inv = find(docs, "COMMERCIAL_INVOICE", "invoice_date");
  const period = find(docs, "LETTER_OF_CREDIT", "presentation_period");
  if (!bl || !inv) return null;

  const shipped = normalizeDate(bl.field.rawValue);
  const invoiced = normalizeDate(inv.field.rawValue);
  if (unparsed(shipped, invoiced)) return null;

  const days = period ? normalizeDays(period.field.rawValue) ?? presentationDefaultDays : presentationDefaultDays;
  const elapsed = daysBetween(shipped!, invoiced!);
  if (elapsed <= days) return null;

  return make(
    "DOC.CRIT.PRESENTATION_WINDOW",
    "critical",
    `서류 작성일이 선적 후 ${elapsed}일로 제시기간(${days}일)을 초과했습니다`,
    `선적일 ${shipped}, Invoice 일자 ${invoiced}.`,
    [ref(bl), ref(inv)],
    "제시기간 내 서류를 준비하거나 L/C 조건변경을 검토하세요.",
    ["UCP 600 Art.14(c)"],
  );
};

/** Invoice 금액이 L/C 금액 ± tolerance 를 벗어나면 하자다 */
const amountMismatch: Rule = ({ docs }) => {
  const inv = find(docs, "COMMERCIAL_INVOICE", "amount");
  const lc = find(docs, "LETTER_OF_CREDIT", "amount");
  const tol = find(docs, "LETTER_OF_CREDIT", "tolerance");
  if (!inv || !lc) return null;

  const invAmt = normalizeAmount(inv.field.rawValue);
  const lcAmt = normalizeAmount(lc.field.rawValue);
  if (unparsed(invAmt, lcAmt) || lcAmt === 0) return null;

  const t = tol ? normalizeTolerance(tol.field.rawValue) : null;
  const upper = lcAmt! * (1 + (t?.plus ?? 0) / 100);
  const lower = lcAmt! * (1 - (t?.minus ?? 0) / 100);
  if (invAmt! >= lower && invAmt! <= upper) return null;

  return make(
    "DOC.CRIT.AMOUNT_MISMATCH",
    "critical",
    "Invoice 금액이 L/C 허용범위를 벗어납니다",
    `Invoice ${invAmt!.toLocaleString("en-US")}, L/C ${lcAmt!.toLocaleString("en-US")} ` +
      `(허용 ${lower.toLocaleString("en-US")} ~ ${upper.toLocaleString("en-US")}).`,
    [ref(inv), ref(lc)],
    "Invoice 금액을 수정하거나 L/C 금액·허용오차 조건변경을 요청하세요.",
    ["UCP 600 Art.18(b)", "UCP 600 Art.30"],
  );
};

const currencyMismatch: Rule = ({ docs }) => {
  const inv = find(docs, "COMMERCIAL_INVOICE", "currency");
  const lc = find(docs, "LETTER_OF_CREDIT", "currency");
  if (!inv || !lc) return null;

  const a = normalizeCurrency(inv.field.rawValue);
  const b = normalizeCurrency(lc.field.rawValue);
  if (unparsed(a, b) || a === b) return null;

  return make(
    "DOC.CRIT.CURRENCY_MISMATCH",
    "critical",
    "Invoice 통화가 L/C 통화와 다릅니다",
    `Invoice ${a}, L/C ${b}.`,
    [ref(inv), ref(lc)],
    "Invoice 통화를 L/C 와 일치시키세요.",
    ["UCP 600 Art.18"],
  );
};

/** Invoice 발행인은 L/C 수익자여야 한다 */
const partyMismatch: Rule = ({ docs }) => {
  const inv = find(docs, "COMMERCIAL_INVOICE", "seller");
  const lc = find(docs, "LETTER_OF_CREDIT", "beneficiary");
  if (!inv || !lc) return null;

  const a = normalizeParty(inv.field.rawValue);
  const b = normalizeParty(lc.field.rawValue);
  if (!a || !b || a === b) return null;

  // SWIFT 59 는 여러 줄이다 — 수익자 이름 다음 줄에 주소가 온다.
  // 추출이 두 줄을 한 값으로 잡으면 "DAESUNG..." 과 "DAESUNG...42GONGDANRO" 가 되고,
  // 같은 회사인데 Critical 이 뜬다. 한쪽이 다른 쪽으로 시작하면 같은 당사자로 본다.
  if (a.startsWith(b) || b.startsWith(a)) return null;

  return make(
    "DOC.CRIT.PARTY_MISMATCH",
    "critical",
    "Invoice 발행인이 L/C 수익자와 다릅니다",
    `Invoice "${inv.field.rawValue}" vs L/C "${lc.field.rawValue}".`,
    [ref(inv), ref(lc)],
    "Invoice 를 L/C 수익자 명의로 발행하세요.",
    ["UCP 600 Art.18(a)(i)"],
  );
};

/** L/C 46A 요구서류가 제시되지 않았다 */
const missingRequiredDoc: Rule = ({ docs }) => {
  const lc = docs.find((d) => d.docType === "LETTER_OF_CREDIT");
  if (!lc) return null;
  const required = lc.fields.find((f) => f.name === "documents_required");
  if (!required) return null;

  const raw = required.rawValue.toUpperCase();
  const expected: { keyword: RegExp; docType: string; label: string }[] = [
    { keyword: /COMMERCIAL INVOICE/, docType: "COMMERCIAL_INVOICE", label: "상업송장" },
    { keyword: /BILL OF LADING/, docType: "BILL_OF_LADING", label: "선하증권" },
    { keyword: /PACKING LIST/, docType: "PACKING_LIST", label: "포장명세서" },
  ];

  const missing = expected.filter((e) => e.keyword.test(raw) && !docs.some((d) => d.docType === e.docType));
  if (missing.length === 0) return null;

  return make(
    "DOC.CRIT.MISSING_REQUIRED_DOC",
    "critical",
    `L/C 요구서류 ${missing.length}종이 제시되지 않았습니다`,
    `미제시: ${missing.map((m) => m.label).join(", ")}.`,
    [ref({ doc: lc, field: required })],
    "제시 전 요구서류를 모두 준비하세요.",
    ["UCP 600 Art.14(a)"],
  );
};

// ── High ────────────────────────────────────────────────────────────────────

const incotermsMismatch: Rule = ({ docs }) => {
  const inv = find(docs, "COMMERCIAL_INVOICE", "incoterms");
  const lc = find(docs, "LETTER_OF_CREDIT", "incoterms");
  if (!inv || !lc) return null;

  const a = normalizeIncoterms(inv.field.rawValue);
  const b = normalizeIncoterms(lc.field.rawValue);
  if (unparsed(a, b) || a === b) return null;

  return make(
    "DOC.HIGH.INCOTERMS_MISMATCH",
    "high",
    `Incoterms 불일치 — Invoice ${a}, L/C ${b}`,
    `가격조건이 다르면 운임·보험 부담 주체와 금액 구성이 달라집니다. ` +
      `Invoice "${inv.field.rawValue}" vs L/C "${lc.field.rawValue}".`,
    [ref(inv), ref(lc)],
    `Invoice 의 가격조건을 ${b} 로 정정하거나, 실제 조건이 ${a} 라면 L/C 조건변경을 요청하세요.`,
    ["UCP 600 Art.14(d)", "ISBP 745 A19"],
  );
};

const portMismatch: Rule = ({ docs }) => {
  const results: Discrepancy[] = [];
  for (const field of ["port_of_loading", "port_of_discharge"] as const) {
    const bl = find(docs, "BILL_OF_LADING", field);
    const lc = find(docs, "LETTER_OF_CREDIT", field);
    if (!bl || !lc) continue;

    const a = normalizePort(bl.field.rawValue);
    const b = normalizePort(lc.field.rawValue);
    if (unparsed(a, b) || a === b) continue;

    results.push(
      make(
        "DOC.HIGH.PORT_MISMATCH",
        "high",
        `${field === "port_of_loading" ? "선적항" : "양륙항"}이 L/C 조건과 다릅니다`,
        `B/L "${bl.field.rawValue}" (${a}) vs L/C "${lc.field.rawValue}" (${b}).`,
        [ref(bl), ref(lc)],
        "항구를 L/C 조건과 일치시키거나 조건변경을 요청하세요.",
        ["UCP 600 Art.20(a)(iii)"],
      ),
    );
  }
  return results[0] ?? null;
};

/** L/C 가 분할선적을 금지했는데 분할 흔적이 있다 */
const partialShipmentViolation: Rule = ({ docs }) => {
  const lc = find(docs, "LETTER_OF_CREDIT", "partial_shipment");
  const bl = docs.find((d) => d.docType === "BILL_OF_LADING");
  if (!lc || !bl) return null;

  const allowed = normalizeBool(lc.field.rawValue);
  if (allowed !== false) return null;

  const marks = bl.fields.find((f) => f.name === "marks_and_numbers" || f.name === "description");
  if (!marks) return null;
  if (!/PARTIAL|1\s*OF\s*\d|\bSPLIT\b/i.test(marks.rawValue)) return null;

  return make(
    "DOC.HIGH.PARTIAL_SHIPMENT_VIOLATION",
    "high",
    "L/C 가 분할선적을 금지했으나 분할 정황이 있습니다",
    `L/C 43P: ${lc.field.rawValue} / B/L 표기: ${marks.rawValue}`,
    [ref(lc), ref({ doc: bl, field: marks })],
    "전량 단일 선적인지 확인하고, 분할이 불가피하면 조건변경을 요청하세요.",
    ["UCP 600 Art.31"],
  );
};

// ── Medium / Low ────────────────────────────────────────────────────────────

/** 당사자는 같지만 주소 표기가 다르다 — 실무 검토 대상 */
const addressMismatch: Rule = ({ docs }) => {
  const inv = find(docs, "COMMERCIAL_INVOICE", "seller_address");
  const lc = find(docs, "LETTER_OF_CREDIT", "beneficiary_address");
  if (!inv || !lc) return null;

  const a = addressTokens(inv.field.rawValue);
  const b = addressTokens(lc.field.rawValue);
  const similarity = tokenSimilarity(a, b);

  // 완전 동일도 아니고 완전히 다른 회사도 아닌 구간만 표기 차이로 본다
  if (similarity >= 0.95 || similarity < 0.5) return null;

  const onlyInLc = [...b].filter((t) => !a.has(t));
  const onlyInInv = [...a].filter((t) => !b.has(t));

  return make(
    "DOC.MED.ADDRESS_MISMATCH",
    "medium",
    "수익자 주소 표기가 문서 간에 다릅니다",
    `일치도 ${(similarity * 100).toFixed(0)}%. ` +
      (onlyInLc.length ? `L/C 에만: ${onlyInLc.join(", ")}. ` : "") +
      (onlyInInv.length ? `Invoice 에만: ${onlyInInv.join(", ")}.` : ""),
    [ref(inv), ref(lc)],
    "동일 법인인지 확인하고, 은행 요구 시 L/C 표기와 동일하게 맞추세요.",
    ["ISBP 745 A6"],
  );
};

/** 의미에 영향이 없는 표기 차이 — 참고용 */
const formatVariance: Rule = ({ docs }) => {
  const inv = find(docs, "COMMERCIAL_INVOICE", "invoice_date");
  const bl = find(docs, "BILL_OF_LADING", "shipped_on_board_date");
  if (!inv || !bl) return null;

  const invRaw = inv.field.rawValue.trim();
  const blRaw = bl.field.rawValue.trim();
  const sameShape = /^\d{4}-\d{2}-\d{2}$/.test(invRaw) === /^\d{4}-\d{2}-\d{2}$/.test(blRaw);
  if (sameShape) return null;

  return make(
    "DOC.LOW.FORMAT_VARIANCE",
    "low",
    "문서 간 날짜 표기 형식이 다릅니다",
    `Invoice "${invRaw}", B/L "${blRaw}". 의미에는 영향이 없습니다.`,
    [ref(inv), ref(bl)],
    "무시해도 되나, 은행 관행에 맞춰 통일하면 검토가 빨라집니다.",
  );
};

const RULES: Rule[] = [
  shipmentAfterLatest,
  expiryPassed,
  presentationWindow,
  amountMismatch,
  currencyMismatch,
  partyMismatch,
  missingRequiredDoc,
  incotermsMismatch,
  portMismatch,
  partialShipmentViolation,
  addressMismatch,
  formatVariance,
];

export const RULE_COUNT = RULES.length;

const SEVERITY_ORDER: Record<Severity, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
};

export function checkDocuments(
  docs: TradeDocument[],
  options: { presentationDefaultDays?: number } = {},
): Discrepancy[] {
  seq = 0;
  const ctx: RuleContext = {
    docs,
    presentationDefaultDays: options.presentationDefaultDays ?? 21,
  };

  const found: Discrepancy[] = [];
  for (const rule of RULES) {
    try {
      const result = rule(ctx);
      if (result) found.push(result);
    } catch {
      // 한 규칙의 실패가 전체 점검을 막지 않는다
    }
  }

  // 불변조건 I5: 교차문서 근거가 2개 미만이면 severity 를 low 로 강등한다
  for (const d of found) {
    if (d.docRefs.length < 2 && d.severity !== "critical") d.severity = "low";
  }

  return found.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
}
