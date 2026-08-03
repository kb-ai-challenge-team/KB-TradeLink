import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { checkDocuments, RULE_COUNT } from "../lib/documents/rules.ts";
import {
  daysBetween,
  normalizeAmount,
  normalizeDate,
  normalizeIncoterms,
  normalizeParty,
  normalizePort,
  normalizeTolerance,
} from "../lib/documents/normalize.ts";

const root = new URL("../", import.meta.url);

test("날짜 정규화 — L/C 는 YYMMDD, 계약서는 ISO", () => {
  assert.equal(normalizeDate("260918"), "2026-09-18");
  assert.equal(normalizeDate("2026-09-20"), "2026-09-20");
  assert.equal(normalizeDate("2026.09.20"), "2026-09-20");
  assert.equal(normalizeDate("18-SEP-2026"), "2026-09-18");
  assert.equal(normalizeDate("설명 텍스트"), null, "파싱 불가는 null 이어야 오탐이 안 난다");
  assert.equal(daysBetween("2026-09-18", "2026-09-20"), 2);
});

test("당사자·항구·조건 정규화", () => {
  assert.equal(normalizeParty("K-BEAUTY GLOBAL CO., LTD."), normalizeParty("K-Beauty Global Co.,Ltd"));
  assert.equal(normalizePort("BUSAN, KOREA"), "KRPUS");
  assert.equal(normalizePort("Hai Phong"), "VNHPH");
  assert.equal(normalizeIncoterms("CIF HAIPHONG INCOTERMS 2020"), "CIF");
  assert.equal(normalizeAmount("USD 250,000.00"), 250000);
  assert.deepEqual(normalizeTolerance("05/05"), { plus: 5, minus: 5 });
});

function field(name, rawValue, page = 1, bbox = [0, 0, 10, 10]) {
  return { name, rawValue, value: null, page, bbox, confidence: 0.9, normalizedBy: "regex", userConfirmed: false };
}

function doc(documentId, docType, fields) {
  return { documentId, docType, filename: `${documentId}.pdf`, pageCount: 1, fields, version: 1, uploadedAt: "" };
}

test("Critical — B/L 선적일이 L/C 최종선적일보다 늦으면 탐지한다", () => {
  const found = checkDocuments([
    doc("bl", "BILL_OF_LADING", [field("shipped_on_board_date", "2026-09-20")]),
    doc("lc", "LETTER_OF_CREDIT", [field("latest_shipment_date", "260918")]),
  ]);
  const hit = found.find((d) => d.ruleId === "DOC.CRIT.SHIPMENT_AFTER_LATEST");
  assert.ok(hit, "Critical 을 놓쳤다");
  assert.equal(hit.severity, "critical");
  assert.equal(hit.checkType, "deterministic", "Critical 은 결정적 규칙이 근거여야 한다");
  assert.equal(hit.docRefs.length, 2, "교차문서 근거 2건이 필요하다 (불변조건 I5)");
  assert.ok(hit.amendmentDraft?.includes("44C"), "조건변경 초안이 없다");
});

test("선적일이 기한 내면 탐지하지 않는다", () => {
  const found = checkDocuments([
    doc("bl", "BILL_OF_LADING", [field("shipped_on_board_date", "2026-09-17")]),
    doc("lc", "LETTER_OF_CREDIT", [field("latest_shipment_date", "260918")]),
  ]);
  assert.equal(found.filter((d) => d.ruleId === "DOC.CRIT.SHIPMENT_AFTER_LATEST").length, 0);
});

test("정규화 실패는 불일치로 올리지 않는다 (오탐 방지)", () => {
  const found = checkDocuments([
    doc("bl", "BILL_OF_LADING", [field("shipped_on_board_date", "확인 필요")]),
    doc("lc", "LETTER_OF_CREDIT", [field("latest_shipment_date", "260918")]),
  ]);
  assert.equal(found.length, 0, "파싱 실패를 불일치로 보고했다");
});

test("법인격 표기 차이는 당사자 불일치가 아니다", () => {
  const found = checkDocuments([
    doc("inv", "COMMERCIAL_INVOICE", [field("seller", "K-Beauty Global Co.,Ltd")]),
    doc("lc", "LETTER_OF_CREDIT", [field("beneficiary", "K-BEAUTY GLOBAL CO., LTD.")]),
  ]);
  assert.equal(found.filter((d) => d.ruleId === "DOC.CRIT.PARTY_MISMATCH").length, 0);
});

test("수익자 값에 주소가 딸려와도 당사자 불일치가 아니다 (SWIFT 59 는 여러 줄)", () => {
  const found = checkDocuments([
    doc("inv", "COMMERCIAL_INVOICE", [field("seller", "DAESUNG PRECISION CO., LTD.")]),
    doc("lc", "LETTER_OF_CREDIT", [
      field("beneficiary", "DAESUNG PRECISION CO., LTD. 42 GONGDAN-RO, CHANGWON, KOREA"),
    ]),
  ]);
  assert.equal(found.filter((d) => d.ruleId === "DOC.CRIT.PARTY_MISMATCH").length, 0);
});

test("실제로 다른 회사면 당사자 불일치를 잡는다", () => {
  const found = checkDocuments([
    doc("inv", "COMMERCIAL_INVOICE", [field("seller", "HANBIT COSMETIC CO., LTD.")]),
    doc("lc", "LETTER_OF_CREDIT", [field("beneficiary", "K-BEAUTY GLOBAL CO., LTD.")]),
  ]);
  const hit = found.find((d) => d.ruleId === "DOC.CRIT.PARTY_MISMATCH");
  assert.ok(hit, "다른 회사인데 통과시켰다");
  assert.equal(hit.severity, "critical");
});

test("Incoterms 불일치를 High 로 잡는다", () => {
  const found = checkDocuments([
    doc("inv", "COMMERCIAL_INVOICE", [field("incoterms", "CIF HAIPHONG INCOTERMS 2020")]),
    doc("lc", "LETTER_OF_CREDIT", [field("incoterms", "FOB BUSAN INCOTERMS 2020")]),
  ]);
  const hit = found.find((d) => d.ruleId === "DOC.HIGH.INCOTERMS_MISMATCH");
  assert.ok(hit);
  assert.equal(hit.severity, "high");
});

test("Invoice 금액이 허용오차 안이면 통과한다", () => {
  const fields = (amount) => [field("amount", amount)];
  const within = checkDocuments([
    doc("inv", "COMMERCIAL_INVOICE", fields("252,000.00")),
    doc("lc", "LETTER_OF_CREDIT", [field("amount", "250,000.00"), field("tolerance", "05/05")]),
  ]);
  assert.equal(within.filter((d) => d.ruleId === "DOC.CRIT.AMOUNT_MISMATCH").length, 0);

  const outside = checkDocuments([
    doc("inv", "COMMERCIAL_INVOICE", fields("280,000.00")),
    doc("lc", "LETTER_OF_CREDIT", [field("amount", "250,000.00"), field("tolerance", "05/05")]),
  ]);
  assert.equal(outside.filter((d) => d.ruleId === "DOC.CRIT.AMOUNT_MISMATCH").length, 1);
});

test("규칙은 12종이며 severity 순으로 정렬된다", () => {
  assert.equal(RULE_COUNT, 12);
  const found = checkDocuments([
    doc("inv", "COMMERCIAL_INVOICE", [field("incoterms", "CIF"), field("amount", "280,000.00")]),
    doc("lc", "LETTER_OF_CREDIT", [field("incoterms", "FOB"), field("amount", "250,000.00")]),
  ]);
  const order = { critical: 0, high: 1, medium: 2, low: 3 };
  for (let i = 1; i < found.length; i += 1) {
    assert.ok(order[found[i - 1].severity] <= order[found[i].severity], "severity 정렬이 깨졌다");
  }
});

test("시연 3케이스의 문서와 정답 라벨이 갖춰져 있다", async () => {
  const manifest = JSON.parse(await readFile(new URL("data/documents/cases.json", root), "utf8"));
  assert.equal(manifest.cases.length, 3, "시연 케이스는 3건이다");

  for (const c of manifest.cases) {
    assert.ok(c.documents.length >= 3, `${c.id} 의 서류가 부족하다`);
    assert.ok(c.dates.contractDate && c.dates.latestShipmentDate, `${c.id} 의 기준일이 없다`);
    // 서류 파일이 실제로 있어야 seed:showcase 가 붙일 수 있다
    for (const doc of c.documents) {
      await readFile(new URL(`data/documents/${c.id}/${doc.file}`, root));
    }
    const gold = JSON.parse(
      await readFile(new URL(`data/documents/${c.id}/gold-labels.json`, root), "utf8"),
    );
    assert.ok(Object.keys(gold.fields).length >= 3, `${c.id} 의 정답 라벨이 없다`);
    assert.ok(Array.isArray(gold.expectedDiscrepancies));
  }

  // 케이스 1 은 불일치를 심어둔 케이스 — Critical 이 없으면 시연이 성립하지 않는다
  const case1 = JSON.parse(
    await readFile(new URL("data/documents/case1-vietnam/gold-labels.json", root), "utf8"),
  );
  assert.ok(case1.expectedDiscrepancies.length >= 4);
  assert.ok(case1.expectedDiscrepancies.some((d) => d.severity === "critical"));

  // 케이스 2·3 은 기대 불일치가 0건이다. 여기서 뭔가 나오면 그것이 오탐이다.
  for (const id of ["case2-cuba", "case3-indonesia"]) {
    const gold = JSON.parse(await readFile(new URL(`data/documents/${id}/gold-labels.json`, root), "utf8"));
    assert.equal(gold.expectedDiscrepancies.length, 0, `${id} 는 정상 서류 케이스다`);
  }

  // 오류를 하드코딩하지 않았음을 보장 — 값은 문서에, 탐지는 규칙에
  const rules = await readFile(new URL("lib/documents/rules.ts", root), "utf8");
  assert.doesNotMatch(rules, /2026-09-20|260918/, "규칙에 샘플 문서 값이 하드코딩됐다");
});
