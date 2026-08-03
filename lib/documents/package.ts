/**
 * 서류 패키지 점검 — 무엇이 있고 무엇이 없는가.
 *
 * 등록 화면에서 zip 하나를 받아 분석까지 넘어가려면 "이 패키지로 분석이 되는가"를
 * 먼저 판정해야 한다. 그런데 **필요한 서류는 거래 단계마다 다르다.**
 *
 * 선적 전에는 상업송장·선하증권이 존재하지 않는다. 4종 고정으로 요구하면
 * 정상 거래가 등록조차 되지 않는다. 그래서 단계를 먼저 추정하고 그 단계의 필수만 막는다.
 *
 *   계약 체결 → [계약서]                        ← 등록 가능
 *   신용장 개설 → [계약서 + 신용장]              ← L/C 거래는 여기서부터 필수
 *   선적 완료  → [+ 상업송장 + 선하증권]         ← 교차검증 12종이 온전히 도는 시점
 *
 * 판정은 결정적이다. 모델에게 "필요한 서류가 뭐야"를 묻지 않는다.
 */
import type { DocType, PaymentMethod } from "@/lib/models/deal-twin";

/** 패키지가 어느 단계의 서류 묶음인가 */
export type PackageStage = "contract" | "lc_issued" | "shipped";

export interface DocRequirement {
  docType: DocType;
  label: string;
  /** 없으면 분석으로 넘어가지 않는다 */
  required: boolean;
  /** 왜 필요한지 — 화면에 그대로 쓴다 */
  reason: string;
}

export interface PackageCheck {
  stage: PackageStage;
  stageLabel: string;
  requirements: DocRequirement[];
  /** 필수인데 없는 것 */
  missing: DocRequirement[];
  /** 있으면 좋은데 없는 것 (막지 않는다) */
  optionalMissing: DocRequirement[];
  present: DocType[];
  /** 분류하지 못한 파일 이름 */
  unclassified: string[];
  /** 필수 누락이 없다 = 분석으로 넘어가도 된다 */
  complete: boolean;
  /** 교차검증 12종이 온전히 돌 수 있는가 (신용장·송장·선하증권이 다 있는가) */
  crossCheckReady: boolean;
}

export const DOC_LABEL: Record<DocType, string> = {
  CONTRACT: "수출입계약서",
  LETTER_OF_CREDIT: "신용장 (MT700)",
  COMMERCIAL_INVOICE: "상업송장",
  BILL_OF_LADING: "선하증권",
  PACKING_LIST: "포장명세서",
  INSURANCE_CERT: "보험증권",
  PO: "구매주문서",
  OTHER: "기타",
};

const LC_METHODS: PaymentMethod[] = ["LC_SIGHT", "LC_USANCE"];

const STAGE_LABEL: Record<PackageStage, string> = {
  contract: "계약 체결 단계",
  lc_issued: "신용장 개설 단계",
  shipped: "선적 완료 단계",
};

/**
 * 패키지에 실제로 들어 있는 서류로 단계를 추정한다.
 *
 * 사용자에게 "지금 몇 단계입니까"를 묻지 않는 이유: 서류가 곧 답이다.
 * 선하증권이 들어 있으면 선적은 이미 끝난 것이고, 없는데 있다고 우길 이유가 없다.
 */
export function inferStage(present: DocType[]): PackageStage {
  if (present.includes("BILL_OF_LADING") || present.includes("COMMERCIAL_INVOICE")) return "shipped";
  if (present.includes("LETTER_OF_CREDIT")) return "lc_issued";
  return "contract";
}

/**
 * 이 패키지로 분석을 시작할 수 있는가.
 *
 * @param present      분류에 성공한 서류 유형
 * @param paymentMethod 계약서에서 읽은 결제방식 (없으면 L/C 여부를 단정하지 않는다)
 */
export function checkPackage(
  present: DocType[],
  paymentMethod: PaymentMethod | undefined,
  unclassified: string[] = [],
): PackageCheck {
  const has = (t: DocType) => present.includes(t);
  const stage = inferStage(present);
  const isLc = paymentMethod ? LC_METHODS.includes(paymentMethod) : has("LETTER_OF_CREDIT");

  const requirements: DocRequirement[] = [
    {
      docType: "CONTRACT",
      label: DOC_LABEL.CONTRACT,
      // 신용장이 있으면 거래조건을 거기서 읽을 수 있다 — 계약서 부재로 막지 않는다
      required: !has("LETTER_OF_CREDIT"),
      reason: "거래 조건(당사자·금액·결제조건·선적기일)의 출처입니다.",
    },
    {
      docType: "LETTER_OF_CREDIT",
      label: DOC_LABEL.LETTER_OF_CREDIT,
      // L/C 거래인데 개설 이후 단계라면 신용장 없이는 아무것도 대조할 수 없다
      required: isLc && stage !== "contract",
      reason: isLc
        ? "신용장 거래입니다. 교차검증 12종이 모두 신용장을 기준으로 대조합니다."
        : "신용장 거래가 아니면 필요하지 않습니다.",
    },
    {
      docType: "COMMERCIAL_INVOICE",
      label: DOC_LABEL.COMMERCIAL_INVOICE,
      required: stage === "shipped",
      reason:
        stage === "shipped"
          ? "선적 후 단계입니다. 금액·통화·당사자 대조에 필요합니다."
          : "선적 후에 발행됩니다. 지금은 없어도 됩니다.",
    },
    {
      docType: "BILL_OF_LADING",
      label: DOC_LABEL.BILL_OF_LADING,
      required: stage === "shipped",
      reason:
        stage === "shipped"
          ? "선적 후 단계입니다. 선적기일·제시기한 판정의 기준일이 여기서 나옵니다."
          : "선적 후에 발행됩니다. 지금은 없어도 됩니다.",
    },
    {
      docType: "PACKING_LIST",
      label: DOC_LABEL.PACKING_LIST,
      required: false,
      reason: "수량·중량 대조에 쓰입니다. 없으면 해당 규칙만 건너뜁니다.",
    },
    {
      docType: "INSURANCE_CERT",
      label: DOC_LABEL.INSURANCE_CERT,
      required: false,
      reason: "CIF·CIP 조건이면 부보 금액 확인에 쓰입니다.",
    },
  ];

  const missing = requirements.filter((r) => r.required && !has(r.docType));
  const optionalMissing = requirements.filter((r) => !r.required && !has(r.docType));

  return {
    stage,
    stageLabel: STAGE_LABEL[stage],
    requirements,
    missing,
    optionalMissing,
    present,
    unclassified,
    complete: missing.length === 0,
    crossCheckReady:
      has("LETTER_OF_CREDIT") && has("COMMERCIAL_INVOICE") && has("BILL_OF_LADING"),
  };
}
