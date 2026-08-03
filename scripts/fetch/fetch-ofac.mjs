/**
 * fetch-ofac.mjs — OFAC 제재 리스트를 받아 registry 스키마로 변환한다.
 *
 *   node scripts/fetch-ofac.mjs
 *
 * 인증 불필요. 의존성 없음. 공공데이터포털 활용신청과 무관하게 언제든 실행된다.
 *
 * 출처: OFAC Sanctions List Service (미 재무부)
 *   sdn.csv  본체   ent_num, name, sdn_type, program, title, ...
 *   alt.csv  별칭   ent_num, alt_num, alt_type, alt_name, ...
 *   add.csv  주소   ent_num, add_num, address, city_state_zip, country, ...
 *   sdn.xml  헤더에 Publish_Date / Record_Count  ← as_of 와 무결성 검증에 쓴다
 *
 * 산출: data/fixtures/sanctions/ofac_sdn.csv
 *
 * ★ 이 리스트의 용도는 hard_block **신호**다. 판정이 아니다.
 *   매칭은 정규화 후 정확일치까지만 한다. 퍼지 매칭은 오탐으로 데모를 죽인다.
 *   최종 판단 주체는 항상 준법 담당이다.
 */

import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const BASE = "https://sanctionslistservice.ofac.treas.gov/api/PublicationPreview/exports";
const OUT = join(process.cwd(), "data/fixtures/sanctions/ofac_sdn.csv");
const NULL_TOKEN = "-0-"; // OFAC 의 결측 표기

async function get(path) {
  const res = await fetch(`${BASE}/${path}`);
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return res.text();
}

/** RFC4180 최소 준수. OFAC 은 이름·주소에 콤마가 흔해 split(",") 로는 반드시 깨진다. */
function parseCsv(text) {
  const rows = [];
  let row = [], field = "", q = false;
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  // OFAC 파일은 끝에 0x1A(DOS EOF 마커)가 붙는다. 제거하지 않으면 빈 행이 1개 더 잡힌다.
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

const clean = (v) => {
  const s = (v ?? "").trim();
  return s === NULL_TOKEN || s === "" ? "" : s;
};

const csvEscape = (v) => {
  const s = String(v ?? "");
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

async function main() {
  console.log("OFAC Sanctions List Service 에서 수집 중…\n");

  const [sdnRaw, altRaw, addRaw, xmlHead] = await Promise.all([
    get("sdn.csv"),
    get("alt.csv"),
    get("add.csv"),
    // XML 전체는 크다. 헤더만 필요하므로 앞부분만 읽는다.
    fetch(`${BASE}/sdn.xml`).then(async (r) => (await r.text()).slice(0, 2000)),
  ]);

  // --- 발행일·건수: 파일이 잘렸는지 여기서 잡는다 ---------------------------
  const pub = /<Publish_Date>(\d{2})\/(\d{2})\/(\d{4})<\/Publish_Date>/.exec(xmlHead);
  const cnt = /<Record_Count>(\d+)<\/Record_Count>/.exec(xmlHead);
  if (!pub) throw new Error("Publish_Date 를 찾지 못했다. as_of 없이는 적재하지 않는다.");
  const asOf = `${pub[3]}-${pub[1]}-${pub[2]}`;
  const declared = cnt ? Number(cnt[1]) : null;

  const sdn = parseCsv(sdnRaw);
  const alt = parseCsv(altRaw);
  const add = parseCsv(addRaw);

  console.log(`  발행일        ${asOf}`);
  console.log(`  선언 건수     ${declared ?? "?"}`);
  console.log(`  sdn/alt/add   ${sdn.length} / ${alt.length} / ${add.length}행`);

  if (declared !== null && sdn.length !== declared) {
    throw new Error(`건수 불일치: 선언 ${declared} vs 파싱 ${sdn.length}. 다운로드가 잘렸을 수 있다.`);
  }

  // --- 별칭·국가 인덱스 -----------------------------------------------------
  const aliases = new Map();   // ent_num -> Set<name>
  for (const r of alt) {
    const [ent, , , name] = r;
    const n = clean(name);
    if (!n) continue;
    if (!aliases.has(ent)) aliases.set(ent, new Set());
    aliases.get(ent).add(n);
  }

  const countries = new Map(); // ent_num -> Set<country>
  for (const r of add) {
    const ent = r[0], c = clean(r[4]);
    if (!c) continue;
    if (!countries.has(ent)) countries.set(ent, new Set());
    countries.get(ent).add(c);
  }

  // --- 변환 -----------------------------------------------------------------
  const header = ["list_id", "entity_id", "name", "sdn_type", "alias", "country", "program", "as_of"];
  const out = [header.join(",")];
  let skipped = 0;

  for (const r of sdn) {
    const [ent, name, type, program] = r;
    const nm = clean(name);
    if (!ent || !nm) { skipped++; continue; }

    out.push([
      "OFAC_SDN",
      ent.trim(),
      nm,
      clean(type) || "entity",                       // OFAC 은 법인을 -0- 로 둔다
      [...(aliases.get(ent) ?? [])].join(" | "),
      [...(countries.get(ent) ?? [])].join(" | "),
      clean(program),
      asOf,
    ].map(csvEscape).join(","));
  }

  mkdirSync(join(process.cwd(), "data/fixtures/sanctions"), { recursive: true });
  writeFileSync(OUT, out.join("\n") + "\n", "utf-8");

  console.log(`\n  → ${OUT}`);
  console.log(`     ${out.length - 1}건 적재${skipped ? `, ${skipped}건 제외(이름 없음)` : ""}`);
  console.log(`\n  registry.yaml 의 OFAC_SDN.as_of 를 ${asOf} 로 갱신할 것.\n`);
}

main().catch((e) => {
  console.error("실패:", e.message);
  process.exit(1);
});
