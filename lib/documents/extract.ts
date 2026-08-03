/**
 * 문서 필드 추출.
 *
 * 핵심 설계 (design/07-document-guard §1):
 *   좌표는 브라우저 pdf.js 가 읽고, LLM 은 **단어 인덱스만** 고른다.
 *   bbox 는 서버가 그 인덱스로 계산한다 → LLM 이 좌표를 만들 수 없다.
 *   "하이라이트가 엉뚱한 곳을 가리키는" 실패가 원천 차단된다.
 *
 * LLM 이 불안정하면 정규식 추출기로 강등한다 (우리가 만든 문서라 형식을 안다).
 */
import { env } from "@/lib/env";
import { effortFor, getOpenAI } from "@/lib/llm/client";
import type { DocType, ExtractedField } from "@/lib/models/deal-twin";

export interface PdfWord {
  page: number;
  text: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** 문서 유형별 필수 추출 필드 (07 §2) */
export const REQUIRED_FIELDS: Record<DocType, string[]> = {
  LETTER_OF_CREDIT: [
    "lc_number", "issuing_bank", "applicant", "beneficiary", "beneficiary_address",
    "amount", "currency", "tolerance", "expiry_date", "latest_shipment_date",
    "presentation_period", "incoterms", "port_of_loading", "port_of_discharge",
    "partial_shipment", "transshipment", "documents_required", "goods_description",
  ],
  COMMERCIAL_INVOICE: [
    "invoice_no", "invoice_date", "seller", "seller_address", "buyer",
    "amount", "currency", "incoterms", "goods_description", "quantity", "unit_price",
  ],
  BILL_OF_LADING: [
    "bl_number", "shipped_on_board_date", "shipper", "consignee", "notify_party",
    "port_of_loading", "port_of_discharge", "vessel", "clean_on_board", "marks_and_numbers",
  ],
  CONTRACT: [
    "contract_no", "contract_date", "seller", "buyer", "amount", "currency",
    "incoterms", "shipment_date", "port_of_loading", "port_of_discharge", "payment_terms",
  ],
  PACKING_LIST: ["total_packages", "gross_weight", "net_weight", "measurement"],
  PO: ["po_number", "po_date", "buyer", "seller", "amount", "currency"],
  INSURANCE_CERT: ["policy_no", "insured_amount", "currency", "coverage"],
  OTHER: [],
};

/**
 * 문서 분류.
 *
 * 단순 정규식 순차 매칭은 실패한다 — 계약서·Invoice 도 본문에서 "L/C No." 를 참조하므로
 * 느슨한 패턴이 먼저 걸린다. 마커에 가중치를 주고 최고점을 고른다.
 * 제목 영역(앞부분)에 나온 마커는 가산한다.
 */
const MARKERS: Record<Exclude<DocType, "OTHER">, { re: RegExp; weight: number }[]> = {
  LETTER_OF_CREDIT: [
    { re: /MT\s?700/, weight: 5 },
    { re: /ISSUE OF A DOCUMENTARY CREDIT/, weight: 5 },
    { re: /DOCUMENTARY CREDIT NUMBER/, weight: 4 },
    { re: /LATEST DATE OF SHIPMENT/, weight: 3 },
    { re: /\b44C\b|\b31D\b|\b40A\b|\b32B\b/, weight: 3 },
    { re: /LETTER OF CREDIT/, weight: 2 },
  ],
  BILL_OF_LADING: [
    { re: /BILL OF LADING/, weight: 5 },
    { re: /SHIPPED ON BOARD/, weight: 4 },
    { re: /CLEAN ON BOARD/, weight: 2 },
    { re: /NOTIFY PARTY/, weight: 2 },
  ],
  COMMERCIAL_INVOICE: [
    { re: /COMMERCIAL INVOICE/, weight: 5 },
    { re: /INVOICE NO/, weight: 3 },
    { re: /UNIT PRICE/, weight: 1 },
  ],
  CONTRACT: [
    { re: /SALES CONTRACT|EXPORT CONTRACT|PURCHASE CONTRACT/, weight: 5 },
    { re: /ARTICLE \d/, weight: 3 },
    { re: /GOVERNING RULES|CONTRACT DATE/, weight: 2 },
  ],
  PACKING_LIST: [
    { re: /PACKING LIST/, weight: 5 },
    { re: /NET WEIGHT/, weight: 2 },
  ],
  INSURANCE_CERT: [
    { re: /INSURANCE (POLICY|CERTIFICATE)/, weight: 5 },
    { re: /INSURED AMOUNT/, weight: 3 },
  ],
  PO: [
    { re: /PURCHASE ORDER/, weight: 5 },
    { re: /\bPO NO\b/, weight: 3 },
  ],
};

export function classifyDocument(words: PdfWord[], filename = ""): DocType | null {
  const upper = (s: string) => s.toUpperCase();
  const title = upper(words.slice(0, 12).map((w) => w.text).join(" "));
  const body = upper(words.slice(0, 400).map((w) => w.text).join(" "));
  const name = upper(filename.replace(/[_-]/g, " "));

  let best: { type: DocType; score: number } | null = null;

  for (const [type, markers] of Object.entries(MARKERS) as [DocType, typeof MARKERS[keyof typeof MARKERS]][]) {
    let score = 0;
    for (const m of markers) {
      if (m.re.test(body)) score += m.weight;
      if (m.re.test(title)) score += m.weight * 2;   // 제목에 있으면 결정적이다
      if (m.re.test(name)) score += m.weight;
    }
    if (score > 0 && (!best || score > best.score)) best = { type, score };
  }

  // 최소 신뢰 점수 미만이면 분류하지 않는다 (LLM fallback 대상)
  return best && best.score >= 5 ? best.type : null;
}

/** 같은 줄(y 근접)의 단어를 묶는다 — 정규식 추출기와 프롬프트 가독성에 쓴다 */
export function toLines(words: PdfWord[]): { page: number; text: string; indices: number[] }[] {
  const lines: { page: number; y: number; text: string; indices: number[] }[] = [];

  words.forEach((w, i) => {
    const line = lines.find((l) => l.page === w.page && Math.abs(l.y - w.y0) < 3);
    if (line) {
      line.text += ` ${w.text}`;
      line.indices.push(i);
    } else {
      lines.push({ page: w.page, y: w.y0, text: w.text, indices: [i] });
    }
  });

  return lines.map(({ page, text, indices }) => ({ page, text, indices }));
}

function mergeBbox(words: PdfWord[], indices: number[]): [number, number, number, number] {
  const picked = indices.map((i) => words[i]).filter(Boolean);
  if (picked.length === 0) return [0, 0, 0, 0];
  return [
    Math.min(...picked.map((w) => w.x0)),
    Math.min(...picked.map((w) => w.y0)),
    Math.max(...picked.map((w) => w.x1)),
    Math.max(...picked.map((w) => w.y1)),
  ];
}

/** 정규화된 문자열 비교 (공백·구두점 무시) */
function loose(s: string): string {
  return s.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

/**
 * LLM 출력 검증.
 * word_indices 로 재구성한 텍스트가 raw_value 와 맞지 않으면 그 필드를 버린다.
 * (모델이 인덱스를 대충 고르면 하이라이트가 틀어지므로 통과시키지 않는다)
 */
function validateField(
  words: PdfWord[],
  name: string,
  rawValue: string,
  indices: number[],
  confidence: number,
): ExtractedField | null {
  if (!indices?.length) return null;
  const valid = indices.filter((i) => Number.isInteger(i) && i >= 0 && i < words.length);
  if (valid.length === 0) return null;

  const reconstructed = valid.map((i) => words[i].text).join(" ");
  if (!loose(reconstructed).includes(loose(rawValue)) && !loose(rawValue).includes(loose(reconstructed))) {
    return null;
  }

  const pages = new Set(valid.map((i) => words[i].page));
  if (pages.size > 1) return null; // 여러 페이지에 걸친 값은 신뢰하지 않는다

  return {
    name,
    rawValue: rawValue.trim(),
    value: null,
    page: words[valid[0]].page,
    bbox: mergeBbox(words, valid),
    confidence: Math.min(Math.max(confidence, 0), 1),
    normalizedBy: "llm",
    userConfirmed: false,
  };
}


/** 날짜류 필드에서 뽑을 토큰 */
const DATE_TOKEN = /\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\b\d{6}\b|\b\d{1,2}[- ][A-Za-z]{3}[- ]\d{4}\b/;

const DATE_FIELDS = new Set([
  "expiry_date", "latest_shipment_date", "invoice_date", "contract_date",
  "shipped_on_board_date", "shipment_date", "po_date",
]);

/**
 * 라벨을 걷어내고 값만 남긴다.
 *
 * SWIFT 라인은 콜론이 두 개다: "44C : LATEST DATE OF SHIPMENT : 260918".
 * 첫 콜론 뒤를 전부 취하면 라벨이 값에 섞여 들어가 정규화가 실패하고,
 * 그러면 규칙이 조용히 건너뛰어 Critical 을 놓친다.
 */
function valueOf(lineText: string, name: string): string {
  // 1) 선두 SWIFT 태그 제거 (44C, 31D, 20, 32B …)
  let rest = lineText.replace(/^\s*\d{2}[A-Z]?\s*:\s*/, "");

  // 2) 남은 첫 콜론 뒤가 값이다
  const colon = rest.search(/:/);
  if (colon >= 0) rest = rest.slice(colon + 1);
  rest = rest.trim();

  // 3) 필드 성격에 맞는 토큰만 좁혀 뽑는다
  if (DATE_FIELDS.has(name)) return rest.match(DATE_TOKEN)?.[0] ?? lineText.match(DATE_TOKEN)?.[0] ?? "";
  if (name === "currency") return rest.match(/\b[A-Z]{3}\b/)?.[0] ?? "";
  if (name === "amount" || name === "unit_price" || name === "quantity") {
    return rest.match(/[\d,]+\.?\d*/)?.[0] ?? "";
  }
  if (name === "tolerance") return rest.match(/\d{1,2}\s*\/\s*\d{1,2}/)?.[0] ?? "";
  if (name === "presentation_period") return rest.match(/\d{1,3}\s*DAYS?/i)?.[0] ?? rest;

  return rest;
}

/**
 * 정규식 추출기 — LLM fallback.
 * "Label : Value" 형식과 SWIFT 태그(`44C : ...`)를 처리한다.
 */
export function extractWithRegex(words: PdfWord[], docType: DocType): ExtractedField[] {
  const lines = toLines(words);
  const out: ExtractedField[] = [];

  const LABELS: Record<string, RegExp> = {
    lc_number: /DOCUMENTARY CREDIT NUMBER|^20\s*:/i,
    issuing_bank: /INSTRUCTIONS TO BANK|ISSUING BANK/i,
    applicant: /^50\s*:|APPLICANT/i,
    beneficiary: /^59\s*:|BENEFICIARY(?! ADDRESS)/i,
    amount: /CURRENCY CODE, AMOUNT|TOTAL AMOUNT|^32B\s*:/i,
    currency: /CURRENCY CODE, AMOUNT|TOTAL AMOUNT|^32B\s*:/i,
    tolerance: /PERCENTAGE CREDIT AMOUNT|^39A\s*:/i,
    expiry_date: /DATE AND PLACE OF EXPIRY|^31D\s*:/i,
    latest_shipment_date: /LATEST DATE OF SHIPMENT|^44C\s*:/i,
    presentation_period: /PERIOD FOR PRESENTATION|^48\s*:/i,
    partial_shipment: /PARTIAL SHIPMENTS?|^43P\s*:/i,
    transshipment: /TRANSHIPMENT|^43T\s*:/i,
    port_of_loading: /PORT OF LOADING/i,
    port_of_discharge: /PORT OF DISCHARGE/i,
    incoterms: /TRADE TERMS/i,
    invoice_no: /INVOICE NO/i,
    invoice_date: /INVOICE DATE/i,
    seller: /^SELLER|SELLER \/ BENEFICIARY/i,
    buyer: /^BUYER|BUYER \/ APPLICANT/i,
    quantity: /QUANTITY/i,
    unit_price: /UNIT PRICE/i,
    bl_number: /B\/L NO/i,
    shipped_on_board_date: /SHIPPED ON BOARD/i,
    shipper: /^SHIPPER/i,
    consignee: /CONSIGNEE/i,
    notify_party: /NOTIFY PARTY/i,
    vessel: /VESSEL/i,
    marks_and_numbers: /MARKS AND NUMBERS/i,
    contract_no: /CONTRACT NO/i,
    contract_date: /CONTRACT DATE/i,
    shipment_date: /SHIPMENT SHALL BE EFFECTED/i,
    payment_terms: /PAYMENT TERMS/i,
    goods_description: /DESCRIPTION OF GOODS|COMMODITY/i,
  };

  for (const name of REQUIRED_FIELDS[docType]) {
    const re = LABELS[name];
    if (!re) continue;

    const lineIndex = lines.findIndex((l) => re.test(l.text));
    if (lineIndex < 0) continue;

    const line = lines[lineIndex];
    const value = valueOf(line.text, name);
    if (!value) continue;

    // 값에 해당하는 단어만 골라 bbox 를 좁힌다.
    // ⚠️ loose(":") 는 빈 문자열이라 includes("") 가 항상 참이 된다 —
    //    구두점 단어가 전부 매칭돼 하이라이트가 라벨까지 덮는다. 빈 토큰은 제외한다.
    const target = loose(value);
    const valueIndices = line.indices.filter((i) => {
      const token = loose(words[i].text);
      return token.length > 0 && target.includes(token);
    });
    const indices = valueIndices.length ? valueIndices : line.indices;

    out.push({
      name,
      rawValue: value,
      value: null,
      page: line.page,
      bbox: mergeBbox(words, indices),
      confidence: 0.82, // 결정적이지만 라벨 매칭 기반이므로 완전 신뢰는 아니다
      normalizedBy: "regex",
      userConfirmed: false,
    });
  }

  // 주소는 라벨 다음 줄에 온다
  for (const [addrField, ownerRe] of [
    ["beneficiary_address", /^59\s*:|BENEFICIARY/i],
    ["seller_address", /SELLER \/ BENEFICIARY|^SELLER/i],
  ] as const) {
    if (!REQUIRED_FIELDS[docType].includes(addrField)) continue;
    const i = lines.findIndex((l) => ownerRe.test(l.text));
    if (i < 0 || i + 1 >= lines.length) continue;
    const next = lines[i + 1];
    if (!/\d|STREET|RO\b|DAERO|GU\b|SEOUL|KOREA|HANOI/i.test(next.text)) continue;

    out.push({
      name: addrField,
      rawValue: next.text.trim(),
      value: null,
      page: next.page,
      bbox: mergeBbox(words, next.indices),
      confidence: 0.78,
      normalizedBy: "regex",
      userConfirmed: false,
    });
  }

  return out;
}

const EXTRACTION_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["fields"],
  properties: {
    fields: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["name", "raw_value", "word_indices", "confidence"],
        properties: {
          name: { type: "string" },
          raw_value: { type: "string" },
          word_indices: { type: "array", items: { type: "integer" } },
          confidence: { type: "number" },
        },
      },
    },
  },
} as const;

/** gpt-5-mini 로 필드를 매핑한다. 좌표는 절대 모델에게 만들게 하지 않는다. */
export async function extractWithLlm(
  words: PdfWord[],
  docType: DocType,
): Promise<ExtractedField[]> {
  const wanted = REQUIRED_FIELDS[docType];
  if (wanted.length === 0) return [];

  // 인덱스를 붙인 단어열 — 모델은 여기서 인덱스만 고른다
  const indexed = words.map((w, i) => `[${i}]${w.text}`).join(" ");

  const response = await getOpenAI().responses.create({
    model: env.openai.model,
    instructions:
      "무역서류에서 지정된 필드를 추출한다.\n" +
      "입력은 [인덱스]단어 형식의 단어열이다.\n" +
      "각 필드에 대해 값에 해당하는 단어의 인덱스만 word_indices 에 담는다.\n" +
      "라벨(예: 'LATEST DATE OF SHIPMENT', ':')은 제외하고 값만 고른다.\n" +
      "raw_value 는 고른 단어들을 공백으로 이은 문자열과 일치해야 한다.\n" +
      "찾을 수 없는 필드는 생략한다. 추측하지 않는다.\n" +
      "confidence 는 0~1 로 스스로 평가한다.",
    input: [
      {
        role: "user",
        content:
          `문서 유형: ${docType}\n` +
          `추출할 필드: ${wanted.join(", ")}\n\n` +
          `단어열:\n${indexed}`,
      },
    ],
    text: {
      format: { type: "json_schema", name: "extraction", schema: EXTRACTION_SCHEMA, strict: true },
    },
    reasoning: { effort: effortFor("extract") },
    store: env.openai.store,
  });

  let parsed: { fields?: { name: string; raw_value: string; word_indices: number[]; confidence: number }[] };
  try {
    parsed = JSON.parse(response.output_text);
  } catch {
    return [];
  }

  const out: ExtractedField[] = [];
  for (const f of parsed.fields ?? []) {
    if (!wanted.includes(f.name)) continue;
    const field = validateField(words, f.name, f.raw_value, f.word_indices, f.confidence);
    if (field) out.push(field);
  }
  return out;
}

/**
 * 추출 실행. LLM 우선, 실패·저조 시 정규식으로 보완한다.
 * 두 결과를 합칠 때는 confidence 가 높은 쪽을 남긴다.
 */
export async function extractFields(
  words: PdfWord[],
  docType: DocType,
  useLlm: boolean,
): Promise<{ fields: ExtractedField[]; method: "llm" | "regex" | "hybrid" }> {
  const regexFields = extractWithRegex(words, docType);

  if (!useLlm) return { fields: regexFields, method: "regex" };

  let llmFields: ExtractedField[] = [];
  try {
    llmFields = await extractWithLlm(words, docType);
  } catch {
    return { fields: regexFields, method: "regex" };
  }

  if (llmFields.length === 0) return { fields: regexFields, method: "regex" };

  const merged = new Map<string, ExtractedField>();
  for (const f of regexFields) merged.set(f.name, f);
  for (const f of llmFields) {
    const existing = merged.get(f.name);
    if (!existing || f.confidence > existing.confidence) merged.set(f.name, f);
  }

  return {
    fields: [...merged.values()],
    method: regexFields.length ? "hybrid" : "llm",
  };
}
