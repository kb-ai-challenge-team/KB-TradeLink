/**
 * 시연용 거래 패키지 생성. `pnpm run docs:input`
 *
 * 등록 화면에 **그 자리에서 올릴** zip 하나를 만든다.
 * 계약서·신용장·상업송장·선하증권 4종이 한 거래(HSP-VN-2026-114)를 이룬다.
 *
 * data/documents 의 시연 3케이스와는 **별개 거래**다.
 *  · 시연 3케이스는 이미 등록된 거래의 고정 세트 (docs:check 가 채점한다)
 *  · 이 패키지는 화면에서 직접 올려 등록 → 누락점검 → 분석이 실제로 도는지 보이는 입력이다
 *
 * 그래서 data/inputs 에 둔다 — docs:check 의 채점 대상(data/documents)에 섞이면
 * 계약서가 2건이 되어 교차검증 결과가 오염된다.
 *
 * 값은 심되 오류를 하드코딩하지 않는다. 규칙 엔진이 스스로 판단하게 둔다.
 * 심어둔 것 (시연 3케이스와 겹치지 않는 규칙을 고른다):
 *   Critical  Invoice 금액 794,950 > L/C 780,000 · 39A 00/00 (허용오차 없음)
 *   High      B/L 양륙항 HAIPHONG != L/C 44F HO CHI MINH
 *   Low       날짜 표기 형식 차이 (Invoice 05-NOV-2026 vs B/L 2026-11-05)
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
 * 거래 전제 — 인천발 호치민향 EV 부품.
 * 항구는 normalizePort 소사전에 있는 것으로 고른다 (KRINC / VNSGN).
 * 사전에 없는 항구를 쓰면 항구 규칙이 조용히 강등되어 데모에서 아무 일도 안 일어난다.
 */
const DEAL = {
  contractNo: "HSP-VN-2026-114",
  lcNumber: "VCB2611HSP00088",
  issuingBank: "VIETCOMBANK, HO CHI MINH CITY",
  seller: "HANSOL PRECISION IND. CO., LTD.",
  // 신용장 59 와 송장의 표기를 같은 문자열로 맞춘다 — 없는 주소 표기 차이를 만들지 않는다
  sellerAddress: "128 SANDAN-RO, YEONSU-GU, INCHEON, KOREA",
  buyer: "SAIGON EV PARTS JSC",
  buyerAddress: "88 NGUYEN HUE, DISTRICT 1, HO CHI MINH CITY, VIETNAM",
  vessel: "HANJIN SAIGON V.2611E",
  amount: "780,000.00",
  currency: "USD",
  portLoad: "INCHEON, KOREA",
  portDischarge: "HO CHI MINH, VIETNAM",
  goods: "EV BATTERY MODULE HOUSING, ALUMINUM, 12,000 SETS",
};

/**
 * ⚠️ 라벨 규칙과 충돌하지 않게 쓴다 (lib/documents/extract.ts LABELS):
 *  · `seller` 는 /^SELLER/i 로 줄 첫 단어를 본다 → 본문은 "The Seller shall ..." 로 시작한다
 *  · `amount` 는 /TOTAL AMOUNT/ 첫 매칭 줄을 쓴다 → 헤더에만 한 번 등장시킨다
 *  · `shipment_date` 는 "SHIPMENT SHALL BE EFFECTED" 문구를 앵커로 삼는다
 */
const CONTRACT = [
  "EXPORT SALES CONTRACT",
  "",
  `Contract No.        : ${DEAL.contractNo}`,
  "Contract Date       : 2026-08-05",
  "Place of Contract   : Seoul, Republic of Korea",
  "",
  `Seller              : ${DEAL.seller}`,
  "                      128, Sandan-ro, Yeonsu-gu, Incheon, Republic of Korea",
  "                      Business Reg. No. 131-81-40217",
  `Buyer               : ${DEAL.buyer}`,
  "                      88 Nguyen Hue, District 1, Ho Chi Minh City, Vietnam",
  "",
  "ARTICLE 1. GOODS",
  `Commodity           : ${DEAL.goods}`,
  "HS Code             : 8507.90",
  "Specification       : AL 6061-T6 HOUSING, MODEL HSP-BMH-240, 3.8 KG PER SET",
  "Country of Origin   : Republic of Korea",
  "",
  "ARTICLE 2. PRICE",
  "Unit Price          : USD 65.00 PER SET",
  `Total Amount        : ${DEAL.currency} ${DEAL.amount}`,
  "Trade Terms         : CIF HO CHI MINH INCOTERMS 2020",
  "",
  "ARTICLE 3. PAYMENT",
  "Payment Terms       : IRREVOCABLE L/C AT SIGHT",
  "  The Buyer shall establish an irrevocable letter of credit in favour of the",
  "  Seller through a first class bank no later than 2026-09-15.",
  "  The credit shall be available by negotiation and shall remain valid for at",
  "  least 15 days after the latest date of shipment.",
  "",
  "ARTICLE 4. SHIPMENT",
  "  Shipment shall be effected on or before 2026-11-20.",
  "  Partial shipment is allowed. Transshipment is not allowed.",
  `  Port of Loading   : ${DEAL.portLoad}`,
  `  Port of Discharge : ${DEAL.portDischarge}`,
  "  Presentation of documents shall be made within 21 days after shipment.",
  "",
  "ARTICLE 5. DOCUMENTS",
  "  Signed commercial invoice in triplicate",
  "  Full set of clean on board ocean bill of lading made out to order and blank",
  "  endorsed, marked freight prepaid",
  "  Packing list in duplicate",
  "  Marine insurance policy in duplicate, endorsed in blank",
  "  Certificate of origin (Form AK) issued by the Korea Chamber of Commerce",
  "",
  "ARTICLE 6. INSURANCE",
  "  As the trade terms are CIF, the Seller shall arrange marine cargo insurance",
  "  covering 110 percent of the invoice value, Institute Cargo Clauses (A).",
  "",
  "ARTICLE 7. INSPECTION",
  "  Inspection shall be carried out by the Seller at the port of loading and the",
  "  inspection certificate so issued shall be final.",
  "",
  "ARTICLE 8. CLAIM",
  "  Any claim by the Buyer shall be made in writing within 30 days after arrival",
  "  of the goods at the port of discharge, supported by a survey report issued",
  "  by an internationally recognised surveyor.",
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
  "  KIM DOHYUN / Export Director           TRAN MINH QUAN / Director",
  "",
  "*** SPECIMEN - KB AI Challenge demo. Not a genuine trade contract. ***",
];


/**
 * 신용장 — 계약서의 결제조건(일람불 L/C)이 실제로 개설된 모습.
 * 금액 허용오차를 0/0 으로 둔다. 송장 금액이 조금이라도 넘으면 하자다.
 */
const LETTER_OF_CREDIT = [
  "SWIFT MT700  ISSUE OF A DOCUMENTARY CREDIT",
  "",
  "27  : SEQUENCE OF TOTAL              : 1/1",
  "40A : FORM OF DOCUMENTARY CREDIT     : IRREVOCABLE",
  `20  : DOCUMENTARY CREDIT NUMBER      : ${DEAL.lcNumber}`,
  "31C : DATE OF ISSUE                  : 260911",
  "40E : APPLICABLE RULES               : UCP LATEST VERSION",
  "31D : DATE AND PLACE OF EXPIRY       : 261211 REPUBLIC OF KOREA",
  `50  : APPLICANT                      : ${DEAL.buyer}`,
  `                                       ${DEAL.buyerAddress}`,
  `59  : BENEFICIARY                    : ${DEAL.seller}`,
  `                                       ${DEAL.sellerAddress}`,
  `32B : CURRENCY CODE, AMOUNT          : ${DEAL.currency} ${DEAL.amount}`,
  "39A : PERCENTAGE CREDIT AMOUNT TOL.  : 00/00",
  "41D : AVAILABLE WITH ... BY ...      : ANY BANK BY NEGOTIATION",
  "42C : DRAFTS AT ...                  : AT SIGHT",
  `42A : DRAWEE                         : ${DEAL.issuingBank}`,
  "43P : PARTIAL SHIPMENTS              : ALLOWED",
  "43T : TRANSHIPMENT                   : PROHIBITED",
  `44E : PORT OF LOADING                : ${DEAL.portLoad}`,
  `44F : PORT OF DISCHARGE              : ${DEAL.portDischarge}`,
  "44C : LATEST DATE OF SHIPMENT        : 261120",
  "45A : DESCRIPTION OF GOODS",
  `      ${DEAL.goods}`,
  "      TRADE TERMS: CIF HO CHI MINH INCOTERMS 2020",
  "46A : DOCUMENTS REQUIRED",
  "      SIGNED COMMERCIAL INVOICE IN TRIPLICATE",
  "      FULL SET OF CLEAN ON BOARD OCEAN BILL OF LADING",
  "      MARINE INSURANCE POLICY FOR 110 PCT OF INVOICE VALUE",
  "      CERTIFICATE OF ORIGIN FORM AK",
  "47A : ADDITIONAL CONDITIONS",
  "      ALL DOCUMENTS MUST BEAR THE CREDIT NUMBER",
  "48  : PERIOD FOR PRESENTATION        : WITHIN 21 DAYS AFTER SHIPMENT DATE",
  "49  : CONFIRMATION INSTRUCTIONS      : WITHOUT",
  `78  : INSTRUCTIONS TO BANK           : ${DEAL.issuingBank}`,
  "",
  "*** SPECIMEN - KB AI Challenge demo. Not a genuine letter of credit. ***",
];

const INVOICE = [
  "COMMERCIAL INVOICE",
  "",
  "Invoice No.         : HSP-INV-2611-058",
  // 의도: B/L 은 ISO 표기다. 의미는 같고 형식만 다르다 (Low 로만 잡혀야 한다)
  "Invoice Date        : 05-NOV-2026",
  `L/C No.             : ${DEAL.lcNumber}`,
  `Contract No.        : ${DEAL.contractNo}`,
  "",
  `Seller / Beneficiary: ${DEAL.seller}`,
  `                      ${DEAL.sellerAddress}`,
  `Buyer / Applicant   : ${DEAL.buyer}`,
  `                      ${DEAL.buyerAddress}`,
  "",
  `Vessel              : ${DEAL.vessel}`,
  `Port of Loading     : ${DEAL.portLoad}`,
  `Port of Discharge   : ${DEAL.portDischarge}`,
  "Trade Terms         : CIF HO CHI MINH INCOTERMS 2020",
  "",
  "DESCRIPTION OF GOODS",
  `  ${DEAL.goods}`,
  "  HS CODE 8507.90",
  "",
  // 의도: 추가 선적분을 얹어 L/C 금액을 넘긴다. 39A 가 00/00 이라 허용되지 않는다.
  "  QUANTITY          : 12,230 SETS",
  "  UNIT PRICE        : USD 65.00 PER SET",
  `  TOTAL AMOUNT      : ${DEAL.currency} 794,950.00`,
  "",
  "We hereby certify that the goods are of Republic of Korea origin.",
  "",
  "*** SPECIMEN - KB AI Challenge demo. Not a genuine invoice. ***",
];

const BILL_OF_LADING = [
  "OCEAN BILL OF LADING",
  "",
  "B/L No.             : HMMU2611S00733",
  `Shipper             : ${DEAL.seller}`,
  `                      ${DEAL.sellerAddress}`,
  `Consignee           : TO THE ORDER OF ${DEAL.issuingBank}`,
  `Notify Party        : ${DEAL.buyer}`,
  "",
  `Vessel / Voyage     : ${DEAL.vessel}`,
  `Port of Loading     : ${DEAL.portLoad}`,
  // 의도: L/C 44F 는 HO CHI MINH 이다. 양륙항이 바뀌면 매수인이 화물을 못 찾는다.
  "Port of Discharge   : HAIPHONG, VIETNAM",
  "Shipped on Board    : 2026-11-05",
  "Place of Issue      : INCHEON, KOREA",
  "Date of Issue       : 2026-11-05",
  "",
  "MARKS AND NUMBERS   : HANSOL / SAIGON EV / NO.1-611",
  `Description         : ${DEAL.goods}`,
  "No. of Packages     : 611 PALLETS",
  "Gross Weight        : 46,474.00 KGS",
  "Measurement         : 288.600 CBM",
  "",
  "Freight             : PREPAID",
  "CLEAN ON BOARD",
  "",
  "*** SPECIMEN - KB AI Challenge demo. Not a genuine bill of lading. ***",
];

/** 규칙 엔진이 찾아내야 하는 불일치 — 눈으로 대조할 기대값 */
const EXPECTED_DISCREPANCIES = [
  {
    ruleId: "DOC.CRIT.AMOUNT_MISMATCH",
    severity: "critical",
    note: "Invoice 794,950 > L/C 780,000 · 39A 00/00",
  },
  {
    ruleId: "DOC.HIGH.PORT_MISMATCH",
    severity: "high",
    note: "B/L 양륙항 HAIPHONG vs L/C 44F HO CHI MINH",
  },
  {
    ruleId: "DOC.LOW.FORMAT_VARIANCE",
    severity: "low",
    note: "Invoice 05-NOV-2026 vs B/L 2026-11-05 — 의미는 같다",
  },
];

/** 추출이 맞는지 눈으로 대조할 정답값 */
const EXPECTED = {
  contract_no: DEAL.contractNo,
  contract_date: "2026-08-05",
  seller: DEAL.seller,
  buyer: DEAL.buyer,
  amount: DEAL.amount,
  currency: DEAL.currency,
  incoterms: "CIF",
  shipment_date: "2026-11-20",
  port_of_loading: DEAL.portLoad,
  port_of_discharge: DEAL.portDischarge,
  payment_terms: "IRREVOCABLE L/C AT SIGHT",
};

const PACKAGE_FILES = [
  { file: "01_export_contract.pdf", title: "Export Sales Contract", lines: CONTRACT },
  { file: "02_letter_of_credit.pdf", title: "SWIFT MT700 Letter of Credit", lines: LETTER_OF_CREDIT },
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
    console.log(`  ${doc.file.padEnd(28)} ${doc.lines.length}줄 · ${(bytes.length / 1024).toFixed(1)}KB`);
  }

  // mtime 을 고정한다 — 같은 내용이면 같은 zip 이어야 재생성 때 diff 가 뜨지 않는다
  const zip = zipSync(zipEntries, { level: 6, mtime: Date.parse("2026-01-01T00:00:00Z") });
  await writeFile(new URL(ZIP_NAME, `file://${OUT_DIR}`), zip);
  await writeFile(new URL(ZIP_NAME, `file://${PUBLIC_DIR}`), zip);

  // 화면에서 계약서 1종만 올리는 흐름(등록 자동입력)도 계속 쓴다
  await writeFile(
    new URL("input_export_contract_HSP-VN-2026-114.pdf", `file://${OUT_DIR}`),
    zipEntries["01_export_contract.pdf"],
  );
  await writeFile(
    new URL("input_export_contract.expected.json", `file://${OUT_DIR}`),
    JSON.stringify(
      {
        deal: DEAL.contractNo,
        package: ZIP_NAME,
        documents: PACKAGE_FILES.map((d) => d.file),
        contract: { docType: "CONTRACT", fields: EXPECTED },
        expectedDiscrepancies: EXPECTED_DISCREPANCIES,
      },
      null,
      2,
    ),
  );

  console.log(`\n  ${ZIP_NAME.padEnd(28)} ${(zip.length / 1024).toFixed(1)}KB`);
  console.log(`  data/inputs/${ZIP_NAME}  ·  public/samples/${ZIP_NAME} (/samples/${ZIP_NAME} 로 내려받기)`);
  console.log(`\n✓ 시연용 거래 패키지 생성 — ${DEAL.contractNo}, 기대 불일치 ${EXPECTED_DISCREPANCIES.length}건`);
  console.log("  (시연 3케이스와 별개 거래다. 등록 화면에 그대로 올리면 등록·분석까지 간다)\n");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
