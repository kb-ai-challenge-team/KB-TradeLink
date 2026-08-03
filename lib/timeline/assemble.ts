/**
 * 타임라인 입력 조립 — 화면·챗·인계 PDF 가 공유하는 단 하나의 경로.
 *
 * `buildTimeline()` 은 순수 함수이므로 어디서 날짜가 왔는지 모른다.
 * "어디서 날짜를 가져오는가"는 전부 여기 모인다:
 *   업로드된 L/C·계약서에서 추출된 필드 > 거래 등록 시 입력값
 *
 * 세 소비자가 다른 조립을 하면 챗이 화면과 다른 기한을 말하게 된다.
 *
 * ★ 이전에는 fixture(`demoCommercial`)가 기본값이었다. 그래서 사용자가 어떤 거래를
 *   만들어도 선적기한이 2026-09-18 로 고정됐고, 후보·순노출도 데모 거래의 것이었다.
 *   이제 twin 하나만 읽는다.
 */
import { normalizeDate, normalizeDays } from "@/lib/documents/normalize";
import type { DealTwin, TradeDocument } from "@/lib/models/deal-twin";
import { buildTimeline, type TimelineCommercial, type TimelineResult } from "./build";

function field(docs: TradeDocument[], docType: string, name: string): string | null {
  const doc = docs.find((d) => d.docType === docType);
  const f = doc?.fields.find((x) => x.name === name);
  return f?.rawValue ?? null;
}

/**
 * 업로드된 문서에서 상거래 날짜를 뽑는다.
 * 추출되지 않은 필드는 채우지 않는다 — 기준값으로 조용히 메우면
 * 사용자가 올린 문서와 화면의 기한이 달라진다.
 */
export function commercialFromDocuments(docs: TradeDocument[]): TimelineCommercial | null {
  if (docs.length === 0) return null;

  const shipment = field(docs, "LETTER_OF_CREDIT", "latest_shipment_date");
  const expiry = field(docs, "LETTER_OF_CREDIT", "expiry_date");
  const period = field(docs, "LETTER_OF_CREDIT", "presentation_period");
  const contract = field(docs, "CONTRACT", "contract_date");

  const commercial: TimelineCommercial = {
    contractDate: contract ? normalizeDate(contract) : null,
    latestShipmentDate: shipment ? normalizeDate(shipment) : null,
    lcExpiryDate: expiry ? normalizeDate(expiry) : null,
    presentationPeriodDays: period ? normalizeDays(period) : null,
    // 결제예정일은 어느 문서에도 날짜로 적혀 있지 않다 (조건만 있다).
    // 계산 근거가 없으므로 문서 기반 조립에서는 비워 둔다.
    expectedPaymentDate: null,
    evidenceIds: ["DOC-EXTRACT"],
  };

  const hasAny =
    commercial.latestShipmentDate || commercial.lcExpiryDate || commercial.contractDate;
  return hasAny ? commercial : null;
}

export interface AssembleOptions {
  twin: DealTwin;
  /** 순노출 — 결제 기한 설명에만 쓰인다 */
  netExposure?: { amount: number; currency: string } | null;
  now?: Date;
}

export interface AssembledTimeline extends TimelineResult {
  /** 날짜가 업로드 문서에서 왔는가, 등록 입력에서 왔는가 */
  source: "uploaded_documents" | "deal_intake";
}

/**
 * twin 하나로 타임라인을 만든다.
 *
 * 날짜 우선순위: 문서 추출값 > 등록 입력값.
 * 신용장이 실제 이행 문서이므로 폼에 적은 예정일보다 L/C 44C/31D 가 우선한다.
 * 두 값이 다르면 Document Guard 가 불일치로 잡을 일이지, 여기서 조용히 덮을 일이 아니다.
 */
export function assembleTimeline(options: AssembleOptions): AssembledTimeline {
  const twin = options.twin;
  const fromDocs = commercialFromDocuments(twin.documents ?? []);

  const commercial: TimelineCommercial = {
    contractDate: fromDocs?.contractDate ?? twin.commercial.contractDate ?? null,
    latestShipmentDate: fromDocs?.latestShipmentDate ?? twin.commercial.latestShipmentDate ?? null,
    lcExpiryDate: fromDocs?.lcExpiryDate ?? twin.commercial.lcExpiryDate ?? null,
    presentationPeriodDays:
      fromDocs?.presentationPeriodDays ?? twin.commercial.presentationPeriodDays ?? null,
    // 결제예정일은 문서에 없다 — 등록 입력이 유일한 출처다
    expectedPaymentDate: twin.commercial.expectedPaymentDate ?? null,
    evidenceIds: fromDocs ? ["DOC-EXTRACT"] : ["DEAL-INTAKE"],
  };

  const result = buildTimeline(
    {
      commercial,
      discrepancies: twin.discrepancies ?? [],
      candidates: (twin.candidates ?? []).filter((c) => c.eligible),
      netExposure: options.netExposure ?? null,
    },
    options.now,
  );

  return { ...result, source: fromDocs ? "uploaded_documents" : "deal_intake" };
}
