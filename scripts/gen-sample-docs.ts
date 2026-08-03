/**
 * 시연 3케이스의 무역서류 생성. `pnpm run docs:generate`
 *
 * 실제 기업 문서는 쓸 수 없으므로 가상 거래 문서를 만든다.
 * 케이스 구성은 scripts/seed-showcase.ts 의 대표 거래 3건과 1:1로 대응한다.
 *
 *   case1-vietnam    L/C Usance · 서류 4종 · 불일치를 심어둔 케이스   → VERIFY
 *   case2-cuba       O/A · 신용장이 없는 케이스 (서류 3종)           → HALTED (제재)
 *   case3-indonesia  L/C Sight · 조건이 전부 맞는 케이스 (서류 4종)   → ANALYZE
 *
 * ⚠️ 중요: 불일치를 하드코딩하지 않는다.
 *    문서에 값을 심어두고 규칙 엔진이 실제로 찾아내게 한다.
 *    심사위원이 "다른 문서를 넣어봐도 되나요?"라고 물으면 동작해야 한다.
 *
 * 케이스 2·3 은 "값을 심지 않은" 쪽이 증거다 —
 * 정상 서류에서 불일치가 0건으로 나와야 케이스 1 의 4건이 진짜 탐지임이 증명된다.
 *
 * 케이스별 의도:
 *   case1  Critical  B/L 선적일(09-20) > L/C latest shipment(09-18)
 *          Critical  제시기한(선적+21일) > L/C 유효기일
 *          Critical  L/C 46A 요구서류(포장명세서) 미제시 — LLM 추출일 때만 탐지
 *          High      Invoice Incoterms(CIF) != L/C Incoterms(FOB)
 *          Medium    수익자 주소 표기 차이 (L/C vs Invoice)
 *   case2  L/C 부재 → 신용장 기준 규칙 9종은 적용 자체가 안 된다.
 *          남은 규칙(제시기간·형식)에서도 불일치 0건 — 정지 사유는 서류가 아니라 OFAC 제재다.
 *   case3  전 조건 일치 → 불일치 0건. 블록 없이 헤지·금융후보까지 가는 경로.
 */
import { mkdir, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { PDFDocument, StandardFonts, rgb } from "pdf-lib";

const OUT_DIR = fileURLToPath(new URL("../data/documents/", import.meta.url));
/** 브라우저 pdf.js 가 직접 fetch 할 수 있도록 공개 경로에도 둔다 */
const PUBLIC_DIR = fileURLToPath(new URL("../public/documents/", import.meta.url));

const PAGE = { width: 595, height: 842 }; // A4
const MARGIN = 48;
const LINE = 13.2;
const SIZE = 8.6;

async function makePdf(lines: string[], title: string): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(title);
  const font = await pdf.embedFont(StandardFonts.Courier);

  let page = pdf.addPage([PAGE.width, PAGE.height]);
  let y = PAGE.height - MARGIN;

  for (const line of lines) {
    if (y < MARGIN) {
      page = pdf.addPage([PAGE.width, PAGE.height]);
      y = PAGE.height - MARGIN;
    }
    if (line.trim()) {
      // 표준 폰트는 WinAnsi 만 인코딩할 수 있다. 무역서류는 영문이므로 문제되지 않지만,
      // 실수로 비ASCII 가 들어가면 조용히 깨지는 대신 즉시 실패하게 둔다.
      if (/[^\x20-\xFF]/.test(line)) {
        throw new Error(`표준 폰트로 인코딩할 수 없는 문자: ${line}`);
      }
      page.drawText(line, { x: MARGIN, y, size: SIZE, font, color: rgb(0.06, 0.08, 0.1) });
    }
    y -= LINE;
  }

  return pdf.save();
}

interface DocSpec {
  file: string;
  /** 분류 기대값 — 생성 직후 docs:check 가 실제 분류 결과와 대조한다 */
  docType: string;
  label: string;
  title: string;
  lines: string[];
}

interface SampleCase {
  id: string;
  label: string;
  docs: DocSpec[];
  /**
   * 문서에 인쇄한 날짜. 매니페스트에 실어 seed:showcase 가 등록 정보로 쓴다.
   * 등록 정보와 서류가 다르면 병합 단계가 "등록 정보와 서류가 다릅니다"를 올린다 —
   * 진짜 기능이지만, 여기서 날짜를 따로 적으면 없는 불일치를 만들어낸다.
   */
  dates: {
    contractDate: string;
    latestShipmentDate: string;
    lcExpiryDate?: string;
    /** 결제조건에서 도출한 예상 입금일 (B/L 일자 + 유센스 일수) */
    expectedPaymentDate: string;
  };
  /** 추출 정확도 평가용 정답 라벨 (07 §7) */
  gold: Record<string, Record<string, string>>;
  /** 규칙 엔진이 찾아내야 하는 불일치 (없으면 빈 배열 — 그 자체가 기대값이다) */
  expectedDiscrepancies: { ruleId: string; severity: string; note: string; llmOnly?: boolean }[];
  /** 케이스가 무엇을 증명하는지 — gold-labels.json 에 남긴다 */
  intent: string;
}

const SPECIMEN = (kind: string) =>
  `*** SPECIMEN - KB AI Challenge demo. Not a genuine ${kind}. ***`;

// ── 케이스 1 · 베트남 K-뷰티 (L/C Usance · 불일치 4건) ────────────────────────
const VN = {
  lcNumber: "M04D1J1S26090001",
  issuingBank: "VIETCOMBANK, HANOI",
  applicant: "HANOI BEAUTY TRADING JSC",
  beneficiary: "K-BEAUTY GLOBAL CO., LTD.",
  amount: "250,000.00",
  currency: "USD",
  contractNo: "KBG-VN-2026-081",
  vessel: "SUNNY STAR V.2609E",
  portLoad: "BUSAN, KOREA",
  portDischarge: "HAIPHONG, VIETNAM",
  goods: "SUN CREAM SPF50+ PA++++, 20,000 PCS",
};

const VN_CONTRACT = [
  "EXPORT SALES CONTRACT",
  "",
  `Contract No.        : ${VN.contractNo}`,
  "Contract Date       : 2026-07-10",
  "",
  `Seller              : ${VN.beneficiary}`,
  "                      417, Yeongdong-daero, Gangnam-gu, Seoul, Republic of Korea",
  `Buyer               : ${VN.applicant}`,
  "                      25 Ly Thuong Kiet, Hoan Kiem, Hanoi, Vietnam",
  "",
  `Commodity           : ${VN.goods}`,
  "HS Code             : 3304.99",
  `Total Amount        : ${VN.currency} ${VN.amount}`,
  "Unit Price          : USD 12.50 PER PC",
  "Trade Terms         : FOB BUSAN",
  "Payment Terms       : IRREVOCABLE L/C AT 90 DAYS AFTER B/L DATE",
  "",
  "ARTICLE 5. SHIPMENT",
  "  Shipment shall be effected on or before 2026-09-28.",
  "  Partial shipment is not allowed. Transshipment is not allowed.",
  `  Port of Loading   : ${VN.portLoad}`,
  `  Port of Discharge : ${VN.portDischarge}`,
  "",
  "ARTICLE 6. DOCUMENTS",
  "  Signed commercial invoice in triplicate",
  "  Full set of clean on board ocean bill of lading",
  "  Packing list in duplicate",
  "",
  "ARTICLE 9. GOVERNING RULES",
  "  This contract is subject to Incoterms 2020 and UCP 600.",
  "",
  SPECIMEN("trade contract"),
];

const VN_LETTER_OF_CREDIT = [
  "SWIFT MT700  ISSUE OF A DOCUMENTARY CREDIT",
  "",
  "27  : SEQUENCE OF TOTAL              : 1/1",
  "40A : FORM OF DOCUMENTARY CREDIT     : IRREVOCABLE",
  `20  : DOCUMENTARY CREDIT NUMBER      : ${VN.lcNumber}`,
  "31C : DATE OF ISSUE                  : 260715",
  "40E : APPLICABLE RULES               : UCP LATEST VERSION",
  "31D : DATE AND PLACE OF EXPIRY       : 261010 REPUBLIC OF KOREA",
  `50  : APPLICANT                      : ${VN.applicant}`,
  "                                       25 LY THUONG KIET, HOAN KIEM, HANOI, VIETNAM",
  `59  : BENEFICIARY                    : ${VN.beneficiary}`,
  "                                       417 YEONGDONG-DAERO, GANGNAM-GU, SEOUL, REPUBLIC OF KOREA",
  `32B : CURRENCY CODE, AMOUNT          : ${VN.currency} ${VN.amount}`,
  "39A : PERCENTAGE CREDIT AMOUNT TOL.  : 05/05",
  "41D : AVAILABLE WITH ... BY ...      : ANY BANK BY NEGOTIATION",
  "42C : DRAFTS AT ...                  : 90 DAYS AFTER B/L DATE",
  "42A : DRAWEE                         : VIETCOMBANK HANOI",
  "43P : PARTIAL SHIPMENTS              : PROHIBITED",
  "43T : TRANSHIPMENT                   : PROHIBITED",
  `44E : PORT OF LOADING                : ${VN.portLoad}`,
  `44F : PORT OF DISCHARGE              : ${VN.portDischarge}`,
  "44C : LATEST DATE OF SHIPMENT        : 260918",
  "45A : DESCRIPTION OF GOODS",
  `      ${VN.goods}`,
  "      TRADE TERMS: FOB BUSAN INCOTERMS 2020",
  "46A : DOCUMENTS REQUIRED",
  "      SIGNED COMMERCIAL INVOICE IN TRIPLICATE",
  "      FULL SET OF CLEAN ON BOARD OCEAN BILL OF LADING",
  "      PACKING LIST IN DUPLICATE",
  "47A : ADDITIONAL CONDITIONS",
  "      ALL DOCUMENTS MUST BEAR THE CREDIT NUMBER",
  "48  : PERIOD FOR PRESENTATION        : WITHIN 21 DAYS AFTER SHIPMENT DATE",
  "49  : CONFIRMATION INSTRUCTIONS      : WITHOUT",
  `78  : INSTRUCTIONS TO BANK           : ${VN.issuingBank}`,
  "",
  SPECIMEN("letter of credit"),
];

const VN_INVOICE = [
  "COMMERCIAL INVOICE",
  "",
  "Invoice No.         : KBG-INV-2609-014",
  "Invoice Date        : 2026-09-21",
  `L/C No.             : ${VN.lcNumber}`,
  `Contract No.        : ${VN.contractNo}`,
  "",
  `Seller / Beneficiary: ${VN.beneficiary}`,
  // ⚠️ MEDIUM: L/C 59 의 표기와 다르다 (Gangnam-gu 생략, 국가명 축약)
  "                      417 Yeongdong-daero, Gangnam, Seoul, Korea",
  `Buyer / Applicant   : ${VN.applicant}`,
  "                      25 Ly Thuong Kiet, Hoan Kiem, Hanoi, Vietnam",
  "",
  `Vessel              : ${VN.vessel}`,
  `Port of Loading     : ${VN.portLoad}`,
  `Port of Discharge   : ${VN.portDischarge}`,
  // ⚠️ HIGH: L/C 45A 는 FOB BUSAN 인데 여기는 CIF HAIPHONG
  "Trade Terms         : CIF HAIPHONG INCOTERMS 2020",
  "",
  "DESCRIPTION OF GOODS",
  `  ${VN.goods}`,
  "  HS CODE 3304.99",
  "",
  "  QUANTITY          : 20,000 PCS",
  "  UNIT PRICE        : USD 12.50 PER PC",
  `  TOTAL AMOUNT      : ${VN.currency} ${VN.amount}`,
  "",
  "We hereby certify that the goods are of Republic of Korea origin.",
  "",
  SPECIMEN("invoice"),
];

const VN_BILL_OF_LADING = [
  "OCEAN BILL OF LADING",
  "",
  "B/L No.             : SNKO2609E00417",
  `Shipper             : ${VN.beneficiary}`,
  "                      417 Yeongdong-daero, Gangnam-gu, Seoul, Republic of Korea",
  "Consignee           : TO THE ORDER OF VIETCOMBANK, HANOI",
  `Notify Party        : ${VN.applicant}`,
  "",
  `Vessel / Voyage     : ${VN.vessel}`,
  `Port of Loading     : ${VN.portLoad}`,
  `Port of Discharge   : ${VN.portDischarge}`,
  // ⚠️ CRITICAL: L/C 44C latest shipment 260918 보다 2일 늦다
  "Shipped on Board    : 2026-09-20",
  "Place of Issue      : BUSAN, KOREA",
  "Date of Issue       : 2026-09-20",
  "",
  "MARKS AND NUMBERS   : K-BEAUTY / HANOI / NO.1-400",
  `Description         : ${VN.goods}`,
  "No. of Packages     : 400 CARTONS",
  "Gross Weight        : 4,820.00 KGS",
  "Measurement         : 28.400 CBM",
  "",
  "Freight             : PREPAID",
  "CLEAN ON BOARD",
  "",
  SPECIMEN("bill of lading"),
];

// ── 케이스 2 · 쿠바 (O/A · 신용장 없음) ──────────────────────────────────────
//
// 결제조건이 O/A 라 신용장이 존재하지 않는다. 서류는 계약서·송장·선하증권 3종이고,
// 신용장을 기준으로 대조하는 규칙 9종은 "적용 안 됨"이 정답이다.
// 이 거래가 멈추는 이유는 서류가 아니라 거래처(OFAC SDN)다.
const CU = {
  contractNo: "HBC-CU-2026-042",
  seller: "HANBIT COSMETIC CO., LTD.",
  sellerAddress: "88, Digital-ro 33-gil, Guro-gu, Seoul, Republic of Korea",
  buyer: "AEROCARIBBEAN AIRLINES",
  buyerAddress: "Calle 23 No. 64, Vedado, Havana, Cuba",
  amount: "120,000.00",
  currency: "USD",
  vessel: "CARIBE TRADER V.2608W",
  portLoad: "BUSAN, KOREA",
  portDischarge: "HAVANA, CUBA",
  goods: "FACIAL MASK SHEET, 24,000 PCS",
};

const CU_CONTRACT = [
  "EXPORT SALES CONTRACT",
  "",
  `Contract No.        : ${CU.contractNo}`,
  "Contract Date       : 2026-07-21",
  "",
  `Seller              : ${CU.seller}`,
  `                      ${CU.sellerAddress}`,
  `Buyer               : ${CU.buyer}`,
  `                      ${CU.buyerAddress}`,
  "",
  `Commodity           : ${CU.goods}`,
  "HS Code             : 3304.99",
  `Total Amount        : ${CU.currency} ${CU.amount}`,
  "Unit Price          : USD 5.00 PER PC",
  "Trade Terms         : CFR HAVANA",
  "Payment Terms       : OPEN ACCOUNT 60 DAYS AFTER B/L DATE",
  "",
  "ARTICLE 5. SHIPMENT",
  "  Shipment shall be effected on or before 2026-08-30.",
  "  Partial shipment is not allowed. Transshipment is allowed.",
  `  Port of Loading   : ${CU.portLoad}`,
  `  Port of Discharge : ${CU.portDischarge}`,
  "",
  "ARTICLE 6. DOCUMENTS",
  "  Signed commercial invoice in triplicate",
  "  Full set of clean on board ocean bill of lading",
  "",
  "ARTICLE 9. GOVERNING RULES",
  "  This contract is subject to Incoterms 2020.",
  "  No documentary credit is opened for this transaction.",
  "",
  SPECIMEN("trade contract"),
];

const CU_INVOICE = [
  "COMMERCIAL INVOICE",
  "",
  "Invoice No.         : HBC-INV-2608-007",
  "Invoice Date        : 2026-08-31",
  `Contract No.        : ${CU.contractNo}`,
  "",
  `Seller              : ${CU.seller}`,
  `                      ${CU.sellerAddress}`,
  `Buyer               : ${CU.buyer}`,
  `                      ${CU.buyerAddress}`,
  "",
  `Vessel              : ${CU.vessel}`,
  `Port of Loading     : ${CU.portLoad}`,
  `Port of Discharge   : ${CU.portDischarge}`,
  "Trade Terms         : CFR HAVANA INCOTERMS 2020",
  "",
  "DESCRIPTION OF GOODS",
  `  ${CU.goods}`,
  "  HS CODE 3304.99",
  "",
  "  QUANTITY          : 24,000 PCS",
  "  UNIT PRICE        : USD 5.00 PER PC",
  `  TOTAL AMOUNT      : ${CU.currency} ${CU.amount}`,
  "",
  "Payment due 60 days after bill of lading date, by telegraphic transfer.",
  "We hereby certify that the goods are of Republic of Korea origin.",
  "",
  SPECIMEN("invoice"),
];

const CU_BILL_OF_LADING = [
  "OCEAN BILL OF LADING",
  "",
  "B/L No.             : HJCU2608W00251",
  `Shipper             : ${CU.seller}`,
  `                      ${CU.sellerAddress}`,
  `Consignee           : ${CU.buyer}`,
  `Notify Party        : ${CU.buyer}`,
  "",
  `Vessel / Voyage     : ${CU.vessel}`,
  `Port of Loading     : ${CU.portLoad}`,
  `Port of Discharge   : ${CU.portDischarge}`,
  "Shipped on Board    : 2026-08-28",
  "Place of Issue      : BUSAN, KOREA",
  "Date of Issue       : 2026-08-28",
  "",
  "MARKS AND NUMBERS   : HANBIT / HAVANA / NO.1-240",
  `Description         : ${CU.goods}`,
  "No. of Packages     : 240 CARTONS",
  "Gross Weight        : 2,640.00 KGS",
  "Measurement         : 16.800 CBM",
  "",
  "Freight             : PREPAID",
  "CLEAN ON BOARD",
  "",
  SPECIMEN("bill of lading"),
];

// ── 케이스 3 · 인도네시아 (L/C Sight · 전 조건 일치) ─────────────────────────
//
// 심어둔 오류가 하나도 없다. 규칙 12종을 전부 돌려도 불일치 0건이어야 한다.
// 케이스 1 의 4건이 "항상 뭔가를 잡는 척"이 아니라는 반증 케이스다.
const ID = {
  lcNumber: "IDMD26100000431",
  issuingBank: "BANK MANDIRI, JAKARTA",
  applicant: "PT SURYA MANUFAKTUR INDONESIA",
  applicantAddress: "JL. RAYA BEKASI KM 27, BEKASI, INDONESIA",
  beneficiary: "DAESUNG PRECISION CO., LTD.",
  // ⚠️ 주소는 한 줄에 들어가는 길이로 유지한다. SWIFT 라인은 들여쓰기가 39칸이라
  //    길면 페이지 밖으로 나가고, 그러면 뒷부분이 추출되지 않아 없던 표기 차이가 생긴다.
  //    번지 숫자를 앞에 두지 않는 것도 같은 이유다 — 추출이 한 토큰을 흘리면
  //    같은 주소인데 표기 차이(Medium)가 뜬다. 정상 케이스는 그런 흔들림이 없어야 한다.
  beneficiaryAddress: "GONGDAN-RO 3-GIL, SEONGSAN-GU, CHANGWON, KOREA",
  amount: "430,000.00",
  currency: "USD",
  contractNo: "DSP-ID-2026-207",
  vessel: "SURYA EXPRESS V.2610S",
  portLoad: "BUSAN, KOREA",
  portDischarge: "TANJUNG PRIOK, INDONESIA",
  goods: "INJECTION MOULDING MACHINE DSP-450T, 2 UNITS",
};

const ID_CONTRACT = [
  "EXPORT SALES CONTRACT",
  "",
  `Contract No.        : ${ID.contractNo}`,
  "Contract Date       : 2026-07-16",
  "",
  `Seller              : ${ID.beneficiary}`,
  "                      Gongdan-ro 3-gil, Seongsan-gu, Changwon, Korea",
  `Buyer               : ${ID.applicant}`,
  "                      Jl. Raya Bekasi KM 27, Bekasi, Indonesia",
  "",
  `Commodity           : ${ID.goods}`,
  "HS Code             : 8477.10",
  `Total Amount        : ${ID.currency} ${ID.amount}`,
  "Unit Price          : USD 215,000.00 PER UNIT",
  "Trade Terms         : CIF TANJUNG PRIOK",
  "Payment Terms       : IRREVOCABLE L/C AT SIGHT",
  "",
  "ARTICLE 5. SHIPMENT",
  "  Shipment shall be effected on or before 2026-10-04.",
  "  Partial shipment is not allowed. Transshipment is not allowed.",
  `  Port of Loading   : ${ID.portLoad}`,
  `  Port of Discharge : ${ID.portDischarge}`,
  "",
  "ARTICLE 6. DOCUMENTS",
  "  Signed commercial invoice in triplicate",
  "  Full set of clean on board ocean bill of lading",
  "  Marine insurance policy for 110 percent of invoice value",
  "",
  "ARTICLE 9. GOVERNING RULES",
  "  This contract is subject to Incoterms 2020 and UCP 600.",
  "",
  SPECIMEN("trade contract"),
];

const ID_LETTER_OF_CREDIT = [
  "SWIFT MT700  ISSUE OF A DOCUMENTARY CREDIT",
  "",
  "27  : SEQUENCE OF TOTAL              : 1/1",
  "40A : FORM OF DOCUMENTARY CREDIT     : IRREVOCABLE",
  `20  : DOCUMENTARY CREDIT NUMBER      : ${ID.lcNumber}`,
  "31C : DATE OF ISSUE                  : 260720",
  "40E : APPLICABLE RULES               : UCP LATEST VERSION",
  // 선적(10-02) + 제시기간 15일 = 10-17. 유효기일에 열흘 여유를 둔다 —
  // 제시기간을 못 읽어 기본값 21일로 떨어져도 기한 내여야 정상 케이스가 유지된다.
  "31D : DATE AND PLACE OF EXPIRY       : 261027 REPUBLIC OF KOREA",
  `50  : APPLICANT                      : ${ID.applicant}`,
  `                                       ${ID.applicantAddress}`,
  `59  : BENEFICIARY                    : ${ID.beneficiary}`,
  `                                       ${ID.beneficiaryAddress}`,
  `32B : CURRENCY CODE, AMOUNT          : ${ID.currency} ${ID.amount}`,
  "39A : PERCENTAGE CREDIT AMOUNT TOL.  : 05/05",
  "41D : AVAILABLE WITH ... BY ...      : ANY BANK BY NEGOTIATION",
  "42C : DRAFTS AT ...                  : AT SIGHT",
  "42A : DRAWEE                         : BANK MANDIRI JAKARTA",
  "43P : PARTIAL SHIPMENTS              : PROHIBITED",
  "43T : TRANSHIPMENT                   : PROHIBITED",
  `44E : PORT OF LOADING                : ${ID.portLoad}`,
  `44F : PORT OF DISCHARGE              : ${ID.portDischarge}`,
  "44C : LATEST DATE OF SHIPMENT        : 261004",
  "45A : DESCRIPTION OF GOODS",
  `      ${ID.goods}`,
  "      TRADE TERMS: CIF TANJUNG PRIOK INCOTERMS 2020",
  "46A : DOCUMENTS REQUIRED",
  "      SIGNED COMMERCIAL INVOICE IN TRIPLICATE",
  "      FULL SET OF CLEAN ON BOARD OCEAN BILL OF LADING",
  "      MARINE INSURANCE POLICY FOR 110 PCT OF INVOICE VALUE",
  "47A : ADDITIONAL CONDITIONS",
  "      ALL DOCUMENTS MUST BEAR THE CREDIT NUMBER",
  "48  : PERIOD FOR PRESENTATION        : WITHIN 15 DAYS AFTER SHIPMENT DATE",
  "49  : CONFIRMATION INSTRUCTIONS      : WITHOUT",
  `78  : INSTRUCTIONS TO BANK           : ${ID.issuingBank}`,
  "",
  SPECIMEN("letter of credit"),
];

const ID_INVOICE = [
  "COMMERCIAL INVOICE",
  "",
  "Invoice No.         : DSP-INV-2610-031",
  "Invoice Date        : 2026-10-05",
  `L/C No.             : ${ID.lcNumber}`,
  `Contract No.        : ${ID.contractNo}`,
  "",
  `Seller / Beneficiary: ${ID.beneficiary}`,
  // L/C 59 의 주소 표기와 완전히 같다 — 표기 차이 규칙이 걸리지 않아야 한다
  `                      ${ID.beneficiaryAddress}`,
  `Buyer / Applicant   : ${ID.applicant}`,
  `                      ${ID.applicantAddress}`,
  "",
  `Vessel              : ${ID.vessel}`,
  `Port of Loading     : ${ID.portLoad}`,
  `Port of Discharge   : ${ID.portDischarge}`,
  "Trade Terms         : CIF TANJUNG PRIOK INCOTERMS 2020",
  "",
  "DESCRIPTION OF GOODS",
  `  ${ID.goods}`,
  "  HS CODE 8477.10",
  "",
  "  QUANTITY          : 2 UNITS",
  "  UNIT PRICE        : USD 215,000.00 PER UNIT",
  `  TOTAL AMOUNT      : ${ID.currency} ${ID.amount}`,
  "",
  "We hereby certify that the goods are of Republic of Korea origin.",
  "",
  SPECIMEN("invoice"),
];

const ID_BILL_OF_LADING = [
  "OCEAN BILL OF LADING",
  "",
  "B/L No.             : HMMU2610S00112",
  `Shipper             : ${ID.beneficiary}`,
  `                      ${ID.beneficiaryAddress}`,
  "Consignee           : TO THE ORDER OF BANK MANDIRI, JAKARTA",
  `Notify Party        : ${ID.applicant}`,
  "",
  `Vessel / Voyage     : ${ID.vessel}`,
  `Port of Loading     : ${ID.portLoad}`,
  `Port of Discharge   : ${ID.portDischarge}`,
  // L/C 44C(261004) 이전 — 기한 내 선적이다
  "Shipped on Board    : 2026-10-02",
  "Place of Issue      : BUSAN, KOREA",
  "Date of Issue       : 2026-10-02",
  "",
  "MARKS AND NUMBERS   : DAESUNG / JAKARTA / NO.1-2",
  `Description         : ${ID.goods}`,
  "No. of Packages     : 2 CRATES",
  "Gross Weight        : 24,600.00 KGS",
  "Measurement         : 96.400 CBM",
  "",
  "Freight             : PREPAID",
  "CLEAN ON BOARD",
  "",
  SPECIMEN("bill of lading"),
];

const CASES: SampleCase[] = [
  {
    id: "case1-vietnam",
    label: "① 베트남 K-뷰티 수출 — L/C Usance · 불일치를 심어둔 케이스",
    dates: {
      contractDate: "2026-07-10",
      latestShipmentDate: "2026-09-18",
      lcExpiryDate: "2026-10-10",
      // 42C 90 DAYS AFTER B/L DATE · B/L 2026-09-20
      expectedPaymentDate: "2026-12-19",
    },
    intent: "규칙 엔진이 Critical 2 · High 1 · Medium 1 을 실제로 찾아내는지 검증한다.",
    docs: [
      { file: "01_export_contract.pdf", docType: "CONTRACT", label: "수출계약서", title: "Export Sales Contract", lines: VN_CONTRACT },
      { file: "02_letter_of_credit.pdf", docType: "LETTER_OF_CREDIT", label: "신용장 (MT700)", title: "SWIFT MT700 Letter of Credit", lines: VN_LETTER_OF_CREDIT },
      { file: "03_commercial_invoice.pdf", docType: "COMMERCIAL_INVOICE", label: "상업송장", title: "Commercial Invoice", lines: VN_INVOICE },
      { file: "04_bill_of_lading.pdf", docType: "BILL_OF_LADING", label: "선하증권", title: "Ocean Bill of Lading", lines: VN_BILL_OF_LADING },
    ],
    gold: {
      CONTRACT: {
        contract_no: "KBG-VN-2026-081",
        contract_date: "2026-07-10",
        amount: "250,000.00",
        currency: "USD",
        incoterms: "FOB",
        shipment_date: "2026-09-28",
        port_of_loading: "BUSAN, KOREA",
        port_of_discharge: "HAIPHONG, VIETNAM",
      },
      LETTER_OF_CREDIT: {
        lc_number: "M04D1J1S26090001",
        issuing_bank: "VIETCOMBANK, HANOI",
        applicant: "HANOI BEAUTY TRADING JSC",
        beneficiary: "K-BEAUTY GLOBAL CO., LTD.",
        amount: "250,000.00",
        currency: "USD",
        tolerance: "05/05",
        expiry_date: "261010",
        latest_shipment_date: "260918",
        presentation_period: "21",
        incoterms: "FOB",
        port_of_loading: "BUSAN, KOREA",
        port_of_discharge: "HAIPHONG, VIETNAM",
        partial_shipment: "PROHIBITED",
        transshipment: "PROHIBITED",
      },
      COMMERCIAL_INVOICE: {
        invoice_no: "KBG-INV-2609-014",
        invoice_date: "2026-09-21",
        seller: "K-BEAUTY GLOBAL CO., LTD.",
        buyer: "HANOI BEAUTY TRADING JSC",
        amount: "250,000.00",
        currency: "USD",
        incoterms: "CIF",
        quantity: "20,000",
        unit_price: "12.50",
      },
      BILL_OF_LADING: {
        bl_number: "SNKO2609E00417",
        shipped_on_board_date: "2026-09-20",
        shipper: "K-BEAUTY GLOBAL CO., LTD.",
        consignee: "TO THE ORDER OF VIETCOMBANK, HANOI",
        port_of_loading: "BUSAN, KOREA",
        port_of_discharge: "HAIPHONG, VIETNAM",
        vessel: "SUNNY STAR V.2609E",
      },
    },
    expectedDiscrepancies: [
      {
        ruleId: "DOC.CRIT.SHIPMENT_AFTER_LATEST",
        severity: "critical",
        note: "B/L 2026-09-20 > L/C 44C 260918",
      },
      {
        // 심어둔 날짜에서 파생된 진짜 양성:
        // 선적 09-20 + 제시기간 21일 = 10-11 > L/C 유효기일 261010
        ruleId: "DOC.CRIT.EXPIRY_PASSED",
        severity: "critical",
        note: "제시기한 2026-10-11 > L/C expiry 2026-10-10",
      },
      {
        // L/C 46A 가 포장명세서를 요구하는데 제시 서류에 없다.
        // 46A 는 라벨 다음 줄부터 값이 이어져 정규식 추출기가 읽지 못한다 — LLM 추출일 때만 뜬다.
        ruleId: "DOC.CRIT.MISSING_REQUIRED_DOC",
        severity: "critical",
        note: "L/C 46A 요구서류 중 포장명세서 미제시",
        llmOnly: true,
      },
      {
        ruleId: "DOC.HIGH.INCOTERMS_MISMATCH",
        severity: "high",
        note: "Invoice CIF vs L/C FOB",
      },
      {
        ruleId: "DOC.MED.ADDRESS_MISMATCH",
        severity: "medium",
        note: "수익자 주소 표기 차이 (Gangnam-gu 생략)",
      },
    ],
  },
  {
    id: "case2-cuba",
    label: "② 쿠바 수출 — O/A · 신용장이 없는 케이스",
    dates: {
      contractDate: "2026-07-21",
      latestShipmentDate: "2026-08-30",
      // OPEN ACCOUNT 60 DAYS AFTER B/L DATE · B/L 2026-08-28
      expectedPaymentDate: "2026-10-27",
    },
    intent:
      "신용장이 없으면 L/C 기준 규칙 9종은 적용되지 않는다. " +
      "남은 규칙에서도 불일치 0건 — 이 거래가 멈추는 이유는 서류가 아니라 OFAC 제재다.",
    docs: [
      { file: "01_export_contract.pdf", docType: "CONTRACT", label: "수출계약서", title: "Export Sales Contract", lines: CU_CONTRACT },
      { file: "02_commercial_invoice.pdf", docType: "COMMERCIAL_INVOICE", label: "상업송장", title: "Commercial Invoice", lines: CU_INVOICE },
      { file: "03_bill_of_lading.pdf", docType: "BILL_OF_LADING", label: "선하증권", title: "Ocean Bill of Lading", lines: CU_BILL_OF_LADING },
    ],
    gold: {
      CONTRACT: {
        contract_no: "HBC-CU-2026-042",
        contract_date: "2026-07-21",
        amount: "120,000.00",
        currency: "USD",
        incoterms: "CFR",
        shipment_date: "2026-08-30",
        port_of_loading: "BUSAN, KOREA",
        port_of_discharge: "HAVANA, CUBA",
      },
      COMMERCIAL_INVOICE: {
        invoice_no: "HBC-INV-2608-007",
        invoice_date: "2026-08-31",
        seller: "HANBIT COSMETIC CO., LTD.",
        buyer: "AEROCARIBBEAN AIRLINES",
        amount: "120,000.00",
        currency: "USD",
        incoterms: "CFR",
        quantity: "24,000",
        unit_price: "5.00",
      },
      BILL_OF_LADING: {
        bl_number: "HJCU2608W00251",
        shipped_on_board_date: "2026-08-28",
        shipper: "HANBIT COSMETIC CO., LTD.",
        consignee: "AEROCARIBBEAN AIRLINES",
        port_of_loading: "BUSAN, KOREA",
        port_of_discharge: "HAVANA, CUBA",
        vessel: "CARIBE TRADER V.2608W",
      },
    },
    expectedDiscrepancies: [],
  },
  {
    id: "case3-indonesia",
    label: "③ 인도네시아 기계 수출 — L/C Sight · 전 조건 일치",
    dates: {
      contractDate: "2026-07-16",
      latestShipmentDate: "2026-10-04",
      lcExpiryDate: "2026-10-27",
      // 일람불 — 서류제시(Invoice 2026-10-05) 후 은행 처리기간 1주를 본다
      expectedPaymentDate: "2026-10-12",
    },
    intent:
      "심어둔 오류가 없다. 규칙 12종을 전부 돌려도 불일치 0건이어야 한다 — " +
      "케이스 1 의 탐지가 '항상 뭔가를 잡는 척'이 아님을 보이는 반증 케이스다.",
    docs: [
      { file: "01_export_contract.pdf", docType: "CONTRACT", label: "수출계약서", title: "Export Sales Contract", lines: ID_CONTRACT },
      { file: "02_letter_of_credit.pdf", docType: "LETTER_OF_CREDIT", label: "신용장 (MT700)", title: "SWIFT MT700 Letter of Credit", lines: ID_LETTER_OF_CREDIT },
      { file: "03_commercial_invoice.pdf", docType: "COMMERCIAL_INVOICE", label: "상업송장", title: "Commercial Invoice", lines: ID_INVOICE },
      { file: "04_bill_of_lading.pdf", docType: "BILL_OF_LADING", label: "선하증권", title: "Ocean Bill of Lading", lines: ID_BILL_OF_LADING },
    ],
    gold: {
      CONTRACT: {
        contract_no: "DSP-ID-2026-207",
        contract_date: "2026-07-16",
        amount: "430,000.00",
        currency: "USD",
        incoterms: "CIF",
        shipment_date: "2026-10-04",
        port_of_loading: "BUSAN, KOREA",
        port_of_discharge: "TANJUNG PRIOK, INDONESIA",
      },
      LETTER_OF_CREDIT: {
        lc_number: "IDMD26100000431",
        issuing_bank: "BANK MANDIRI, JAKARTA",
        applicant: "PT SURYA MANUFAKTUR INDONESIA",
        beneficiary: "DAESUNG PRECISION CO., LTD.",
        amount: "430,000.00",
        currency: "USD",
        tolerance: "05/05",
        expiry_date: "261027",
        latest_shipment_date: "261004",
        presentation_period: "15",
        incoterms: "CIF",
        port_of_loading: "BUSAN, KOREA",
        port_of_discharge: "TANJUNG PRIOK, INDONESIA",
        partial_shipment: "PROHIBITED",
        transshipment: "PROHIBITED",
      },
      COMMERCIAL_INVOICE: {
        invoice_no: "DSP-INV-2610-031",
        invoice_date: "2026-10-05",
        seller: "DAESUNG PRECISION CO., LTD.",
        buyer: "PT SURYA MANUFAKTUR INDONESIA",
        amount: "430,000.00",
        currency: "USD",
        incoterms: "CIF",
        quantity: "2",
        unit_price: "215,000.00",
      },
      BILL_OF_LADING: {
        bl_number: "HMMU2610S00112",
        shipped_on_board_date: "2026-10-02",
        shipper: "DAESUNG PRECISION CO., LTD.",
        consignee: "TO THE ORDER OF BANK MANDIRI, JAKARTA",
        port_of_loading: "BUSAN, KOREA",
        port_of_discharge: "TANJUNG PRIOK, INDONESIA",
        vessel: "SURYA EXPRESS V.2610S",
      },
    },
    expectedDiscrepancies: [],
  },
];

async function main() {
  // 케이스별 디렉터리로 다시 만든다. 한 폴더에 3케이스가 섞이면
  // docs:check 가 서로 다른 거래의 신용장·송장을 교차검증해 버린다.
  for (const dir of [OUT_DIR, PUBLIC_DIR]) {
    await mkdir(dir, { recursive: true });
  }

  const manifest = [];

  for (const sample of CASES) {
    const dataDir = `${OUT_DIR}${sample.id}/`;
    const publicDir = `${PUBLIC_DIR}${sample.id}/`;
    await rm(dataDir, { recursive: true, force: true });
    await rm(publicDir, { recursive: true, force: true });
    await mkdir(dataDir, { recursive: true });
    await mkdir(publicDir, { recursive: true });

    console.log(`\n▸ ${sample.label}`);

    for (const doc of sample.docs) {
      const bytes = await makePdf(doc.lines, doc.title);
      await writeFile(new URL(doc.file, `file://${dataDir}`), bytes);
      await writeFile(new URL(doc.file, `file://${publicDir}`), bytes);
      console.log(
        `  ${doc.file.padEnd(28)} ${doc.docType.padEnd(18)} ${doc.lines.length}줄 · ${(bytes.length / 1024).toFixed(1)}KB`,
      );
    }

    await writeFile(
      new URL("gold-labels.json", `file://${dataDir}`),
      JSON.stringify(
        {
          case: sample.id,
          label: sample.label,
          intent: sample.intent,
          fields: sample.gold,
          expectedDiscrepancies: sample.expectedDiscrepancies,
        },
        null,
        2,
      ),
    );
    console.log(
      `  ${"gold-labels.json".padEnd(28)} 필드 정답 + 기대 불일치 ${sample.expectedDiscrepancies.length}건`,
    );

    manifest.push({
      id: sample.id,
      label: sample.label,
      intent: sample.intent,
      dates: sample.dates,
      documents: sample.docs.map((d) => ({ file: d.file, docType: d.docType, label: d.label })),
    });
  }

  // 소비자(docs:check · seed:showcase · journey:check)가 문서 목록을 각자
  // 하드코딩하면 케이스를 추가할 때마다 어긋난다. 목록의 출처를 하나로 둔다.
  await writeFile(
    new URL("cases.json", `file://${OUT_DIR}`),
    JSON.stringify({ generatedAt: new Date().toISOString(), cases: manifest }, null, 2),
  );

  console.log(`\n✓ 케이스 ${CASES.length}종 생성 완료 (오류는 문서 안에 심었을 뿐, 탐지는 규칙 엔진이 한다)\n`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
