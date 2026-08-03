/**
 * 시연용 **수입** 거래 패키지 생성. `pnpm run docs:import`
 *
 * 등록 화면에 그 자리에서 올릴 zip 하나를 만든다. 계약서·신용장·상업송장·선하증권
 * 4종이 한 거래(SJG-JP-2026-207)를 이룬다.
 *
 * 왜 수입건을 따로 만드는가 —
 * 등록된 거래도, data/documents 의 채점 케이스 3종도, data/inputs 의 입력 패키지도
 * **전부 수출이다.** 수출만 있으면 방향이 바뀔 때 무엇이 달라지는지 보이지 않는다.
 * 수입 거래에서만 켜지는 경로가 실제로 있다:
 *
 *   · 관세율 근거 (lib/evidence/reference.ts)  — direction === "import" 일 때만 조회한다.
 *     11,759행을 적재해 두고 지금까지 한 번도 화면에 뜬 적이 없다.
 *   · 수입 전용 상품 2종 (수입신용장 개설 · Payment Usance) — 수출 거래에서는 항상 배제된다.
 *   · 신용장의 당사자가 뒤집힌다 — 개설은행이 우리 은행(KB)이고 우리가 applicant 다.
 *     수출 케이스가 "상대방 서류의 하자"를 잡는다면, 여기서 잡히는 건 **우리 개설 오류**다.
 *
 * data/documents 의 채점 3케이스와는 별개 거래다 (그쪽에 섞으면 계약서가 2건이 되어
 * docs:check 의 교차검증 결과가 오염된다). 같은 이유로 data/inputs 에 둔다.
 *
 * 값은 심되 탐지 결과를 하드코딩하지 않는다. 규칙 엔진이 스스로 판단한다.
 * 심어둔 것 (수출 입력 패키지 HSP-VN-2026-114 와 겹치지 않는 규칙을 고른다):
 *   Critical  B/L 본선적재 2026-07-31 > L/C 44C 최종선적일 2026-07-26 (5일 초과)
 *   High      Invoice CIF vs L/C 45A CFR — 우리가 개설 신청을 CFR 로 냈다
 *   Medium    수익자 주소 표기 차이 (L/C 에만 우편번호 541-0041)
 *   Low       날짜 표기 형식 차이 (Invoice 31-JUL-2026 vs B/L 2026-07-31)
 *
 * 날짜는 시연 시점(2026-08-01) 기준으로 앞뒤가 맞게 잡았다.
 * 선적은 끝났고(과거), 서류제시 기한과 결제만기는 아직 남아 있다(미래) —
 * 즉 **지금 조건변경·하자수락을 요청해야 하는 거래**다. 기한이 전부 지난 거래를
 * 올리면 일정 탭이 비고, 전부 미래면 B/L 이 미래에 발행된 서류가 된다.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { zipSync } from "fflate";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";

const OUT_DIR = fileURLToPath(new URL("../data/inputs/", import.meta.url));
/** 시연 당일 브라우저로 내려받을 수 있게 공개 경로에도 둔다 */
const PUBLIC_DIR = fileURLToPath(new URL("../public/samples/", import.meta.url));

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
      // 표준 폰트는 WinAnsi 만 인코딩한다. 비ASCII 가 섞이면 조용히 깨지는 대신 즉시 실패시킨다.
      if (/[^\x20-\xFF]/.test(line)) {
        throw new Error(`표준 폰트로 인코딩할 수 없는 문자: ${line}`);
      }
      page.drawText(line, { x: MARGIN, y, size: SIZE, font, color: rgb(0.06, 0.08, 0.1) });
    }
    y -= LINE;
  }

  return pdf.save();
}

/**
 * 거래 전제 — 도쿄발 부산향 스킨케어 완제품 수입.
 *
 * 항구는 normalizePort 소사전에 있는 것으로 고른다 (JPTYO / KRPUS).
 * 사전에 없는 항구를 쓰면 항구 규칙이 조용히 강등되어 데모에서 아무 일도 안 일어난다.
 * (유럽 항로를 쓰지 않은 이유가 이것이다 — LE HAVRE 는 사전에 없다.)
 *
 * HS 3304.99-1000 을 쓰는 이유는 관세율표에서 이 계열만 세율이 여러 종이기 때문이다.
 * 나머지 11,313개 HS 는 세율이 1행뿐이라 "만료된 협정세율을 조회 단계에서 잘라냈다"는
 * 근거가 화면에 뜨지 않는다. 3304 계열은 유효 29종 + 만료 2종(FEU1·FGB1, 2026-06-30)이다.
 *
 * 통화는 JPY 다. USD 로 두면 환율 축이 **틀린 값으로** 판정된다 —
 * 수입 거래는 순노출이 0 으로 계산되어(lib/quant/exposure.ts) 환위험 점수가
 * exposure_floor 0.15 배로 깎인 채 조용히 표시된다. JPY 는 시계열이 없어
 * 축이 사유와 함께 **보류**된다. 틀린 숫자보다 보류가 정직하다.
 */
const DEAL = {
  contractNo: "SJG-JP-2026-207",
  lcNumber: "M0416-2607-KB0392",
  issuingBank: "KOOKMIN BANK, SEOUL, KOREA",
  advisingBank: "MUFG BANK, LTD., OSAKA",
  // 우리 회사 — 수입 거래에서는 applicant / buyer 다 (수출 케이스와 정확히 반대)
  buyer: "SEJUNG GLOBAL CO., LTD.",
  buyerAddress: "236 TEHERAN-RO, GANGNAM-GU, SEOUL, KOREA",
  // 상대방 — 신용장 수익자
  seller: "KANAZAWA BIOCOSME CO., LTD.",
  // L/C 59 표기: 우편번호를 포함한다
  sellerAddress: "3-14-8 KITAHAMA, CHUO-KU, OSAKA 541-0041, JAPAN",
  // Invoice 표기: 우편번호가 빠졌다 — 같은 법인이지만 표기가 다르다 (Medium)
  sellerAddressInvoice: "3-14-8 KITAHAMA, CHUO-KU, OSAKA, JAPAN",
  vessel: "ONE HARMONY V.026E",
  amount: "68,400,000.00",
  currency: "JPY",
  portLoad: "TOKYO, JAPAN",
  portDischarge: "BUSAN, KOREA",
  goods: "SKIN CARE SERUM, CERAMIDE COMPLEX 30ML, 15,000 SETS",
  hsCode: "3304.99-1000",
};

/**
 * ⚠️ 라벨 규칙과 충돌하지 않게 쓴다 (lib/documents/extract.ts LABELS):
 *  · `seller`·`buyer` 는 /^SELLER/i · /^BUYER/i 로 줄 첫 단어를 본다
 *    → 본문은 "The Seller shall ..." · "The Buyer shall ..." 로 시작한다
 *  · `amount` 는 /TOTAL AMOUNT/ 첫 매칭 줄을 쓴다 → 헤더에만 한 번 등장시킨다
 *  · `shipment_date` 는 "SHIPMENT SHALL BE EFFECTED" 문구를 앵커로 삼는다
 *  · 분류기 마커는 /SALES CONTRACT|EXPORT CONTRACT|PURCHASE CONTRACT/ 다
 *    → 제목을 "IMPORT PURCHASE CONTRACT" 로 둔다 (IMPORT CONTRACT 만으로는 매칭되지 않는다)
 */
const CONTRACT = [
  "IMPORT PURCHASE CONTRACT",
  "",
  `Contract No.        : ${DEAL.contractNo}`,
  "Contract Date       : 2026-06-18",
  "Place of Contract   : Seoul, Republic of Korea",
  "",
  `Seller              : ${DEAL.seller}`,
  "                      3-14-8 Kitahama, Chuo-ku, Osaka 541-0041, Japan",
  "                      Corporate No. 4120001059317",
  `Buyer               : ${DEAL.buyer}`,
  "                      236 Teheran-ro, Gangnam-gu, Seoul, Republic of Korea",
  "                      Business Reg. No. 214-88-51902",
  "",
  "ARTICLE 1. GOODS",
  `Commodity           : ${DEAL.goods}`,
  `HS Code             : ${DEAL.hsCode}`,
  "Specification       : CERAMIDE NP 2.0 PCT, MODEL KBC-SR30, 30 ML PER BOTTLE",
  "Country of Origin   : Japan",
  "",
  "ARTICLE 2. PRICE",
  "Unit Price          : JPY 4,560.00 PER SET",
  `Total Amount        : ${DEAL.currency} ${DEAL.amount}`,
  "Trade Terms         : CIF BUSAN INCOTERMS 2020",
  "",
  "ARTICLE 3. PAYMENT",
  "Payment Terms       : IRREVOCABLE L/C 90 DAYS USANCE FROM B/L DATE",
  "Payment Due Date    : 2026-10-24",
  "  The Buyer shall establish an irrevocable documentary credit in favour of the",
  "  Seller through Kookmin Bank no later than 2026-07-10.",
  "  The draft shall be drawn at 90 days after the on board date of the bill of",
  "  lading. The due date above is calculated from the latest date of shipment.",
  "",
  "ARTICLE 4. SHIPMENT",
  "  Shipment shall be effected on or before 2026-07-26.",
  "  Partial shipment is not allowed. Transshipment is not allowed.",
  `  Port of Loading   : ${DEAL.portLoad}`,
  `  Port of Discharge : ${DEAL.portDischarge}`,
  "  Presentation of documents shall be made within 21 days after shipment.",
  "",
  "ARTICLE 5. DOCUMENTS",
  "  Signed commercial invoice in triplicate",
  "  Full set of clean on board ocean bill of lading made out to the order of the",
  "  issuing bank, marked freight prepaid",
  "  Packing list in duplicate",
  "  Marine insurance policy in duplicate, endorsed in blank",
  "  Certificate of origin issued by the Japan Chamber of Commerce and Industry",
  "",
  "ARTICLE 6. INSURANCE",
  "  As the trade terms are CIF, the Seller shall arrange marine cargo insurance",
  "  covering 110 percent of the invoice value, Institute Cargo Clauses (A).",
  "",
  "ARTICLE 7. INSPECTION",
  "  Inspection shall be carried out by the Seller at the port of loading. The",
  "  Buyer may appoint an independent surveyor at its own cost.",
  "",
  "ARTICLE 8. QUALITY AND CLAIM",
  "  The goods shall conform to the Korean Cosmetics Act and the import quality",
  "  inspection of the Ministry of Food and Drug Safety. Any claim by the Buyer",
  "  shall be made in writing within 30 days after arrival at the port of",
  "  discharge, supported by a survey report.",
  "",
  "ARTICLE 9. FORCE MAJEURE",
  "  Neither party shall be liable for delay or failure in performance caused by",
  "  events beyond its reasonable control, including war, strike, port closure",
  "  and government restriction on export or import.",
  "",
  "ARTICLE 10. ARBITRATION",
  "  All disputes arising out of this contract shall be finally settled by",
  "  arbitration in Seoul under the Rules of the Korean Commercial Arbitration",
  "  Board. The award shall be final and binding upon both parties.",
  "",
  "ARTICLE 11. GOVERNING RULES",
  "  This contract is subject to Incoterms 2020 and UCP 600.",
  "  The governing law shall be the law of the Republic of Korea.",
  "",
  "",
  "For and on behalf of the Seller        For and on behalf of the Buyer",
  `  ${DEAL.seller}`,
  `                                         ${DEAL.buyer}`,
  "",
  "  ______________________                 ______________________",
  "  H. NAKAMURA / Export Manager           PARK JIYOUNG / Import Director",
  "",
  "*** SPECIMEN - KB AI Challenge demo. Not a genuine trade contract. ***",
];

/**
 * 신용장 — 우리 은행(KB)이 개설한 수입 신용장.
 *
 * 50 applicant 가 우리 회사이고 59 beneficiary 가 상대방이다. 수출 케이스와 정확히 반대다.
 *
 * ⚠️ 심어둔 오류: 45A 의 가격조건이 **CFR** 이다. 계약(ARTICLE 2)과 송장은 CIF 다.
 *    CFR 로 개설하면 매도인에게 부보 의무가 없어 46A 에서 보험서류를 요구하지도 않는다 —
 *    그래서 46A 에서 보험증권 줄을 뺐다. 값 하나만 바꾸고 나머지를 그대로 두면
 *    "왜 이게 문제인가"가 서류 안에서 설명되지 않는다.
 */
const LETTER_OF_CREDIT = [
  "SWIFT MT700  ISSUE OF A DOCUMENTARY CREDIT",
  "",
  `SENDER (ISSUING BANK)                : ${DEAL.issuingBank}`,
  `RECEIVER (ADVISING BANK)             : ${DEAL.advisingBank}`,
  "",
  "27  : SEQUENCE OF TOTAL              : 1/1",
  "40A : FORM OF DOCUMENTARY CREDIT     : IRREVOCABLE",
  `20  : DOCUMENTARY CREDIT NUMBER      : ${DEAL.lcNumber}`,
  "31C : DATE OF ISSUE                  : 260702",
  "40E : APPLICABLE RULES               : UCP LATEST VERSION",
  "31D : DATE AND PLACE OF EXPIRY       : 260910 JAPAN",
  `50  : APPLICANT                      : ${DEAL.buyer}`,
  `                                       ${DEAL.buyerAddress}`,
  `59  : BENEFICIARY                    : ${DEAL.seller}`,
  `                                       ${DEAL.sellerAddress}`,
  `32B : CURRENCY CODE, AMOUNT          : ${DEAL.currency} ${DEAL.amount}`,
  "39A : PERCENTAGE CREDIT AMOUNT TOL.  : 05/05",
  "41D : AVAILABLE WITH ... BY ...      : ANY BANK BY NEGOTIATION",
  "42C : DRAFTS AT ...                  : 90 DAYS AFTER B/L DATE",
  `42A : DRAWEE                         : ${DEAL.issuingBank}`,
  "43P : PARTIAL SHIPMENTS              : PROHIBITED",
  "43T : TRANSHIPMENT                   : PROHIBITED",
  `44E : PORT OF LOADING                : ${DEAL.portLoad}`,
  `44F : PORT OF DISCHARGE              : ${DEAL.portDischarge}`,
  "44C : LATEST DATE OF SHIPMENT        : 260726",
  "45A : DESCRIPTION OF GOODS",
  `      ${DEAL.goods}`,
  "      TRADE TERMS: CFR BUSAN INCOTERMS 2020",
  "46A : DOCUMENTS REQUIRED",
  "      SIGNED COMMERCIAL INVOICE IN TRIPLICATE",
  "      FULL SET OF CLEAN ON BOARD OCEAN BILL OF LADING MADE OUT TO THE ORDER",
  "      OF KOOKMIN BANK MARKED FREIGHT PREPAID",
  "      CERTIFICATE OF ORIGIN ISSUED BY THE JAPAN CHAMBER OF COMMERCE",
  "47A : ADDITIONAL CONDITIONS",
  "      ALL DOCUMENTS MUST BEAR THE CREDIT NUMBER",
  "      THIRD PARTY DOCUMENTS ARE NOT ACCEPTABLE",
  "48  : PERIOD FOR PRESENTATION        : WITHIN 21 DAYS AFTER SHIPMENT DATE",
  "49  : CONFIRMATION INSTRUCTIONS      : WITHOUT",
  `78  : INSTRUCTIONS TO BANK           : ${DEAL.advisingBank}`,
  "",
  "*** SPECIMEN - KB AI Challenge demo. Not a genuine letter of credit. ***",
];

const INVOICE = [
  "COMMERCIAL INVOICE",
  "",
  "Invoice No.         : KBC-INV-2607-114",
  // 의도: B/L 은 ISO 표기다. 의미는 같고 형식만 다르다 (Low 로만 잡혀야 한다)
  "Invoice Date        : 31-JUL-2026",
  `L/C No.             : ${DEAL.lcNumber}`,
  `Contract No.        : ${DEAL.contractNo}`,
  "",
  `Seller / Beneficiary: ${DEAL.seller}`,
  // 의도: L/C 59 에는 우편번호 541-0041 이 있다. 같은 법인, 다른 표기 (Medium)
  `                      ${DEAL.sellerAddressInvoice}`,
  `Buyer / Applicant   : ${DEAL.buyer}`,
  `                      ${DEAL.buyerAddress}`,
  "",
  `Vessel              : ${DEAL.vessel}`,
  `Port of Loading     : ${DEAL.portLoad}`,
  `Port of Discharge   : ${DEAL.portDischarge}`,
  // 의도: L/C 45A 는 CFR 로 개설됐다. 매도인은 계약대로 CIF 로 선적했다 (High)
  "Trade Terms         : CIF BUSAN INCOTERMS 2020",
  "",
  "DESCRIPTION OF GOODS",
  `  ${DEAL.goods}`,
  `  HS CODE ${DEAL.hsCode}`,
  "",
  "  QUANTITY          : 15,000 SETS",
  "  UNIT PRICE        : JPY 4,560.00 PER SET",
  `  TOTAL AMOUNT      : ${DEAL.currency} ${DEAL.amount}`,
  "",
  "We hereby certify that the goods are of Japanese origin and that this invoice",
  "is true and correct.",
  "",
  "*** SPECIMEN - KB AI Challenge demo. Not a genuine invoice. ***",
];

const BILL_OF_LADING = [
  "OCEAN BILL OF LADING",
  "",
  "B/L No.             : ONEYTYOM07714500",
  `Shipper             : ${DEAL.seller}`,
  `                      ${DEAL.sellerAddress}`,
  // 수입 신용장이므로 개설은행 지시식이다. 수출 케이스는 상대 은행 지시식이었다.
  `Consignee           : TO THE ORDER OF ${DEAL.issuingBank}`,
  `Notify Party        : ${DEAL.buyer}`,
  `                      ${DEAL.buyerAddress}`,
  "",
  `Vessel / Voyage     : ${DEAL.vessel}`,
  `Port of Loading     : ${DEAL.portLoad}`,
  `Port of Discharge   : ${DEAL.portDischarge}`,
  // 의도: L/C 44C 최종선적일은 2026-07-26 이다. 5일 늦었다 (Critical)
  "Shipped on Board    : 2026-07-31",
  "Place of Issue      : TOKYO, JAPAN",
  "Date of Issue       : 2026-07-31",
  "",
  "MARKS AND NUMBERS   : SEJUNG GLOBAL / BUSAN / C/NO. 1-420",
  `Description         : ${DEAL.goods}`,
  "No. of Packages     : 420 CARTONS",
  "Gross Weight        : 8,190.00 KGS",
  "Measurement         : 34.860 CBM",
  "",
  "Freight             : PREPAID",
  "CLEAN ON BOARD",
  "",
  "*** SPECIMEN - KB AI Challenge demo. Not a genuine bill of lading. ***",
];

/** 규칙 엔진이 찾아내야 하는 불일치 — 눈으로 대조할 기대값 */
const EXPECTED_DISCREPANCIES = [
  {
    ruleId: "DOC.CRIT.SHIPMENT_AFTER_LATEST",
    severity: "critical",
    note: "B/L 본선적재 2026-07-31 > L/C 44C 2026-07-26 (5일) — 조건변경 초안이 함께 생성된다",
  },
  {
    ruleId: "DOC.HIGH.INCOTERMS_MISMATCH",
    severity: "high",
    note: "Invoice CIF vs L/C 45A CFR — 개설 신청 오류. 부보 주체와 금액 구성이 달라진다",
  },
  {
    ruleId: "DOC.MED.ADDRESS_MISMATCH",
    severity: "medium",
    note: "L/C 59 에만 우편번호 541-0041 — 같은 법인, 다른 표기",
  },
  {
    ruleId: "DOC.LOW.FORMAT_VARIANCE",
    severity: "low",
    note: "Invoice 31-JUL-2026 vs B/L 2026-07-31 — 의미는 같다",
  },
];

/** 등록 폼에 자동으로 채워져야 하는 값 — 화면과 눈으로 대조한다 */
const EXPECTED_INTAKE = {
  companyName: DEAL.buyer,
  direction: "import",
  country: "Japan",
  counterpartyName: DEAL.seller,
  currency: "JPY",
  amount: "68400000",
  paymentMethod: "LC_USANCE",
  shipDate: "2026-07-26",
  paymentDate: "2026-10-24",
  hsCode: "3304991000",
};

/** 계약서 추출이 맞는지 눈으로 대조할 정답값 */
const EXPECTED_CONTRACT_FIELDS = {
  contract_no: DEAL.contractNo,
  contract_date: "2026-06-18",
  seller: DEAL.seller,
  buyer: DEAL.buyer,
  amount: DEAL.amount,
  currency: DEAL.currency,
  incoterms: "CIF",
  shipment_date: "2026-07-26",
  port_of_loading: DEAL.portLoad,
  port_of_discharge: DEAL.portDischarge,
  payment_terms: "IRREVOCABLE L/C 90 DAYS USANCE FROM B/L DATE",
};

const PACKAGE_FILES = [
  { file: "01_import_purchase_contract.pdf", title: "Import Purchase Contract", lines: CONTRACT },
  { file: "02_letter_of_credit.pdf", title: "SWIFT MT700 Import Letter of Credit", lines: LETTER_OF_CREDIT },
  { file: "03_commercial_invoice.pdf", title: "Commercial Invoice", lines: INVOICE },
  { file: "04_bill_of_lading.pdf", title: "Ocean Bill of Lading", lines: BILL_OF_LADING },
];

const ZIP_NAME = `${DEAL.contractNo}_package.zip`;

async function main() {
  await mkdir(OUT_DIR, { recursive: true });
  await mkdir(PUBLIC_DIR, { recursive: true });
  const pkgDir = `${OUT_DIR}${DEAL.contractNo}/`;
  await mkdir(pkgDir, { recursive: true });

  const zipEntries: Record<string, Uint8Array> = {};

  for (const doc of PACKAGE_FILES) {
    const bytes = await makePdf(doc.lines, doc.title);
    // zip 을 못 여는 환경(사내 PC 정책 등)을 대비해 낱장 PDF 도 함께 남긴다
    await writeFile(new URL(doc.file, `file://${pkgDir}`), bytes);
    zipEntries[doc.file] = bytes;
    console.log(`  ${doc.file.padEnd(34)} ${doc.lines.length}줄 · ${(bytes.length / 1024).toFixed(1)}KB`);
  }

  // mtime 을 고정한다 — 같은 내용이면 같은 zip 이어야 재생성 때 diff 가 뜨지 않는다
  const zip = zipSync(zipEntries, { level: 6, mtime: Date.parse("2026-01-01T00:00:00Z") });
  await writeFile(new URL(ZIP_NAME, `file://${OUT_DIR}`), zip);
  await writeFile(new URL(ZIP_NAME, `file://${PUBLIC_DIR}`), zip);

  // 계약서 1종만 올리는 흐름(등록 자동입력)도 함께 쓸 수 있게 낱장을 밖에 둔다
  await writeFile(
    new URL(`input_import_contract_${DEAL.contractNo}.pdf`, `file://${OUT_DIR}`),
    zipEntries["01_import_purchase_contract.pdf"],
  );
  await writeFile(
    new URL("input_import_contract.expected.json", `file://${OUT_DIR}`),
    JSON.stringify(
      {
        deal: DEAL.contractNo,
        direction: "import",
        package: ZIP_NAME,
        documents: PACKAGE_FILES.map((d) => d.file),
        intake: EXPECTED_INTAKE,
        contract: { docType: "CONTRACT", fields: EXPECTED_CONTRACT_FIELDS },
        expectedDiscrepancies: EXPECTED_DISCREPANCIES,
      },
      null,
      2,
    ),
  );

  console.log(`\n  ${ZIP_NAME.padEnd(34)} ${(zip.length / 1024).toFixed(1)}KB`);
  console.log(`  data/inputs/${ZIP_NAME}  ·  public/samples/${ZIP_NAME} (/samples/${ZIP_NAME} 로 내려받기)`);
  console.log(`\n✓ 시연용 수입 거래 패키지 생성 — ${DEAL.contractNo}, 기대 불일치 ${EXPECTED_DISCREPANCIES.length}건\n`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
