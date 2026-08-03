/**
 * 시연용 대표 거래 3건으로 정리한다. `pnpm run seed:showcase [--reset]`
 *
 * 배경 — E2E·브라우저 테스트가 남긴 거래가 64건까지 쌓여 목록이
 * "E2E 테스트상사 / 테스트 케이뷰티랩"으로 뒤덮였다. 시연 화면의 첫 인상이
 * 테스트 잔해가 되면 안 된다.
 *
 * 남기는 3건은 서비스의 서로 다른 판정 경로를 하나씩 대표한다:
 *
 *   1. 베트남 수출 (문서 4종 · 불일치 4건)  → VERIFY  · 서류 불일치·기한·헤지·금융추천 전 구간
 *   2. 쿠바 수출 (OFAC 제재 · O/A 3종)      → HALTED  · 하드블록으로 상품 추천이 잠기는 경로
 *   3. 인도네시아 수출 (일람불 L/C 4종)     → ANALYZE · 블록 없이 헤지·금융후보가 끝까지 나오는 경로
 *
 * 세 건 모두 실제 서류를 붙인다 (data/documents/<케이스>/, `pnpm run docs:generate`).
 * 서류가 케이스마다 다른 이유가 곧 케이스의 논점이다 —
 * ②는 신용장이 없어 L/C 기준 규칙 9종이 적용되지 않고, ③은 조건이 전부 맞아
 * 불일치가 0건이다. 셋을 나란히 봐야 ①의 4건이 진짜 탐지임이 드러난다.
 *
 * 신규 등록과 코드 경로가 100% 같다 — 같은 intake → 같은 recompute → 같은 저장.
 * 문서 점검도 화면과 같은 API 파이프라인(분류→추출→교차검증→병합→재계산)을 탄다.
 */
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { classifyDocument, extractFields, type PdfWord } from "../lib/documents/extract";
import { checkDocuments } from "../lib/documents/rules";
import { mergeDocumentsIntoTwin } from "../lib/documents/merge";
import { buildTwinFromIntake, type DealIntake } from "../lib/deal/intake";
import { recomputeTwin } from "../lib/deal/recompute";
import { createDeal, saveDeal, saveDocuments } from "../lib/deal/repository";
import { closeDb, getSql } from "../lib/db/index";
import { dbConfigured, env, openaiConfigured, s3Configured } from "../lib/env";
import { putDocument, storageKeyFor } from "../lib/storage/s3";
import type { DocType, TradeDocument } from "../lib/models/deal-twin";

/** 오늘 기준 상대 날짜 — 시드를 언제 돌려도 기한이 미래로 유지된다 */
function plusDays(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
}

interface CaseManifest {
  id: string;
  label: string;
  /** 서류에 인쇄된 날짜 — 등록 정보를 여기에 맞춘다 */
  dates: {
    contractDate: string;
    latestShipmentDate: string;
    lcExpiryDate?: string;
    expectedPaymentDate: string;
  };
  documents: { file: string; docType: string; label: string }[];
}

/** 문서 목록의 출처는 생성 스크립트가 쓴 매니페스트 하나다 */
async function loadCases(): Promise<Map<string, CaseManifest>> {
  const raw = await readFile(
    fileURLToPath(new URL("../data/documents/cases.json", import.meta.url)),
    "utf8",
  );
  const parsed: { cases: CaseManifest[] } = JSON.parse(raw);
  return new Map(parsed.cases.map((c) => [c.id, c]));
}

interface Showcase {
  label: string;
  intake: DealIntake;
  /** data/documents 의 케이스 폴더 — 붙이면 서류 점검까지 끝낸 상태로 만든다 */
  documentsCase?: string;
}

const SHOWCASE: Showcase[] = [
  {
    label: "① 베트남 K-뷰티 수출 — 서류 4종·불일치 탐지 (VERIFY)",
    documentsCase: "case1-vietnam",
    intake: {
      companyName: "케이뷰티랩",
      companySize: "small",
      direction: "export",
      counterpartyCountry: "베트남",
      counterpartyName: "HANOI BEAUTY TRADING JSC",
      currency: "USD",
      amount: 250_000,
      paymentMethod: "LC_USANCE",
      latestShipmentDate: plusDays(50),
      expectedPaymentDate: plusDays(90),
      contractDate: plusDays(-20),
      lcExpiryDate: plusDays(72),
      incoterms: "FOB",
      hsCode: "3304101000",
      productDesc: "베트남 K-뷰티 수출",
      // 같은 통화 지급 — 자연헤지 상계 대상. 만기가 달라 부분 상계로 처리된다.
      offsettingFlows: [{ amount: 80_000, dueDate: plusDays(45), note: "원재료 대금" }],
    },
  },
  {
    label: "② 쿠바 수출 — OFAC 제재 하드블록 (HALTED)",
    // 서류는 정상이다. 정지시키는 것은 거래처이지 서류가 아니라는 대비를 만든다.
    documentsCase: "case2-cuba",
    intake: {
      companyName: "한빛코스메틱",
      companySize: "small",
      direction: "export",
      counterpartyCountry: "쿠바",
      // OFAC SDN 에 실제로 등재된 상호. 제재 판정이 임의 문자열 매칭이 아니라
      // 19,175건 명단 조회임을 보여준다.
      counterpartyName: "AEROCARIBBEAN AIRLINES",
      currency: "USD",
      amount: 120_000,
      paymentMethod: "OA",
      latestShipmentDate: plusDays(30),
      expectedPaymentDate: plusDays(90),
      contractDate: plusDays(-10),
      productDesc: "화장품 수출",
    },
  },
  {
    label: "③ 인도네시아 기계 수출 — 블록 없음 (ANALYZE)",
    // 조건이 전부 맞는 서류 4종. 규칙 12종을 돌려도 불일치 0건이어야 한다.
    documentsCase: "case3-indonesia",
    intake: {
      companyName: "대성정밀",
      companySize: "medium",
      direction: "export",
      counterpartyCountry: "인도네시아",
      counterpartyName: "PT SURYA MANUFAKTUR INDONESIA",
      currency: "USD",
      amount: 430_000,
      paymentMethod: "LC_SIGHT",
      latestShipmentDate: plusDays(65),
      expectedPaymentDate: plusDays(80),
      contractDate: plusDays(-15),
      lcExpiryDate: plusDays(80),
      incoterms: "CIF",
      hsCode: "8477101000",
      productDesc: "사출성형기 수출",
    },
  },
];

/** Node 에서 pdf.js 로 단어+좌표를 뽑는다 — 브라우저 DocumentGuard 와 같은 좌표계 */
async function extractWords(bytes: Uint8Array): Promise<PdfWord[]> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await pdfjs.getDocument({
    data: bytes,
    useSystemFonts: false,
    standardFontDataUrl: fileURLToPath(
      new URL("../node_modules/pdfjs-dist/standard_fonts/", import.meta.url),
    ),
  }).promise;

  const words: PdfWord[] = [];
  for (let p = 1; p <= doc.numPages; p += 1) {
    const page = await doc.getPage(p);
    const content = await page.getTextContent();
    for (const item of content.items) {
      if (!("str" in item) || !item.str.trim()) continue;
      const [, , , , x, y] = item.transform;
      const height = item.height || 9;
      const total = item.str.length || 1;
      let cursor = 0;
      for (const chunk of item.str.split(/\s+/).filter(Boolean)) {
        const start = item.str.indexOf(chunk, cursor);
        cursor = start + chunk.length;
        words.push({
          page: p,
          text: chunk,
          x0: x + (start / total) * item.width,
          y0: y,
          x1: x + (cursor / total) * item.width,
          y1: y + height,
        });
      }
    }
  }
  return words;
}

async function attachDocuments(
  dealId: string,
  lockToken: string,
  twin: Parameters<typeof saveDeal>[0],
  sampleCase: CaseManifest,
) {
  const useLlm = openaiConfigured() && env.dataMode !== "fixture" && !env.demoSafeMode;
  const documents: TradeDocument[] = [];

  for (const sample of sampleCase.documents) {
    const bytes = await readFile(
      fileURLToPath(new URL(`../data/documents/${sampleCase.id}/${sample.file}`, import.meta.url)),
    );
    const words = await extractWords(new Uint8Array(bytes));
    // 분류도 화면과 같은 경로다 — 매니페스트의 docType 은 기대값일 뿐 입력이 아니다.
    const docType = classifyDocument(words, sample.file);
    if (!docType) {
      console.log(`    · ${sample.label} — 분류 실패, 건너뜀`);
      continue;
    }
    const { fields } = await extractFields(words, docType as DocType, useLlm);

    // 원본도 화면 업로드와 같은 자리에 올린다.
    // 이걸 빠뜨리면 필드 좌표는 twin 에 있는데 그 위에 그릴 PDF 가 없어서,
    // 불일치를 눌러도 원문 하이라이트가 열리지 않는다 — 시연의 핵심 장면이 빈다.
    const documentId = sample.file.replace(/\.pdf$/, "");
    const storageKey = s3Configured()
      ? await putDocument(
          storageKeyFor(dealId, documentId, sample.file),
          new Uint8Array(bytes),
          "application/pdf",
        )
      : null;

    documents.push({
      documentId,
      docType: docType as DocType,
      filename: sample.file,
      pageCount: 1,
      fields,
      version: 1,
      uploadedAt: new Date().toISOString(),
      ...(storageKey ? { storageKey } : {}),
    });
    console.log(
      `    · ${sample.label} — ${docType} · 필드 ${fields.length}개` +
        (storageKey ? " · 원본 보관" : " · 원본 미보관(S3_BUCKET 없음)"),
    );
  }

  const ruleDiscrepancies = checkDocuments(documents, {
    presentationDefaultDays: env.doc.presentationPeriodDefault,
  });
  const merged = mergeDocumentsIntoTwin(twin, documents);
  merged.twin.discrepancies = [...ruleDiscrepancies, ...merged.conflicts];

  const recomputed = await recomputeTwin(merged.twin);
  const saved = await saveDeal(recomputed.twin, lockToken);
  await saveDocuments(dealId, documents);

  console.log(
    `    문서 ${documents.length}종 · 불일치 ${merged.twin.discrepancies.length}건 · 상태 ${saved.state}`,
  );
  return saved;
}

async function seed(showcase: Showcase, cases: Map<string, CaseManifest>) {
  const sampleCase = showcase.documentsCase ? cases.get(showcase.documentsCase) : undefined;
  if (showcase.documentsCase && !sampleCase) {
    console.error(
      `✗ ${showcase.label} — 문서 케이스 "${showcase.documentsCase}" 가 없습니다. ` +
        "`pnpm run docs:generate` 를 먼저 실행하세요.",
    );
    return;
  }

  // 등록 정보의 날짜는 서류에 인쇄된 날짜를 그대로 쓴다.
  // 상대 날짜(오늘+n)로 두면 시연일이 문서 생성일에서 멀어질수록
  // "등록 정보와 서류가 다릅니다"가 케이스마다 늘어난다 — 없는 불일치다.
  const intake: DealIntake = sampleCase
    ? {
        ...showcase.intake,
        contractDate: sampleCase.dates.contractDate,
        latestShipmentDate: sampleCase.dates.latestShipmentDate,
        lcExpiryDate: sampleCase.dates.lcExpiryDate ?? showcase.intake.lcExpiryDate,
        // 유센스 만기도 서류(결제조건)에서 나온다. 상대 날짜로 두면
        // "90일 유센스"라 해놓고 tenor 가 41일로 잡히는 일이 생긴다.
        expectedPaymentDate: sampleCase.dates.expectedPaymentDate,
      }
    : showcase.intake;

  const { twin, issues } = buildTwinFromIntake(intake);
  const errors = issues.filter((i) => i.severity === "error");
  if (errors.length > 0) {
    console.error(`✗ ${showcase.label} — 입력 오류`, errors);
    return;
  }

  const record = await createDeal(twin);
  const result = await recomputeTwin(record.twin);
  let saved = await saveDeal(result.twin, record.lockToken);

  console.log(`\n▸ ${showcase.label}`);
  console.log(`    ${saved.dealId} [${saved.state}]`);
  for (const step of result.steps) {
    console.log(`    ${step.ran ? "✓" : "·"} ${step.step.padEnd(11)} ${step.note ?? ""}`);
  }
  for (const block of saved.twin.risk?.hardBlocks ?? []) {
    console.log(`    ⛔ ${block.message}`);
  }

  if (sampleCase) {
    saved = await attachDocuments(saved.dealId, saved.lockToken, saved.twin, sampleCase);
  }

  console.log(`    → /analysis/${saved.dealId}`);
}

async function main() {
  if (!dbConfigured()) {
    console.error("DATABASE_URL 이 없습니다.");
    process.exitCode = 1;
    return;
  }

  if (process.argv.includes("--reset")) {
    // evidence·documents·audit_events 는 deal_id FK 가 ON DELETE CASCADE 다.
    // drizzle 이 아니라 repository 와 같은 postgres 클라이언트를 쓴다 —
    // 드라이버를 섞으면 이후 jsonb 파라미터 바인딩이 깨진다.
    const sql = getSql();
    const removed = await sql`DELETE FROM deals RETURNING deal_id`;
    console.log(`기존 거래 ${removed.length}건 삭제 (연결된 근거·문서·감사로그 포함)`);
  }

  const cases = await loadCases();
  for (const showcase of SHOWCASE) {
    await seed(showcase, cases);
  }
  console.log("");
}

main()
  .catch((error) => {
    console.error("\n✗ 시드 실패\n", error);
    process.exitCode = 1;
  })
  .finally(() => closeDb());
