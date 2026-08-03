/**
 * Document Guard 평가. `pnpm run docs:check [--llm] [--case=case1-vietnam]`
 *
 * 시연 3케이스의 문서를 케이스별로 분류 → 추출 → 교차검증하고
 * 각 케이스의 gold-labels.json 기대 불일치와 대조한다. (design/07-document-guard §7)
 *
 * 케이스를 섞어 한 번에 돌리지 않는다 — 서로 다른 거래의 신용장과 송장을
 * 교차검증하면 전부 불일치로 나온다. 채점 단위는 언제나 한 거래다.
 *
 * 불일치가 0건이어야 하는 케이스(2·3)도 똑같이 채점한다. 오탐이 없다는 것도
 * 기대값이고, 그 케이스가 깨지면 케이스 1 의 탐지 4건도 신뢰할 수 없다.
 *
 * 기본은 정규식 추출(비용 0). --llm 을 주면 gpt-5-mini 매핑까지 검증한다.
 */
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { classifyDocument, extractFields, REQUIRED_FIELDS, type PdfWord } from "../lib/documents/extract";
import { checkDocuments, RULE_COUNT } from "../lib/documents/rules";
import type { DocType, TradeDocument } from "../lib/models/deal-twin";

const DOC_DIR = fileURLToPath(new URL("../data/documents/", import.meta.url));
const useLlm = process.argv.includes("--llm");
const onlyCase = process.argv.find((a) => a.startsWith("--case="))?.slice("--case=".length);

interface CaseManifest {
  id: string;
  label: string;
  intent: string;
  documents: { file: string; docType: string; label: string }[];
}

interface Gold {
  fields: Record<string, Record<string, string>>;
  expectedDiscrepancies: { ruleId: string; severity: string; note: string; llmOnly?: boolean }[];
}

/** Node 에서 pdf.js 로 단어+좌표를 뽑는다 (브라우저와 동일한 좌표계) */
async function extractWords(bytes: Uint8Array): Promise<PdfWord[]> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  // Node 에서는 표준 폰트 경로를 직접 알려줘야 경고 없이 파싱된다
  const fontDir = fileURLToPath(
    new URL("../node_modules/pdfjs-dist/standard_fonts/", import.meta.url),
  );
  const doc = await pdfjs.getDocument({
    data: bytes,
    useSystemFonts: false,
    standardFontDataUrl: fontDir,
  }).promise;

  const words: PdfWord[] = [];
  for (let p = 1; p <= doc.numPages; p += 1) {
    const page = await doc.getPage(p);
    const content = await page.getTextContent();
    for (const item of content.items) {
      if (!("str" in item) || !item.str.trim()) continue;
      const [, , , , x, y] = item.transform;
      const height = item.height || 9;
      // pdf.js 는 공백을 포함한 텍스트 조각을 준다 — 단어 단위로 쪼갠다
      const chunks = item.str.split(/\s+/).filter(Boolean);
      const totalChars = item.str.length || 1;
      let cursor = 0;
      for (const chunk of chunks) {
        const start = item.str.indexOf(chunk, cursor);
        cursor = start + chunk.length;
        const x0 = x + (start / totalChars) * item.width;
        const x1 = x + (cursor / totalChars) * item.width;
        words.push({ page: p, text: chunk, x0, y0: y, x1, y1: y + height });
      }
    }
  }
  return words;
}

function bar(label: string, value: string) {
  console.log(`  ${label.padEnd(26)} ${value}`);
}

interface CaseResult {
  id: string;
  label: string;
  fieldHits: number;
  fieldTotal: number;
  missed: { ruleId: string; note: string }[];
  extra: { ruleId: string; severity: string; title: string }[];
  criticalExpected: number;
  criticalFound: number;
}

async function runCase(sample: CaseManifest): Promise<CaseResult> {
  const caseDir = `${DOC_DIR}${sample.id}/`;
  const gold: Gold = JSON.parse(await readFile(new URL("gold-labels.json", `file://${caseDir}`), "utf8"));

  console.log(`\n▸ ${sample.label}`);
  console.log(`  ${sample.intent}\n`);

  const docs: TradeDocument[] = [];
  let fieldHits = 0;
  let fieldTotal = 0;

  for (const { file } of sample.documents) {
    const bytes = new Uint8Array(await readFile(new URL(file, `file://${caseDir}`)));
    const words = await extractWords(bytes);
    const docType = classifyDocument(words, file);

    if (!docType) {
      console.log(`  ${file.padEnd(28)} ✗ 분류 실패`);
      continue;
    }

    const { fields, method } = await extractFields(words, docType, useLlm);

    const goldFields: Record<string, string> = gold.fields[docType] ?? {};
    const expectedNames = Object.keys(goldFields);
    let matched = 0;
    for (const [name, expected] of Object.entries(goldFields)) {
      const got = fields.find((f) => f.name === name);
      if (!got) continue;
      const norm = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");
      if (norm(got.rawValue).includes(norm(expected)) || norm(expected).includes(norm(got.rawValue))) {
        matched += 1;
      }
    }
    fieldHits += matched;
    fieldTotal += expectedNames.length;

    console.log(
      `  ${file.padEnd(28)} ${docType.padEnd(20)} ` +
        `단어 ${String(words.length).padStart(4)} · 필드 ${String(fields.length).padStart(2)}/${REQUIRED_FIELDS[docType].length} · ` +
        `정답일치 ${matched}/${expectedNames.length} · ${method}`,
    );

    docs.push({
      documentId: file.replace(/\.pdf$/, ""),
      docType: docType as DocType,
      filename: file,
      pageCount: Math.max(...words.map((w) => w.page)),
      fields,
      version: 1,
      uploadedAt: new Date(0).toISOString(),
    });
  }

  console.log(`\n  교차검증 (규칙 ${RULE_COUNT}종)\n`);
  const discrepancies = checkDocuments(docs);

  for (const d of discrepancies) {
    const mark = { critical: "●", high: "●", medium: "○", low: "·" }[d.severity];
    console.log(`  ${mark} ${d.severity.toUpperCase().padEnd(9)} ${d.title}`);
    console.log(`    ${d.ruleId}  ·  근거 문서 ${d.docRefs.length}건`);
    if (d.regulationRefs.length) console.log(`    규정: ${d.regulationRefs.join(", ")}`);
  }
  if (discrepancies.length === 0) console.log("  (탐지된 불일치 없음)");

  // 46A 처럼 여러 줄에 걸친 값은 정규식 추출기가 읽지 못한다.
  // 그 기대값을 정규식 모드에서 미탐지로 세면 항상 실패한다 — 모드에 맞게 채점한다.
  const expected = gold.expectedDiscrepancies.filter((e) => useLlm || !e.llmOnly);
  const foundIds = new Set(discrepancies.map((d) => d.ruleId));
  const recalled = expected.filter((e) => foundIds.has(e.ruleId));
  const missed = expected.filter((e) => !foundIds.has(e.ruleId));
  // 기대하지 않은 탐지는 오탐이다. 기대가 0건인 케이스에서는 이것만이 채점 대상이다.
  const extra = discrepancies.filter((d) => !expected.some((e) => e.ruleId === d.ruleId));

  const f1 = fieldTotal ? fieldHits / fieldTotal : 0;
  console.log("");
  bar("필수 필드 정답일치", `${fieldHits}/${fieldTotal} (${(f1 * 100).toFixed(1)}%)`);
  bar(
    "기대 불일치 탐지",
    expected.length === 0
      ? "기대 0건 — 오탐이 없어야 통과"
      : `${recalled.length}/${expected.length} (${((recalled.length / expected.length) * 100).toFixed(0)}%)`,
  );
  for (const m of missed) console.log(`    ✗ 미탐지: ${m.ruleId} — ${m.note}`);
  for (const e of extra) console.log(`    + 추가 탐지(오탐 후보): ${e.ruleId} (${e.severity}) — ${e.title}`);

  const criticalExpected = expected.filter((e) => e.severity === "critical");

  return {
    id: sample.id,
    label: sample.label,
    fieldHits,
    fieldTotal,
    missed: missed.map((m) => ({ ruleId: m.ruleId, note: m.note })),
    extra: extra.map((e) => ({ ruleId: e.ruleId, severity: e.severity, title: e.title })),
    criticalExpected: criticalExpected.length,
    criticalFound: criticalExpected.filter((e) => foundIds.has(e.ruleId)).length,
  };
}

async function main() {
  const manifest: { cases: CaseManifest[] } = JSON.parse(
    await readFile(new URL("cases.json", `file://${DOC_DIR}`), "utf8"),
  );
  const cases = onlyCase ? manifest.cases.filter((c) => c.id === onlyCase) : manifest.cases;
  if (cases.length === 0) {
    console.error(`케이스를 찾을 수 없습니다: ${onlyCase}`);
    process.exitCode = 1;
    return;
  }

  console.log(`\n문서 처리 (${useLlm ? "LLM + 정규식" : "정규식만"}) · 케이스 ${cases.length}종`);

  const results: CaseResult[] = [];
  for (const sample of cases) results.push(await runCase(sample));

  console.log("\n▸ 종합\n");
  const fieldHits = results.reduce((s, r) => s + r.fieldHits, 0);
  const fieldTotal = results.reduce((s, r) => s + r.fieldTotal, 0);
  const f1 = fieldTotal ? fieldHits / fieldTotal : 0;
  bar("필수 필드 정답일치", `${fieldHits}/${fieldTotal} (${(f1 * 100).toFixed(1)}%)  목표 ≥ 90%`);

  const criticalExpected = results.reduce((s, r) => s + r.criticalExpected, 0);
  const criticalFound = results.reduce((s, r) => s + r.criticalFound, 0);
  bar("Critical recall", `${criticalFound}/${criticalExpected}  목표 ≥ 95%`);

  const falsePositives = results.reduce((s, r) => s + r.extra.length, 0);
  bar("오탐(기대 밖 탐지)", `${falsePositives}건  목표 0건`);

  for (const r of results) {
    const mark = r.missed.length === 0 && r.extra.length === 0 ? "✓" : "✗";
    console.log(`  ${mark} ${r.label}`);
  }

  const missedTotal = results.reduce((s, r) => s + r.missed.length, 0);
  const ok = missedTotal === 0 && falsePositives === 0 && f1 >= 0.9;
  console.log(ok ? "\n✓ 통과\n" : "\n⚠ 기준 미달 — 위 항목 확인\n");
  if (!ok) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
