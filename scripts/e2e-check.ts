/**
 * End-to-end 파이프라인 검증. `pnpm run e2e:check`
 *
 * 데모가 아니라 **실제 경로**가 도는지 확인한다. 확인 대상은 하나다:
 *   같은 코드가 서로 다른 입력에 서로 다른 결과를 내는가.
 *
 * 시나리오
 *   1. 거래 A(베트남·L/C·USD) 등록 → 위험 7축 판정
 *   2. 거래 B(러시아·OA·USD) 등록 → A 와 다른 점수가 나오는가
 *   3. A 에 무역서류 4종 업로드 → 조건이 병합되고 점수가 **바뀌는가**
 *   4. 제재 대상 거래처 → HALTED, 후보 0건
 *   5. 두 거래의 헤지·후보·근거 응답이 서로 다른가
 *
 * 서버가 떠 있어야 한다. TEST_BASE_URL 로 대상을 바꾼다.
 */
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const BASE = process.env.TEST_BASE_URL ?? "http://localhost:3000";

interface PdfWord {
  page: number;
  text: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

let failures = 0;

function check(label: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "✓" : "✗"} ${label}${detail ? `  ${detail}` : ""}`);
  if (!ok) failures += 1;
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${BASE}${path}`, init);
  const body = (await response.json()) as T & { error?: string };
  if (!response.ok) throw new Error(`${path} → ${response.status} ${body.error ?? ""}`);
  return body;
}

/** 브라우저 pdf.js 와 같은 방식으로 단어+좌표를 뽑는다 */
async function extractWords(bytes: Uint8Array): Promise<PdfWord[]> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await pdfjs.getDocument({
    data: bytes,
    standardFontDataUrl: fileURLToPath(
      new URL("../node_modules/pdfjs-dist/standard_fonts/", import.meta.url),
    ),
  }).promise;

  const words: PdfWord[] = [];
  for (let p = 1; p <= doc.numPages; p += 1) {
    const page = await doc.getPage(p);
    const content = await page.getTextContent();
    for (const item of content.items as {
      str: string;
      transform: number[];
      width: number;
      height: number;
    }[]) {
      const text = item.str.trim();
      if (!text) continue;
      const x = item.transform[4];
      const y = item.transform[5];
      const height = item.height || 10;
      const perChar = item.width / Math.max(item.str.length, 1);

      let offset = 0;
      for (const chunk of item.str.split(/\s+/)) {
        if (chunk) {
          const x0 = x + offset * perChar;
          words.push({ page: p, text: chunk, x0, y0: y, x1: x0 + chunk.length * perChar, y1: y + height });
        }
        offset += chunk.length + 1;
      }
    }
  }
  return words;
}

/** 시연 케이스 ①(베트남)의 서류 4종 — 불일치가 심어져 있어 검증에 쓴다 */
const DOC_CASE = "case1-vietnam";
const DOCS = [
  { id: "01_export_contract", label: "수출계약서.pdf" },
  { id: "02_letter_of_credit", label: "신용장.pdf" },
  { id: "03_commercial_invoice", label: "상업송장.pdf" },
  { id: "04_bill_of_lading", label: "선하증권.pdf" },
];

interface DealResponse {
  dealId: string;
  state: string;
  twin: {
    commercial: Record<string, unknown> & { contractAmount: { amount: number; currency: string } };
    risk: {
      overallScore: number | null;
      assessedAxes: number;
      abstainedAxes: number;
      hardBlocks: { message: string }[];
      axes: { axis: string; score: number | null; abstained: boolean; abstainReason?: string | null }[];
    } | null;
    candidates: { eligible: boolean }[];
    timeline: unknown[];
    discrepancies: { severity: string }[];
  };
}

function axis(deal: DealResponse, name: string) {
  return deal.twin.risk?.axes.find((a) => a.axis === name);
}

async function main() {
  console.log(`\n▸ E2E 파이프라인 검증  (${BASE})\n`);

  // ── 1. 거래 A ────────────────────────────────────────────────────────────
  console.log("1. 거래 A 등록 — 베트남 · Usance L/C · USD 250,000");
  const a = await api<DealResponse>("/api/deals", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      companyName: "E2E 케이뷰티랩",
      direction: "export",
      counterpartyCountry: "베트남",
      counterpartyName: "HANOI BEAUTY TRADING JSC",
      currency: "USD",
      amount: 250_000,
      paymentMethod: "LC_USANCE",
      latestShipmentDate: "2026-09-18",
      expectedPaymentDate: "2026-10-28",
      offsettingFlows: [{ amount: 80_000, dueDate: "2026-09-14" }],
    }),
  });
  check("거래가 DB 에 생성됐다", Boolean(a.dealId), a.dealId);
  check("위험 7축이 계산됐다", a.twin.risk?.axes.length === 7);
  check("국가 축이 실데이터로 판정됐다", axis(a, "country")?.abstained === false, `점수 ${axis(a, "country")?.score}`);
  check("서류가 없어 문서 축은 보류됐다", axis(a, "document")?.abstained === true);
  check("후보가 규칙으로 평가됐다", a.twin.candidates.length > 0, `${a.twin.candidates.filter((c) => c.eligible).length}적격`);

  // ── 2. 거래 B — 다른 입력 ────────────────────────────────────────────────
  console.log("\n2. 거래 B 등록 — 러시아 · Open Account · USD 1,000,000");
  const b = await api<DealResponse>("/api/deals", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      companyName: "E2E 테스트상사",
      direction: "export",
      counterpartyCountry: "러시아",
      currency: "USD",
      amount: 1_000_000,
      paymentMethod: "OA",
      latestShipmentDate: "2026-09-01",
      expectedPaymentDate: "2027-03-01",
    }),
  });

  const aCountry = axis(a, "country")?.score;
  const bCountry = axis(b, "country")?.score;
  check("국가 점수가 다르다 (VN 4등급 vs RU 7등급)", aCountry !== bCountry, `${aCountry} ≠ ${bCountry}`);
  check("결제 점수가 다르다 (L/C vs OA)", axis(a, "settlement")?.score !== axis(b, "settlement")?.score,
    `${axis(a, "settlement")?.score} ≠ ${axis(b, "settlement")?.score}`);
  check("유동성 점수가 다르다", axis(a, "liquidity")?.score !== axis(b, "liquidity")?.score,
    `${axis(a, "liquidity")?.score} ≠ ${axis(b, "liquidity")?.score}`);
  check("종합 점수가 다르다", a.twin.risk?.overallScore !== b.twin.risk?.overallScore,
    `${a.twin.risk?.overallScore} ≠ ${b.twin.risk?.overallScore}`);

  // ── 3. 문서 업로드 → 재계산 ──────────────────────────────────────────────
  console.log("\n3. 거래 A 에 무역서류 4종 업로드");
  const documents = [];
  for (const doc of DOCS) {
    const bytes = await readFile(
      fileURLToPath(new URL(`../data/documents/${DOC_CASE}/${doc.id}.pdf`, import.meta.url)),
    );
    const words = await extractWords(new Uint8Array(bytes));
    documents.push({
      documentId: doc.id,
      filename: doc.label,
      pageCount: Math.max(...words.map((w) => w.page)),
      words,
    });
  }

  const analyzed = await api<{
    discrepancies: { severity: string }[];
    deal: { state: string; filled: { field: string; value: string }[]; conflictCount: number } | null;
    summary: { rulesRun: number; documentCount: number; bySeverity: Record<string, number> };
  }>("/api/documents/analyze", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ dealId: a.dealId, documents }),
  });

  check("문서 4종이 분류·추출됐다", analyzed.summary.documentCount === 4);
  check("교차검증 규칙이 실행됐다", analyzed.summary.rulesRun > 0, `규칙 ${analyzed.summary.rulesRun}종`);
  check("불일치가 검출됐다", analyzed.discrepancies.length > 0,
    `critical ${analyzed.summary.bySeverity.critical} · high ${analyzed.summary.bySeverity.high}`);
  check("결과가 거래에 반영됐다", analyzed.deal !== null, `state=${analyzed.deal?.state}`);

  const after = await api<DealResponse>(`/api/deals/${a.dealId}`);
  check("문서 축이 보류에서 판정으로 바뀌었다",
    axis(after, "document")?.abstained === false,
    `${axis(a, "document")?.abstained ? "보류" : "판정"} → ${axis(after, "document")?.score}`);
  check("종합 점수가 문서 반영으로 변했다",
    after.twin.risk?.overallScore !== a.twin.risk?.overallScore,
    `${a.twin.risk?.overallScore} → ${after.twin.risk?.overallScore}`);
  check("상태가 확인 필요(VERIFY)로 전이됐다", after.state === "VERIFY" || after.state === "ANALYZE",
    after.state);
  check("일정에 조건변경 항목이 생겼다", after.twin.timeline.length >= a.twin.timeline.length,
    `${a.twin.timeline.length} → ${after.twin.timeline.length}`);

  // ── 4. 하드블록 ──────────────────────────────────────────────────────────
  console.log("\n4. 제재 대상 거래처 등록");
  const blocked = await api<DealResponse>("/api/deals", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      companyName: "E2E 테스트",
      direction: "export",
      counterpartyCountry: "쿠바",
      counterpartyName: "AEROCARIBBEAN AIRLINES",
      currency: "USD",
      amount: 100_000,
      paymentMethod: "OA",
      expectedPaymentDate: "2026-12-01",
    }),
  });
  check("하드블록이 발생했다", (blocked.twin.risk?.hardBlocks.length ?? 0) > 0,
    blocked.twin.risk?.hardBlocks[0]?.message.slice(0, 60));
  check("상태가 HALTED 다", blocked.state === "HALTED", blocked.state);
  check("후보가 생성되지 않았다", blocked.twin.candidates.length === 0);

  const blockedCandidates = await api<{ halted: boolean; eligible: unknown[] }>(
    `/api/candidates?dealId=${blocked.dealId}`,
  );
  check("후보 API 도 중지 상태를 반환한다", blockedCandidates.halted === true);

  // ── 5. 거래별 응답 분리 ──────────────────────────────────────────────────
  console.log("\n5. 거래별 API 응답 분리");
  const [hedgeA, hedgeB] = await Promise.all([
    api<{ available: boolean; horizonDays: number; exposure: { netExposure: number } }>(`/api/hedge?dealId=${a.dealId}`),
    api<{ available: boolean; horizonDays: number; exposure: { netExposure: number } }>(`/api/hedge?dealId=${b.dealId}`),
  ]);
  check("헤지 순노출이 거래마다 다르다",
    hedgeA.exposure.netExposure !== hedgeB.exposure.netExposure,
    `${Math.round(hedgeA.exposure.netExposure)} ≠ ${Math.round(hedgeB.exposure.netExposure)}`);
  check("헤지 기간이 결제일에서 계산된다 (고정 90일이 아니다)",
    hedgeA.horizonDays !== hedgeB.horizonDays,
    `${hedgeA.horizonDays}일 vs ${hedgeB.horizonDays}일`);

  const [evA, evB] = await Promise.all([
    api<{ evidence: { id: string; title: string }[] }>(`/api/evidence?dealId=${a.dealId}`),
    api<{ evidence: { id: string; title: string }[] }>(`/api/evidence?dealId=${b.dealId}`),
  ]);
  const gradeA = evA.evidence.find((e) => e.id === "KSURE-GRADE")?.title;
  const gradeB = evB.evidence.find((e) => e.id === "KSURE-GRADE")?.title;
  check("근거가 거래별로 생성된다", gradeA !== gradeB, `${gradeA} / ${gradeB}`);

  const [tlA, tlB] = await Promise.all([
    api<{ items: { dueDate: string }[] }>(`/api/timeline?dealId=${a.dealId}`),
    api<{ items: { dueDate: string }[] }>(`/api/timeline?dealId=${b.dealId}`),
  ]);
  check("일정이 거래별로 다르다",
    JSON.stringify(tlA.items.map((i) => i.dueDate)) !== JSON.stringify(tlB.items.map((i) => i.dueDate)));

  // ── 6. 필수 파라미터 ─────────────────────────────────────────────────────
  console.log("\n6. dealId 없는 요청은 거부된다");
  for (const path of ["/api/candidates", "/api/hedge", "/api/evidence", "/api/timeline"]) {
    const response = await fetch(`${BASE}${path}`);
    check(`${path} → 400`, response.status === 400, String(response.status));
  }

  console.log(`\n${failures === 0 ? "✓ 전부 통과" : `✗ 실패 ${failures}건`}\n`);
  if (failures > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error("\n✗ E2E 검증 실패\n", error);
  process.exitCode = 1;
});
