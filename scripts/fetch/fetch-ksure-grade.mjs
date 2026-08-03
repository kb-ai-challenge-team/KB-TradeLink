/**
 * fetch-ksure-grade.mjs — K-SURE 국가신용등급을 받아 registry 스키마로 변환한다.
 *
 *   node scripts/fetch-ksure-grade.mjs
 *
 * ★ 공공데이터포털 **파일데이터**라 활용신청·로그인이 필요 없다.
 *   API(15144256)는 신청이 막혀 있지만 이건 지금 받아진다.
 *
 * 출처: 공공데이터포털 15129837 「한국무역보험공사_국가신용등급」
 *   컬럼: 국가명, 국가등급, 등급평가일자
 *   특성: 2006~2026 **20년 이력** 3,546행 / 309개국 / 인코딩 EUC-KR
 *
 * 실측으로 확인된 것 3가지 (설계 반영 필수)
 *   ① 등급이 A~G 가 아니라 **1~7** 이다 (OECD 국가위험도 분류 방식, 1=최우량).
 *      05-rules-and-knowledge §7 의 {A:0,...,G:60} map 은 틀렸다.
 *   ② **국가마다 최신 평가일이 다르다** (베트남 2025-07-03 / 러시아 2026-02-06).
 *      전역 as_of 하나로 퉁칠 수 없다 → 행마다 as_of 를 따로 갖는다.
 *   ③ Content-Type 은 utf-8 이라고 하지만 실제 바이트는 EUC-KR 이다.
 */

import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const PAGE = "https://www.data.go.kr/data/15129837/fileData.do";
const DOWNLOAD =
  "https://www.data.go.kr/cmm/cmm/fileDownload.do?atchFileId=FILE_000000003625975&fileDetailSn=1";
const OUT = join(process.cwd(), "data/fixtures/ksure_country_grade.csv");

/** 등급 1~7 → 위험점수. 05-rules-and-knowledge §7 country 축 입력. */
const GRADE_SCORE = { 1: 0, 2: 5, 3: 12, 4: 22, 5: 32, 6: 45, 7: 60 };

const csvEscape = (v) => {
  const s = String(v ?? "");
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

function parseCsv(text) {
  const rows = [];
  let row = [], field = "", q = false;
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  text = text.replace(/\x1a+\s*$/, "");
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; }
      else field += c;
      continue;
    }
    if (c === '"') { q = true; continue; }
    if (c === ",") { row.push(field); field = ""; continue; }
    if (c === "\r") continue;
    if (c === "\n") { row.push(field); rows.push(row); row = []; field = ""; continue; }
    field += c;
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

async function main() {
  console.log("공공데이터포털 15129837 「한국무역보험공사_국가신용등급」 수집 중…\n");

  const res = await fetch(DOWNLOAD, {
    headers: { "User-Agent": "Mozilla/5.0", Referer: PAGE },
  });
  if (!res.ok) throw new Error(`다운로드 실패: HTTP ${res.status}`);

  // ★ 헤더의 charset 을 믿지 않는다. 실제 바이트는 EUC-KR 이다.
  const buf = new Uint8Array(await res.arrayBuffer());
  const text = new TextDecoder("euc-kr").decode(buf);

  const rows = parseCsv(text);
  const header = rows[0].map((h) => h.trim());
  const need = ["국가명", "국가등급", "등급평가일자"];
  for (const c of need) {
    if (!header.includes(c)) {
      throw new Error(`컬럼 "${c}" 이 없다. 원본 스키마가 바뀌었을 수 있다. 헤더: ${header.join(",")}`);
    }
  }
  const [iName, iGrade, iDate] = need.map((c) => header.indexOf(c));

  // --- 국가별 최신 평가만 남긴다 -------------------------------------------
  const latest = new Map();
  let skipped = 0;
  for (let r = 1; r < rows.length; r++) {
    const name = (rows[r][iName] ?? "").trim();
    const grade = (rows[r][iGrade] ?? "").trim();
    const date = (rows[r][iDate] ?? "").trim();
    if (!name || !grade || !date) { skipped++; continue; }
    if (!/^[1-7]$/.test(grade)) { skipped++; continue; }

    const prev = latest.get(name);
    if (!prev || date > prev.date) latest.set(name, { name, grade, date });
  }

  const out = [
    ["country_name_ko", "grade", "grade_score", "as_of"].join(","),
    ...[...latest.values()]
      .sort((a, b) => a.name.localeCompare(b.name, "ko"))
      .map((c) => [c.name, c.grade, GRADE_SCORE[Number(c.grade)], c.date].map(csvEscape).join(",")),
  ];

  mkdirSync(join(process.cwd(), "data/fixtures"), { recursive: true });
  writeFileSync(OUT, out.join("\n") + "\n", "utf-8");

  const dates = [...latest.values()].map((c) => c.date).sort();
  const dist = {};
  for (const c of latest.values()) dist[c.grade] = (dist[c.grade] ?? 0) + 1;

  console.log(`  원본        ${rows.length - 1}행 (2006~2026 이력)`);
  console.log(`  국가별 최신 ${latest.size}개국${skipped ? `, ${skipped}행 제외` : ""}`);
  console.log(`  평가일 범위 ${dates[0]} ~ ${dates[dates.length - 1]}`);
  console.log(`  등급 분포   ${JSON.stringify(dist)}  (1=최우량, 7=최고위험)`);
  console.log(`\n  → ${OUT}\n`);
  console.log(`  ★ 국가마다 as_of 가 다르다. 전역 기준일로 퉁치지 말 것.`);
  console.log(`  ★ 등급은 1~7 이다. risk_axes.yaml 의 A~G map 을 교체할 것.\n`);
}

main().catch((e) => {
  console.error("실패:", e.message);
  console.error("\n수동 경로: " + PAGE + " 에서 CSV 다운로드 후 data/fixtures/ 에 저장");
  process.exit(1);
});
