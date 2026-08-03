/**
 * 계약서 → 거래 등록 조건 자동입력.
 *
 * 기존 Document Guard 파이프라인(extract.ts)과의 차이는 목적이다.
 *  · extract.ts  : **이미 등록된 거래**에 서류를 붙여 교차검증한다. 좌표가 필요하다.
 *  · 여기        : **등록 이전**에 계약서 한 장으로 폼을 채운다. 좌표 대신 원문 인용을 남긴다.
 *
 * 그래서 입력도 다르다. extract.ts 는 pdf.js 가 뽑은 단어+좌표만 받지만,
 * 계약서는 스캔본·사진으로 오는 경우가 많다 — 텍스트 레이어가 아예 없다.
 * 그 경우 페이지를 이미지로 렌더해 **비전 모델로 OCR** 한다.
 *
 * 원칙 (extract.ts 와 동일):
 *  · 없는 값은 만들지 않는다. 못 찾은 필드는 생략하고 폼을 비워 둔다.
 *  · 모든 값에 원문 인용(quote)을 붙인다. 사용자가 무엇을 보고 채웠는지 확인할 수 있어야 한다.
 *  · 정규화는 서버가 한다. 모델은 문서에 적힌 그대로 뱉고, enum·날짜·숫자 변환은 코드가 책임진다.
 */
import { env } from "@/lib/env";
import { effortFor, getOpenAI } from "@/lib/llm/client";
import type { PaymentMethod } from "@/lib/models/deal-twin";
import { resolveCountryInput } from "@/lib/reference/countries";

/** 등록 폼이 받는 필드. 이름은 DealList 폼의 input name 과 1:1 이다. */
export const INTAKE_FIELDS = [
  "companyName",
  "direction",
  "country",
  "counterpartyName",
  "currency",
  "amount",
  "paymentMethod",
  "shipDate",
  "paymentDate",
  "hsCode",
] as const;

export type IntakeFieldName = (typeof INTAKE_FIELDS)[number];

/** 등록에 없으면 자동 진행하지 않는 값 */
export const REQUIRED_INTAKE_FIELDS: IntakeFieldName[] = [
  "companyName",
  "country",
  "currency",
  "amount",
];

export interface IntakeFieldResult {
  /** 폼에 그대로 넣을 수 있는 정규화된 값 */
  value: string;
  /** 문서에 적혀 있던 원래 표기 */
  raw: string;
  /** 0~1. 정규화가 애매했으면(예: 03/04 같은 날짜) 여기서 깎인다 */
  confidence: number;
  /** 근거가 된 원문 한 줄 */
  quote: string;
  /** 정규화 과정에서 값이 바뀌었으면 그 이유 */
  note?: string;
}

export interface ContractIntakeResult {
  fields: Partial<Record<IntakeFieldName, IntakeFieldResult>>;
  /** 필수값 중 못 채운 것 */
  missing: IntakeFieldName[];
  /** 채웠지만 신뢰도가 기준 미만이라 확인이 필요한 것 */
  lowConfidence: IntakeFieldName[];
  /** 자동으로 등록·분석까지 진행해도 되는가 */
  ready: boolean;
  /** 사용자에게 그대로 보여줄 주의사항 */
  warnings: string[];
  meta: {
    /** 텍스트 레이어를 읽었는가, 이미지를 OCR 했는가 */
    source: "text" | "ocr";
    model: string;
    pageCount: number;
    /** OCR 로 실제 읽은 페이지 수 */
    readPages: number;
    documentType: string;
  };
}

/** 모델이 뱉는 원시 결과 — 정규화 전이다 */
interface RawField {
  name: string;
  value: string;
  quote: string;
  confidence: number;
}

const EXTRACTION_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["document_type", "fields"],
  properties: {
    document_type: {
      type: "string",
      description: "이 문서가 무엇인지 (예: 수출계약서, Sales Contract, Proforma Invoice, MT700 신용장)",
    },
    fields: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["name", "value", "quote", "confidence"],
        properties: {
          name: { type: "string", enum: [...INTAKE_FIELDS] },
          value: { type: "string", description: "문서에 적힌 그대로. 단위·통화기호·날짜형식을 바꾸지 않는다." },
          quote: { type: "string", description: "이 값이 나온 원문 한 줄" },
          confidence: { type: "number" },
        },
      },
    },
  },
} as const;

const INSTRUCTIONS = [
  "무역 계약서·신용장·견적송장에서 **거래 등록에 필요한 조건만** 뽑는다.",
  "이미지가 주어지면 먼저 글자를 정확히 판독(OCR)한 뒤 값을 고른다.",
  "",
  "필드 정의:",
  "· companyName  — 우리 회사(한국 측 당사자)의 상호. 수출계약이면 Seller/Exporter, 수입계약이면 Buyer/Importer 중 한국 주소를 가진 쪽.",
  "· direction    — 한국 측이 파는 계약이면 export, 사는 계약이면 import.",
  "· country      — 거래 상대방이 소재한 국가. 문서에 적힌 표기 그대로(한국어·영문·ISO 무관).",
  "· counterpartyName — 상대방 상호.",
  "· currency     — 계약 통화 표기 그대로 (USD, US$, 미화 등).",
  "· amount       — 계약 총액. 숫자 표기 그대로, 콤마 포함 가능. 단가가 아니라 총액이다.",
  "· paymentMethod— 결제 조건 문구 그대로 (예: 'Usance L/C 90 days', 'At sight L/C', 'T/T in advance', 'D/A 60 days', 'O/A 30 days').",
  "· shipDate     — 선적기일·최종선적일(latest date of shipment). 적힌 형식 그대로.",
  "· paymentDate  — 대금을 실제로 받는(주는) 만기일. 다음은 결제일이 **아니다**: L/C 개설기한, 신용장 유효기일(expiry), 서류제시기한, 계약일. 명시적 결제만기가 없으면 생략한다.",
  "· hsCode       — HS 코드 숫자.",
  "",
  "규칙:",
  "· 문서에 없는 필드는 **생략한다**. 추측하거나 오늘 날짜로 채우지 않는다.",
  "· value 는 판독한 원문 표기를 그대로 둔다. 날짜를 ISO 로 고치거나 통화기호를 떼지 않는다.",
  "· quote 는 그 값이 실제로 등장한 줄을 그대로 옮긴다.",
  "· confidence 는 글자 판독의 확실성이다. 흐리거나 손글씨면 낮춘다.",
].join("\n");

export interface ContractPage {
  /** data:image/...;base64,... */
  dataUrl: string;
}

export interface ContractInput {
  filename: string;
  pageCount: number;
  /** 텍스트 레이어가 있으면 그 줄들. 있으면 OCR 하지 않는다. */
  text?: string;
  /** 텍스트가 없을 때 읽을 페이지 이미지 */
  pages?: ContractPage[];
}

/**
 * 계약서 1건에서 등록 조건을 뽑는다.
 *
 * 텍스트 레이어가 충분하면 그것을 쓴다 — OCR 보다 정확하고 싸다.
 * 스캔본·사진처럼 텍스트가 없을 때만 이미지를 비전 모델에 넘긴다.
 */
export async function extractIntakeFromContract(
  input: ContractInput,
  onStep?: (key: "read" | "fields", note: string) => void,
): Promise<ContractIntakeResult> {
  const text = (input.text ?? "").trim();
  const useText = text.length >= 200;
  const pages = (input.pages ?? []).slice(0, env.doc.ocrMaxPages);

  if (!useText && pages.length === 0) {
    throw new IntakeReadError(
      "문서에서 글자를 찾지 못했습니다. 스캔본이라면 페이지가 이미지로 변환되지 않았을 수 있습니다.",
    );
  }

  onStep?.(
    "read",
    useText
      ? `텍스트 레이어 ${text.length.toLocaleString("ko-KR")}자`
      : `OCR 대상 ${pages.length}/${input.pageCount}페이지`,
  );

  const content: Record<string, unknown>[] = [
    {
      type: "input_text",
      text: useText
        ? `파일명: ${input.filename}\n\n본문:\n${text.slice(0, 60_000)}`
        : `파일명: ${input.filename}\n페이지 ${pages.length}장의 이미지다. 판독 후 조건을 추출하라.`,
    },
  ];
  if (!useText) {
    for (const page of pages) {
      content.push({ type: "input_image", image_url: page.dataUrl, detail: "high" });
    }
  }

  const response = await getOpenAI().responses.create({
    model: env.openai.ocrModel,
    instructions: INSTRUCTIONS,
    input: [{ role: "user", content: content as never }],
    text: {
      format: { type: "json_schema", name: "contract_intake", schema: EXTRACTION_SCHEMA, strict: true },
    },
    // OCR 은 판독 자체에 추론이 필요하다 — 추출용 최저 effort 로는 표가 뭉개진다
    reasoning: { effort: useText ? effortFor("extract") : "medium" },
    store: env.openai.store,
  });

  let parsed: { document_type?: string; fields?: RawField[] };
  try {
    parsed = JSON.parse(response.output_text) as typeof parsed;
  } catch {
    throw new IntakeReadError("판독 결과를 해석하지 못했습니다. 다시 시도해 주세요.");
  }

  const raw = (parsed.fields ?? []).filter((f) => f?.value?.trim());
  onStep?.("fields", `필드 ${raw.length}개 인식`);

  return normalizeIntake(raw, {
    source: useText ? "text" : "ocr",
    model: env.openai.ocrModel,
    pageCount: input.pageCount,
    readPages: useText ? input.pageCount : pages.length,
    documentType: parsed.document_type?.trim() || "미상",
  });
}

/**
 * 스캔본 페이지 이미지 → 원문 텍스트.
 *
 * 패키지 인입에서 쓴다. 문서 분류(classifyDocument)와 조건 추출은 둘 다 텍스트를 받으므로,
 * 스캔본도 한 번만 판독해 텍스트로 바꿔 두면 이후 경로가 텍스트 PDF 와 완전히 같아진다.
 * 좌표는 복원되지 않는다 — 그래서 이 문서는 교차검증(좌표 대조)에서 제외된다.
 */
export async function ocrPagesToText(pages: ContractPage[], filename: string): Promise<string> {
  if (pages.length === 0) return "";

  const response = await getOpenAI().responses.create({
    model: env.openai.ocrModel,
    instructions:
      "이미지의 글자를 그대로 옮겨 적는다(OCR).\n" +
      "· 줄바꿈과 항목 순서를 원문대로 유지한다.\n" +
      "· 표는 각 행을 한 줄로 적고 항목 사이를 공백으로 띄운다.\n" +
      "· 해석·요약·번역하지 않는다. 읽을 수 없는 글자는 ?로 둔다.",
    input: [
      {
        role: "user",
        content: [
          { type: "input_text", text: `파일명: ${filename}` },
          ...pages.slice(0, env.doc.ocrMaxPages).map((p) => ({
            type: "input_image" as const,
            image_url: p.dataUrl,
            detail: "high" as const,
          })),
        ] as never,
      },
    ],
    reasoning: { effort: "medium" },
    store: env.openai.store,
  });

  return response.output_text ?? "";
}

/** 판독 자체가 불가능한 입력 — 호출자가 사용자에게 그대로 보여준다 */
export class IntakeReadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IntakeReadError";
  }
}

/* ------------------------------------------------------------------ 정규화 */

/**
 * 모델 출력 → 폼이 받는 값.
 *
 * 여기서 실패한 값은 버린다. "그럴듯한 값"으로 폼을 채우면
 * 사용자는 그것이 계약서에서 나온 값이라고 믿는다.
 */
export function normalizeIntake(
  raw: RawField[],
  meta: ContractIntakeResult["meta"],
): ContractIntakeResult {
  const fields: Partial<Record<IntakeFieldName, IntakeFieldResult>> = {};
  const warnings: string[] = [];

  for (const item of raw) {
    const name = item.name as IntakeFieldName;
    if (!INTAKE_FIELDS.includes(name)) continue;

    const source = item.value.trim();
    const base = clampConfidence(item.confidence);
    const normalized = normalizeValue(name, source);
    if (!normalized) {
      warnings.push(`${LABEL[name]}: "${truncate(source)}" 를 해석하지 못해 비워 두었습니다.`);
      continue;
    }

    fields[name] = {
      value: normalized.value,
      raw: source,
      // 판독 신뢰도와 정규화 신뢰도를 곱한다 — 둘 중 하나만 흔들려도 확인 대상이 된다
      confidence: Number((base * normalized.factor).toFixed(3)),
      quote: (item.quote ?? "").trim().slice(0, 200) || source,
      note: normalized.note,
    };
  }

  // 방향이 안 잡혔으면 수출로 두되, 추측이므로 확인 대상에 남긴다
  if (!fields.direction) {
    fields.direction = {
      value: "export",
      raw: "",
      confidence: 0.4,
      quote: "",
      note: "문서에서 수출/수입을 판별하지 못해 수출로 두었습니다.",
    };
  }

  /**
   * 결제만기일 도출 — 서류에 날짜가 없을 때만.
   *
   * 모델에게는 "명시적 결제만기가 없으면 생략"을 지시한다. 유효기일·개설기한을
   * 결제일로 집는 순간 노출 기간이 통째로 틀어지기 때문이다.
   * 그런데 'AT SIGHT', '90 DAYS AFTER B/L DATE' 같은 문구는 선적일과 합치면
   * **결정적으로** 계산된다 — 추측이 아니라 규칙이다. 그래서 모델이 아니라 여기서
   * 계산하고, 무엇을 가정했는지 note 로 남겨 화면에 그대로 띄운다.
   */
  if (!fields.paymentDate && fields.paymentMethod && fields.shipDate) {
    const derived = derivePaymentDate(fields.paymentMethod, fields.shipDate);
    if (derived) {
      fields.paymentDate = derived;
      warnings.push(
        `예상 결제일은 서류에 적혀 있지 않아 결제조건에서 도출했습니다 (${derived.value}). ` +
          "실제 만기가 다르면 수정하세요.",
      );
    }
  }

  /**
   * 교차 점검 — 결제일이 선적일보다 빠른가.
   *
   * 계약서에는 결제만기 말고도 날짜가 여럿 적혀 있다(L/C 개설기한, 유효기일, 제시기한).
   * 모델이 그중 하나를 결제일로 집으면 값 자체는 멀쩡해 보이지만 현금흐름이 뒤집힌다.
   * 선수금 구조가 아닌 한 결제일은 선적일 이후이므로, 어긋나면 확인을 받는다.
   */
  const ship = fields.shipDate?.value;
  const pay = fields.paymentDate?.value;
  const inconsistent = Boolean(ship && pay && pay < ship);
  if (inconsistent) {
    fields.paymentDate = {
      ...fields.paymentDate!,
      confidence: Math.min(fields.paymentDate!.confidence, 0.4),
      note: "선적일보다 빠릅니다. L/C 개설기한·유효기일을 결제일로 읽었을 수 있습니다.",
    };
    warnings.push(
      `예상 결제일(${pay})이 선적일(${ship})보다 빠릅니다. 선수금 구조가 아니라면 확인이 필요합니다.`,
    );
  }

  const missing = REQUIRED_INTAKE_FIELDS.filter((name) => !fields[name]);
  const lowConfidence = (Object.keys(fields) as IntakeFieldName[]).filter(
    (name) => fields[name]!.confidence < env.doc.lowConfidenceThreshold,
  );
  // 필수값이 다 있고, 그 필수값들이 확인 대상이 아닐 때만 자동 진행한다.
  // 선택값(HS 코드 등)의 낮은 신뢰도까지 진행을 막지는 않는다 —
  // 다만 날짜 앞뒤가 뒤집힌 것처럼 **계산 결과를 뒤집는** 모순은 선택값이라도 막는다.
  const requiredShaky = lowConfidence.filter((name) =>
    (REQUIRED_INTAKE_FIELDS as string[]).includes(name),
  );

  return {
    fields,
    missing,
    lowConfidence,
    ready: missing.length === 0 && requiredShaky.length === 0 && !inconsistent,
    warnings,
    meta,
  };
}

/**
 * 결제조건 문구 + 선적일 → 결제만기일.
 *
 * 도출하지 않는 경우를 분명히 둔다:
 *  · 선불(in advance) — 선적 며칠 전인지는 문구로 알 수 없다
 *  · 문구에 기간도 일람불 표시도 없는 경우 (예: "By L/C")
 * 도출한 값은 언제나 note 를 달고 나간다. 가정을 숨기면 사용자는 그 값이
 * 계약서에서 나온 값이라고 믿는다.
 */
function derivePaymentDate(
  terms: IntakeFieldResult,
  shipDate: IntakeFieldResult,
): IntakeFieldResult | null {
  const text = `${terms.raw} ${terms.quote}`.toUpperCase();
  const base = Date.parse(`${shipDate.value}T00:00:00Z`);
  if (!Number.isFinite(base)) return null;

  // 선불은 선적 이후가 아니다 — 기산 기준이 다르므로 도출 대상에서 뺀다
  if (/ADVANCE|선불|PREPAY/.test(text)) return null;

  const plus = (days: number, basis: string): IntakeFieldResult => ({
    value: new Date(base + days * 86_400_000).toISOString().slice(0, 10),
    raw: terms.raw,
    // 판독은 결제조건 줄에서 왔다. 도출이 한 단계 더해졌으므로 그만큼만 낮춘다.
    confidence: Number(Math.min(terms.confidence, 0.9).toFixed(3)),
    quote: terms.quote || terms.raw,
    note:
      `서류에 결제만기일이 없어 결제조건에서 도출했습니다 — ` +
      `선적일 ${shipDate.value} + ${days}일 (${basis}).`,
  });

  const period = text.match(/(\d{1,3})\s*(?:DAYS?|일)/);
  if (period) {
    const days = Number(period[1]);
    if (days > 0 && days <= 360) {
      return plus(days, `"${period[0].trim()}" · 기산일은 선적일로 봅니다`);
    }
  }

  if (/AT\s*SIGHT|일람불/.test(text)) {
    const days = env.doc.presentationPeriodDefault;
    return plus(days, `일람불 — 선적 후 서류제시기간 ${days}일 뒤 결제로 봅니다`);
  }

  return null;
}

const LABEL: Record<IntakeFieldName, string> = {
  companyName: "기업명",
  direction: "거래 유형",
  country: "거래 상대국",
  counterpartyName: "거래처명",
  currency: "통화",
  amount: "거래금액",
  paymentMethod: "결제 방식",
  shipDate: "예상 선적일",
  paymentDate: "예상 결제일",
  hsCode: "HS 코드",
};

export function intakeLabel(name: IntakeFieldName): string {
  return LABEL[name];
}

interface Normalized {
  value: string;
  /** 신뢰도 가중치 — 정규화가 애매했으면 1 미만 */
  factor: number;
  note?: string;
}

function normalizeValue(name: IntakeFieldName, source: string): Normalized | null {
  switch (name) {
    case "direction":
      return normalizeDirection(source);
    case "currency":
      return normalizeCurrency(source);
    case "amount":
      return normalizeAmount(source);
    case "paymentMethod":
      return normalizePaymentMethod(source);
    case "shipDate":
    case "paymentDate":
      return normalizeDate(source);
    case "hsCode":
      return normalizeHsCode(source);
    case "country":
      return normalizeCountry(source);
    default:
      return { value: source.replace(/\s+/g, " ").slice(0, 120), factor: 1 };
  }
}

function normalizeDirection(source: string): Normalized | null {
  const s = source.toLowerCase();
  if (/export|수출|seller|매도/.test(s)) return { value: "export", factor: 1 };
  if (/import|수입|buyer|매수/.test(s)) return { value: "import", factor: 1 };
  return null;
}

/** 표기가 제각각인 통화를 ISO 4217 로 —"US$", "미화", "달러" 가 전부 온다 */
const CURRENCY_ALIAS: Record<string, string> = {
  "US$": "USD", "USD$": "USD", $: "USD", 달러: "USD", 미화: "USD", 미불: "USD", "미국 달러": "USD",
  "€": "EUR", 유로: "EUR", "¥": "JPY", 엔: "JPY", 엔화: "JPY", 일본엔: "JPY",
  "元": "CNY", 위안: "CNY", 위안화: "CNY", RMB: "CNY", "₩": "KRW", 원: "KRW", 원화: "KRW",
};

function normalizeCurrency(source: string): Normalized | null {
  const s = source.trim();
  const iso = s.toUpperCase().match(/\b(USD|EUR|JPY|CNY|KRW|GBP|AUD|CAD|CHF|HKD|SGD|VND|THB|INR)\b/);
  if (iso) return { value: iso[1], factor: 1 };

  for (const [alias, code] of Object.entries(CURRENCY_ALIAS)) {
    if (s.toUpperCase().includes(alias.toUpperCase())) return { value: code, factor: 0.9 };
  }
  return null;
}

function normalizeAmount(source: string): Normalized | null {
  // "USD 480,000.00", "US$480,000", "금 사십팔만 달러(USD480,000)" 등에서 숫자만 남긴다
  const match = source.replace(/\s/g, "").match(/(\d[\d,]*(?:\.\d+)?)/);
  if (!match) return null;
  const value = Number(match[1].replace(/,/g, ""));
  if (!Number.isFinite(value) || value <= 0) return null;
  return { value: String(value), factor: 1 };
}

/**
 * 결제 문구 → 상품 규칙이 쓰는 enum.
 *
 * 순서가 곧 우선순위다. 특히:
 *  · usance 가 sight 보다 먼저다 — "Usance L/C" 에도 sight 조항이 붙는다.
 *  · D/P·D/A 가 sight 보다 먼저다 — "D/P at sight" 는 신용장이 아니라 추심이다.
 *    (이걸 뒤집으면 무신용장 거래가 L/C 로 등록돼 이행확률·상품후보가 통째로 어긋난다)
 */
const PAYMENT_RULES: { re: RegExp; value: PaymentMethod }[] = [
  { re: /usance|기한부|유전스|deferred|acceptance\s*l\/?c/i, value: "LC_USANCE" },
  { re: /\bd\/?a\b|인수인도|documents?\s+against\s+acceptance/i, value: "DA" },
  { re: /\bd\/?p\b|지급인도|documents?\s+against\s+payment/i, value: "DP" },
  { re: /at\s*sight|일람불|sight\s*l\/?c|l\/?c\s*at\s*sight/i, value: "LC_SIGHT" },
  { re: /advance|선수금|사전송금|prepay|in\s*advance|cwo/i, value: "TT_ADVANCE" },
  { re: /\bo\/?a\b|open\s*account|사후송금/i, value: "OA" },
  { re: /\bt\/?t\b|telegraphic|전신환/i, value: "OA" },
  // 조건 없이 "L/C" 만 적힌 계약서가 흔하다 — 기한부/일람불이 갈리므로 마지막에 둔다
  { re: /l\/?c|letter\s+of\s+credit|신용장/i, value: "LC_SIGHT" },
];

function normalizePaymentMethod(source: string): Normalized | null {
  for (const rule of PAYMENT_RULES) {
    if (!rule.re.test(source)) continue;
    // "L/C" 뿐이라 기한 조건을 못 읽은 경우는 확인 대상으로 내린다
    const bare = rule.value === "LC_SIGHT" && !/sight|일람/i.test(source);
    return {
      value: rule.value,
      factor: bare ? 0.5 : 1,
      note: bare ? "L/C 로만 적혀 있어 일람불로 두었습니다. 기한부라면 바꿔 주세요." : undefined,
    };
  }
  return null;
}

const MONTHS: Record<string, number> = {
  JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6,
  JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12,
};

/**
 * 무역서류의 날짜는 형식이 통일돼 있지 않다.
 * 2026-03-15 / 2026.03.15 / 15 MAR 2026 / MAR 15, 2026 / 15/03/2026 / 2026년 3월 15일
 *
 * 숫자만 있고 둘 다 12 이하인 슬래시 표기(03/04/2026)는 DD/MM 과 MM/DD 를 가릴 수 없다.
 * 유럽·아시아 무역문서 관행대로 DD/MM 으로 읽되 **신뢰도를 깎아** 확인을 받게 한다.
 */
function normalizeDate(source: string): Normalized | null {
  const s = source.trim().toUpperCase();

  // ISO / 점·슬래시로 구분된 YYYY 선행
  const iso = s.match(/(\d{4})[-./년\s]+(\d{1,2})[-./월\s]+(\d{1,2})/);
  if (iso) return iso8601(+iso[1], +iso[2], +iso[3]);

  // 15 MAR 2026 / 15MAR26
  const dmy = s.match(/(\d{1,2})\s*[-./\s]?\s*([A-Z]{3})[A-Z]*\s*[-./,\s]?\s*(\d{2,4})/);
  if (dmy && MONTHS[dmy[2]]) return iso8601(fullYear(+dmy[3]), MONTHS[dmy[2]], +dmy[1]);

  // MAR 15, 2026
  const mdy = s.match(/([A-Z]{3})[A-Z]*\s*[-./\s]?\s*(\d{1,2})\s*[-./,\s]+\s*(\d{2,4})/);
  if (mdy && MONTHS[mdy[1]]) return iso8601(fullYear(+mdy[3]), MONTHS[mdy[1]], +mdy[2]);

  // 숫자 3조각 — 연도가 뒤에 온다
  const num = s.match(/(\d{1,2})[-./](\d{1,2})[-./](\d{2,4})/);
  if (num) {
    const [a, b, year] = [+num[1], +num[2], fullYear(+num[3])];
    if (a > 12 && b <= 12) return iso8601(year, b, a);
    if (b > 12 && a <= 12) return iso8601(year, a, b);
    const parsed = iso8601(year, b, a); // DD/MM 관행
    return parsed
      ? { ...parsed, factor: 0.5, note: "일/월 순서가 문서에서 확정되지 않아 DD/MM 으로 읽었습니다." }
      : null;
  }

  return null;
}

function fullYear(y: number): number {
  return y >= 100 ? y : y + 2000;
}

function iso8601(year: number, month: number, day: number): Normalized | null {
  if (!(year >= 2000 && year <= 2100)) return null;
  if (!(month >= 1 && month <= 12)) return null;
  if (!(day >= 1 && day <= 31)) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  // 2월 31일 같은 값은 롤오버되므로 되돌려 확인한다
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return { value: date.toISOString().slice(0, 10), factor: 1 };
}

function normalizeHsCode(source: string): Normalized | null {
  const digits = source.replace(/\D/g, "");
  if (digits.length < 6 || digits.length > 10) return null;
  return { value: digits, factor: 1 };
}

/**
 * 국가는 폼이 자유 입력을 받으므로 원문을 그대로 넘겨도 동작한다.
 * 다만 등록 시 ISO 로 해석되지 않으면 국가위험 축이 보류되므로,
 * 여기서 미리 해석해 보고 실패하면 신뢰도를 깎아 사용자 확인을 받는다.
 */
function normalizeCountry(source: string): Normalized | null {
  const cleaned = source.replace(/\s+/g, " ").trim().slice(0, 60);
  if (!cleaned) return null;
  const iso = resolveCountryInput(cleaned);
  if (iso) return { value: cleaned, factor: 1 };

  // 주소 한 줄이 통째로 온 경우 — 마지막 토큰이 국가인 경우가 많다
  const tail = cleaned.split(/[,·]/).map((s) => s.trim()).filter(Boolean).pop();
  if (tail && resolveCountryInput(tail)) {
    return { value: tail, factor: 0.85, note: `주소에서 국가만 분리했습니다: "${truncate(cleaned)}"` };
  }
  return {
    value: cleaned,
    factor: 0.5,
    note: "국가를 ISO 코드로 해석하지 못했습니다. 국가위험 축이 보류될 수 있습니다.",
  };
}

function clampConfidence(value: number): number {
  if (!Number.isFinite(value)) return 0.5;
  return Math.min(1, Math.max(0, value));
}

function truncate(value: string, max = 40): string {
  return value.length > max ? `${value.slice(0, max)}…` : value;
}
