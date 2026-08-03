/**
 * fetch-ksure-risk-index.mjs — K-SURE 국가별 신용위험지수를 받아 변환한다.
 *
 *   node scripts/fetch-ksure-risk-index.mjs
 *
 * 출처: 공공데이터포털 15131549 「한국무역보험공사_주요 국가별 신용위험지수」
 *   파일데이터 → 활용신청·로그인 불필요
 *   컬럼: 기준년도, 국가, 신용위험지수, 신용평가건수, 신용불량등급건수
 *
 * 지표 정의(원본 설명):
 *   K-SURE 가 신용등급을 평가한 **국외기업** 중 신용불량(R급)으로 분류된 비율.
 *   전체 평가건(A~G, R) 대비 R급 비율. 높을수록 수출대금 미회수 위험이 크다.
 *
 * 국가등급(15129837)과의 차이 — 둘 다 쓰는 이유
 *   국가등급   = 국가의 상환능력에 대한 **전망**  (1~7, 연 1회 평가)
 *   신용위험지수 = 그 나라 바이어의 실제 **부실 실적** (%, 연 1회 집계)
 *   전자는 country 축 기본점수, 후자는 counterparty 축 보정에 쓴다.
 *
 * ⚠️ 한계 2가지 — UI에 반드시 표시할 것
 *   ① 26개국만 있다. 주요 교역국 외에는 값이 없다 → 없으면 축 confidence 를 낮춘다.
 *   ② 최신이 2023년이다. 2년 이상 지난 값이므로 stale 배지가 뜬다.
 */

import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const PAGE = "https://www.data.go.kr/data/15131549/fileData.do";
const DOWNLOAD =
  "https://www.data.go.kr/cmm/cmm/fileDownload.do?atchFileId=FILE_000000003003113&fileDetailSn=1";
const OUT = join(process.cwd(), "data/fixtures/ksure_risk_index.csv");

const csvEscape = (v) => {
  const s = String(v ?? "");
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

async function main() {
  console.log("공공데이터포털 15131549 「국가별 신용위험지수」 수집 중…\n");

  const res = await fetch(DOWNLOAD, {
    headers: { "User-Agent": "Mozilla/5.0", Referer: PAGE },
  });
  if (!res.ok) throw new Error(`다운로드 실패: HTTP ${res.status}`);

  // 헤더의 charset 을 믿지 않는다. 공공데이터 CSV 는 EUC-KR 이 흔하다.
  const buf = new Uint8Array(await res.arrayBuffer());
  const text = new TextDecoder("euc-kr").decode(buf);

  const lines = text.replace(/\x1a+\s*$/, "").trim().split(/\r?\n/);
  const header = lines[0].split(",").map((h) => h.trim());
  const need = ["기준년도", "국가", "신용위험지수", "신용평가건수", "신용불량등급건수"];
  for (const c of need) {
    if (!header.includes(c)) {
      throw new Error(`컬럼 "${c}" 없음. 원본 스키마 변경 가능성. 헤더: ${header.join(",")}`);
    }
  }
  const [iY, iC, iIdx, iEval, iBad] = need.map((c) => header.indexOf(c));

  const rows = [];
  let skipped = 0;
  for (const line of lines.slice(1)) {
    const f = line.split(",").map((x) => x.trim());
    const year = f[iY], name = f[iC];
    if (!/^\d{4}$/.test(year) || !name) { skipped++; continue; }
    rows.push({
      country_name_ko: name,
      base_year: year,
      risk_index: f[iIdx],
      eval_count: f[iEval],
      default_count: f[iBad],
      // 연간 집계이므로 기준시점은 해당 연도 말일로 둔다
      as_of: `${year}-12-31`,
    });
  }

  rows.sort((a, b) => b.base_year.localeCompare(a.base_year) ||
                      a.country_name_ko.localeCompare(b.country_name_ko, "ko"));

  const cols = ["country_name_ko", "base_year", "risk_index", "eval_count", "default_count", "as_of"];
  writeFileSync(
    OUT,
    [cols.join(","), ...rows.map((r) => cols.map((c) => csvEscape(r[c])).join(","))].join("\n") + "\n",
    "utf-8"
  );

  const years = [...new Set(rows.map((r) => r.base_year))].sort();
  const latest = years[years.length - 1];
  const cur = rows.filter((r) => r.base_year === latest);
  const top = [...cur].sort((a, b) => Number(b.risk_index) - Number(a.risk_index)).slice(0, 3);

  mkdirSync(join(process.cwd(), "data/fixtures"), { recursive: true });
  console.log(`  ${rows.length}행${skipped ? `, ${skipped}행 제외` : ""} / 연도 ${years.join(", ")}`);
  console.log(`  최신 ${latest}년: ${cur.length}개국`);
  console.log(`  위험 상위: ${top.map((r) => `${r.country_name_ko} ${r.risk_index}%`).join(" · ")}`);
  console.log(`\n  → ${OUT}\n`);
  console.log(`  ⚠️ 26개국만 있다. 없는 국가는 축 confidence 를 낮출 것.`);
  console.log(`  ⚠️ 최신이 ${latest}년이다. stale 배지가 뜨는 게 정상이다.\n`);
}

main().catch((e) => {
  console.error("실패:", e.message);
  console.error("\n수동 경로: " + PAGE);
  process.exit(1);
});
