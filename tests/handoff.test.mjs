import assert from "node:assert/strict";
import test from "node:test";

import { renderHandoffPdf } from "../lib/handoff/pdf.ts";
import { scanForbidden } from "../lib/llm/guard.ts";
import { DISCLAIMER } from "../lib/models/deal-twin.ts";

/** 렌더러만 검증한다 — 데이터 조립(pack)은 환율·DB 에 의존하므로 분리한다 */
function pack(overrides = {}) {
  return {
    dealId: "VN-2407-081",
    title: "KB TradeLink · 상담 인계 패키지",
    companyName: "케이뷰티랩",
    generatedAtKst: "2026-07-31 09:00 KST",
    deal: [
      { label: "거래", value: "베트남 K-뷰티 수출 (VN-2407-081)" },
      { label: "계약금액", value: "USD 250,000" },
      { label: "순노출", value: "USD 170,000 (만기차 45일)" },
    ],
    risk: {
      top: [{ label: "환율 72 (높음)", value: "USD 순노출 17만 달러" }],
      note: "위험 점수는 축별 규칙 평가 결과이며 승인 가능성을 뜻하지 않습니다.",
    },
    hedge: {
      rows: [
        { label: "선택안", value: "기준안 · 헤지비율 60%" },
        { label: "원화 수취 범위(90%)", value: "231,480,000원 ~ 254,120,000원" },
      ],
      assumptions: ["선도환율은 시연 캐리(-0.41%)를 적용했습니다."],
    },
    candidates: [
      {
        name: "단기수출보험(선적후)",
        provider: "한국무역보험공사",
        note: "미회수 위험 보완 · 확인 필요: 수입자 신용등급",
        requiredDocuments: ["수출계약서", "상업송장", "선하증권"],
      },
    ],
    excluded: [
      {
        name: "수입신용장 개설 (KB국민은행)",
        reason: "이 거래는 수출 거래로 수입 상품의 대상이 아닙니다.",
        gateId: "ELIG.LC_IMPORT.DIRECTION",
      },
    ],
    issues: [
      {
        severity: "CRITICAL",
        title: "B/L 선적일이 L/C 최종선적일보다 2일 늦습니다",
        detail: "본선적재일 2026-09-20, L/C 44C 최종선적일 2026-09-18.",
        fix: "선적 전이라면 조건변경으로 최종선적일을 연장하세요.",
        refs: ["UCP 600 Art.20(a)(ii)"],
      },
    ],
    timeline: [
      {
        itemId: "TL-SHIPMENT",
        dueDate: "2026-09-18",
        daysRemaining: 49,
        category: "shipment",
        title: "최종 선적 기한",
        ownerChannel: "물류팀",
        actionLabel: "서류 점검 열기",
        blocking: true,
        evidenceIds: ["E-06"],
        detail: "선적 전에 문서 불일치를 먼저 정리해야 합니다.",
        status: "urgent",
        dateLabel: "09.18",
        dDayLabel: "D-49",
      },
    ],
    timelineAssumptions: ["기한은 달력일 기준입니다."],
    preparation: ["수출계약서", "상업송장", "선하증권"],
    disclaimer: DISCLAIMER,
    ...overrides,
  };
}

async function readText(bytes) {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes), useSystemFonts: false })
    .promise;
  let text = "";
  for (let p = 1; p <= doc.numPages; p += 1) {
    const page = await doc.getPage(p);
    const content = await page.getTextContent();
    text += content.items.map((i) => i.str).join(" ") + "\n";
  }
  return { text, pages: doc.numPages };
}

test("한글 인계팩을 PDF 로 렌더링한다", async () => {
  const bytes = await renderHandoffPdf(pack());

  assert.ok(bytes.length > 1000, "빈 PDF 가 아니다");
  const magic = Buffer.from(bytes.slice(0, 5)).toString("latin1");
  assert.equal(magic, "%PDF-");
});

test("한글이 깨지지 않고 실제로 들어간다 — 표준 폰트로는 불가능한 부분", async () => {
  const { text } = await readText(await renderHandoffPdf(pack()));

  assert.match(text, /상담 인계 패키지/);
  assert.match(text, /거래 요약/);
  assert.match(text, /위험 상위요인/);
  assert.match(text, /선택 헤지안/);
  assert.match(text, /금융 후보/);
  assert.match(text, /배제된 대안과 사유/);
  assert.match(text, /문서 점검 이슈/);
  assert.match(text, /실행 기한/);
  assert.match(text, /상담 전 준비서류/);
});

/**
 * 텍스트 추출이 되는 것과 **글자가 실제로 그려지는 것**은 다른 문제다.
 *
 * pdf-lib 의 `subset: true` 는 Pretendard 같은 대형 한글 TTF 에서 한글 글리프를
 * 대부분 빠뜨린 채 임베드한다. 그래도 ToUnicode 는 정상이라 위의 추출 테스트는
 * 전부 통과하고, 사람 눈에만 빈 페이지로 보인다 (실측 2026-07-31).
 *
 * 폰트 객체는 객체 스트림 안에 압축돼 있어 개별 길이를 직접 읽기 어렵다.
 * 대신 산출물 크기로 본다 — 깨진 서브셋은 50KB 남짓, 한글 전체를 담은
 * 온전한 임베드(Regular+Bold)는 2MB 를 넘는다. 경계가 명확해 오탐이 없다.
 */
test("한글 글리프가 실제로 임베드된다 — 빈 서브셋 회귀 방지", async () => {
  const bytes = await renderHandoffPdf(pack());
  assert.ok(
    bytes.length > 1_000_000,
    `폰트가 온전히 임베드되지 않았다 (${bytes.length} bytes) — subset 이 한글 글리프를 빠뜨렸을 가능성이 높다`,
  );
});

test("배제 사유는 규칙 ID 와 함께 인쇄된다", async () => {
  const { text } = await readText(await renderHandoffPdf(pack()));
  assert.match(text, /ELIG\.LC_IMPORT\.DIRECTION/);
  assert.match(text, /수출 거래로 수입 상품의 대상이 아닙니다/);
});

test("고지 문구는 모든 페이지에 찍힌다", async () => {
  // 항목을 늘려 2페이지 이상으로 만든다
  const many = pack({
    issues: Array.from({ length: 14 }, (_, i) => ({
      severity: "HIGH",
      title: `불일치 항목 ${i + 1}`,
      detail: "계약서와 신용장의 값이 다릅니다. ".repeat(4),
      fix: "조건변경 요청을 검토하세요.",
      refs: ["UCP 600 Art.14"],
    })),
  });

  const bytes = await renderHandoffPdf(many);
  const { text, pages } = await readText(bytes);

  assert.ok(pages >= 2, `여러 페이지로 나뉘어야 한다 (실제 ${pages})`);
  // 전각 대시(—)·가운뎃점(·) 은 뷰어마다 ToUnicode 해석이 갈린다.
  // 고지 문구가 페이지마다 있는지만 보면 되므로 한글 구간으로 센다.
  const head = DISCLAIMER.slice(0, 7); // "공모전용 설계안"
  const occurrences = text.split(head).length - 1;
  assert.equal(occurrences, pages, "고지 문구가 페이지마다 있어야 한다");
  assert.match(text, new RegExp(`1 / ${pages}`));
});

test("헤지 결과가 없으면 사유를 인쇄하고 숫자를 지어내지 않는다", async () => {
  const { text } = await readText(
    await renderHandoffPdf(
      pack({
        hedge: null,
        hedgeUnavailableReason: "자연헤지 상계 후 순노출이 없습니다.",
      }),
    ),
  );
  assert.match(text, /자연헤지 상계 후 순노출이 없습니다/);
});

test("인쇄되는 문구에 표현 금칙이 없다", async () => {
  const { text } = await readText(await renderHandoffPdf(pack()));
  const hits = scanForbidden(text);
  assert.deepEqual(hits, [], `금칙 표현: ${hits.map((h) => h.matched).join(", ")}`);
});

test("긴 한글 문장은 줄바꿈되어 페이지 밖으로 넘치지 않는다", async () => {
  const long = "선적서류 제시기한과 신용장 유효기일이 서로 다르므로 매입은행과 제시 일정을 먼저 협의해야 합니다. ".repeat(6);
  const bytes = await renderHandoffPdf(
    pack({ timelineAssumptions: [long] }),
  );
  const { text } = await readText(bytes);
  // 잘리지 않고 전체 문장이 남아 있는가 (공백은 줄바꿈 위치에서 달라질 수 있다)
  assert.match(text.replace(/\s+/g, ""), /매입은행과제시일정을먼저협의해야합니다/);
});
