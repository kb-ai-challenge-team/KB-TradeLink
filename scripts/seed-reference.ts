/**
 * 참조 데이터 적재. `pnpm run seed:reference`
 *
 * data/fixtures/*.csv (공공데이터 파일데이터 수집분) → Postgres 참조 테이블.
 * 앱은 CSV 를 읽지 않는다 — 런타임 경로는 항상 DB 다.
 *
 * 원칙 3가지
 *  1. 매핑 실패는 NULL 로 적재한다. 추정값을 만들지 않는다.
 *  2. 같은 키에 여러 행이 오면 as_of 최신만 남긴다 (원본에 구/신 국명이 공존한다).
 *  3. 적재할 때마다 reference_loads 에 건수·파일해시를 남긴다 — 감사 기록.
 *
 * 반복 실행 안전 (전부 upsert).
 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { closeDb, getSql } from "../lib/db/index";
import { dbConfigured } from "../lib/env";
import { dateOrNull, numOrNull, parseCsv } from "../lib/reference/csv";
import { lookupCountry } from "../lib/reference/countries";

/** 리포 루트 data/fixtures. FIXTURES_DIR 로 덮어쓸 수 있다. */
const FIXTURES = process.env.FIXTURES_DIR
  ? process.env.FIXTURES_DIR
  : fileURLToPath(new URL("../data/fixtures/", import.meta.url));

const BATCH = 1000;

interface LoadReport {
  target: string;
  sourceId: string;
  inserted: number;
  skipped: number;
  notes: string[];
}

async function readCsv(relPath: string) {
  const full = FIXTURES.endsWith("/") ? FIXTURES + relPath : `${FIXTURES}/${relPath}`;
  const text = await readFile(full, "utf8");
  return { rows: parseCsv(text), sha256: createHash("sha256").update(text).digest("hex") };
}

async function insertBatched(table: string, rows: Record<string, unknown>[], conflict: string) {
  const sql = getSql();
  for (let i = 0; i < rows.length; i += BATCH) {
    const chunk = rows.slice(i, i + BATCH);
    const cols = Object.keys(chunk[0]);
    const updates = cols.filter((c) => !conflict.includes(c));
    await sql`
      INSERT INTO ${sql(table)} ${sql(chunk, ...cols)}
      ON CONFLICT ${sql.unsafe(conflict)} DO UPDATE SET ${sql.unsafe(
        updates.map((c) => `${c} = EXCLUDED.${c}`).join(", "),
      )}
    `;
  }
}

async function recordLoad(r: LoadReport, sha: string, asOf: string | null) {
  const sql = getSql();
  await sql`
    INSERT INTO reference_loads (source_id, target, row_count, skipped, file_sha256, as_of)
    VALUES (${r.sourceId}, ${r.target}, ${r.inserted}, ${r.skipped}, ${sha}, ${asOf})
  `;
}

// -----------------------------------------------------------------------------
// 1. 국가 별칭 — 다른 적재의 조인 키이므로 가장 먼저
// -----------------------------------------------------------------------------
async function loadAliases(names: string[]): Promise<LoadReport> {
  const seen = new Map<string, { alias: string; iso2: string; source: string }>();
  let unmapped = 0;

  for (const name of names) {
    const hit = lookupCountry(name);
    if (!hit.iso2) {
      unmapped += 1;
      continue;
    }
    seen.set(name, { alias: name, iso2: hit.iso2, source: hit.source });
  }

  const rows = [...seen.values()];
  if (rows.length) await insertBatched("country_aliases", rows, "(alias)");

  return {
    target: "country_aliases",
    sourceId: "INTL_DISPLAYNAMES+CURATED",
    inserted: rows.length,
    skipped: unmapped,
    notes: [`매핑 실패 ${unmapped}건은 iso2=NULL 로 전파되어 국가축이 abstain 합니다.`],
  };
}

// -----------------------------------------------------------------------------
// 2. K-SURE 국가신용등급
// -----------------------------------------------------------------------------
async function loadCountryGrades(): Promise<{ report: LoadReport; names: string[]; sha: string }> {
  const { rows, sha256 } = await readCsv("ksure_country_grade.csv");
  const out: Record<string, unknown>[] = [];
  const names: string[] = [];
  let skipped = 0;
  let unmapped = 0;

  for (const r of rows) {
    const name = r.country_name_ko?.replace(/^"+|"+$/g, "").trim();
    const grade = numOrNull(r.grade);
    const asOf = dateOrNull(r.as_of);
    if (!name || grade === null || grade < 1 || grade > 7 || !asOf) {
      skipped += 1;
      continue;
    }
    names.push(name);
    const iso2 = lookupCountry(name).iso2;
    if (!iso2) unmapped += 1;

    out.push({
      country_name_ko: name,
      iso2,
      grade,
      // 원본에 grade_score 가 있어도 신뢰하지 않고 재계산한다 (단일 진실 원천)
      grade_score: GRADE_SCORE[grade] ?? null,
      as_of: asOf,
    });
  }

  // 같은 ISO 에 구/신 국명이 둘 다 오면 as_of 최신만 남긴다
  const byIso = new Map<string, Record<string, unknown>>();
  const isoLess: Record<string, unknown>[] = [];
  for (const row of out) {
    const iso = row.iso2 as string | null;
    if (!iso) {
      isoLess.push(row);
      continue;
    }
    const prev = byIso.get(iso);
    if (!prev || String(row.as_of) > String(prev.as_of)) byIso.set(iso, row);
  }
  const deduped = [...byIso.values(), ...isoLess];
  const dropped = out.length - deduped.length;

  if (deduped.length) await insertBatched("country_grades", deduped, "(country_name_ko)");

  return {
    report: {
      target: "country_grades",
      sourceId: "KSURE_COUNTRY_GRADE_FILE",
      inserted: deduped.length,
      skipped: skipped + dropped,
      notes: [
        `ISO 미매핑 ${unmapped}건 (소멸국·속령) — iso2 NULL`,
        `동일 ISO 중복 ${dropped}건은 as_of 최신만 유지`,
      ],
    },
    names,
    sha: sha256,
  };
}

/** OECD 국가위험도 1~7 → 위험점수. 05-rules §7 의 A~G map 은 실측 후 폐기됐다. */
const GRADE_SCORE: Record<number, number> = { 1: 0, 2: 5, 3: 12, 4: 22, 5: 32, 6: 45, 7: 60 };

// -----------------------------------------------------------------------------
// 3. K-SURE 국가별 신용위험지수
// -----------------------------------------------------------------------------
async function loadRiskIndex(): Promise<{ report: LoadReport; names: string[]; sha: string }> {
  const { rows, sha256 } = await readCsv("ksure_risk_index.csv");
  const out: Record<string, unknown>[] = [];
  const names: string[] = [];
  let skipped = 0;

  for (const r of rows) {
    const name = r.country_name_ko?.trim();
    const year = r.base_year?.trim();
    const idx = numOrNull(r.risk_index);
    const asOf = dateOrNull(r.as_of);
    if (!name || !year || idx === null || !asOf) {
      skipped += 1;
      continue;
    }
    names.push(name);
    out.push({
      country_name_ko: name,
      base_year: year,
      iso2: lookupCountry(name).iso2,
      risk_index: idx,
      eval_count: numOrNull(r.eval_count),
      default_count: numOrNull(r.default_count),
      as_of: asOf,
    });
  }

  if (out.length) await insertBatched("country_risk_index", out, "(country_name_ko, base_year)");

  return {
    report: {
      target: "country_risk_index",
      sourceId: "KSURE_RISK_INDEX_FILE",
      inserted: out.length,
      skipped,
      notes: ["26개국만 존재한다. 없는 국가는 거래처축 confidence 를 낮춘다."],
    },
    names,
    sha: sha256,
  };
}

// -----------------------------------------------------------------------------
// 4. 관세청 관세율표
// -----------------------------------------------------------------------------
async function loadTariff(): Promise<{ report: LoadReport; sha: string; asOf: string | null }> {
  const { rows, sha256 } = await readCsv("customs_tariff.csv");
  const seen = new Set<string>();
  const out: Record<string, unknown>[] = [];
  let skipped = 0;
  let expired = 0;
  const today = new Date().toISOString().slice(0, 10);

  for (const r of rows) {
    const hs = r.hs_code?.trim();
    const type = r.rate_type?.trim();
    const from = dateOrNull(r.effective_from);
    const asOf = dateOrNull(r.as_of);
    if (!hs || !type || !from || !asOf) {
      skipped += 1;
      continue;
    }
    const key = `${hs}|${type}|${from}`;
    if (seen.has(key)) {
      skipped += 1;
      continue;
    }
    seen.add(key);

    const to = dateOrNull(r.effective_to);
    if (to && to < today) expired += 1;

    out.push({
      hs_code: hs,
      rate_type: type,
      rate: numOrNull(r.rate),
      unit_amount: numOrNull(r.unit_amount),
      base_price: numOrNull(r.base_price),
      country_group: r.country_group?.trim() || null,
      use_type: r.use_type?.trim() || null,
      effective_from: from,
      effective_to: to,
      as_of: asOf,
    });
  }

  if (out.length) await insertBatched("customs_tariff", out, "(hs_code, rate_type, effective_from)");

  return {
    report: {
      target: "customs_tariff",
      sourceId: "CUSTOMS_TARIFF_FILE",
      inserted: out.length,
      skipped,
      notes: [
        `오늘(${today}) 기준 이미 만료된 행 ${expired}건 — 유효일 WHERE 필터의 실데이터 근거`,
        "한국의 수입 관세율이다. direction=export 에는 적용하지 않는다.",
      ],
    },
    sha: sha256,
    asOf: out.length ? String(out[0].as_of) : null,
  };
}

// -----------------------------------------------------------------------------
// 5. OFAC SDN
// -----------------------------------------------------------------------------
async function loadSanctions(): Promise<{ report: LoadReport; sha: string; asOf: string | null }> {
  const { rows, sha256 } = await readCsv("sanctions/ofac_sdn.csv");
  const seen = new Set<string>();
  const out: Record<string, unknown>[] = [];
  let skipped = 0;
  let asOf: string | null = null;

  for (const r of rows) {
    const listId = r.list_id?.trim() || "OFAC_SDN";
    const entityId = r.entity_id?.trim();
    const name = r.name?.trim();
    const rowAsOf = dateOrNull(r.as_of);
    if (!entityId || !name || !rowAsOf) {
      skipped += 1;
      continue;
    }
    const key = `${listId}|${entityId}`;
    if (seen.has(key)) {
      skipped += 1;
      continue;
    }
    seen.add(key);
    asOf ??= rowAsOf;

    out.push({
      list_id: listId,
      entity_id: entityId,
      name,
      name_norm: normalizeEntityName(name),
      sdn_type: r.sdn_type?.trim() || null,
      alias: r.alias?.trim() || null,
      country: r.country?.trim() || null,
      program: r.program?.trim() || null,
      as_of: rowAsOf,
    });
  }

  if (out.length) await insertBatched("sanctions_entities", out, "(list_id, entity_id)");

  return {
    report: {
      target: "sanctions_entities",
      sourceId: "OFAC_SDN",
      inserted: out.length,
      skipped,
      notes: ["제재 매칭은 하드블록이다. 위험 점수에 섞지 않는다."],
    },
    sha: sha256,
    asOf,
  };
}

/** 매칭 키. 법인격 접미사와 기호를 걷어낸다. */
export function normalizeEntityName(name: string): string {
  return name
    .toUpperCase()
    .replace(/[.,'"()\-]/g, " ")
    .replace(/\b(CO|LTD|LIMITED|INC|CORP|CORPORATION|LLC|PLC|GMBH|SA|SAS|BV|AG|PTE|PVT|JSC|OOO)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// -----------------------------------------------------------------------------

async function main() {
  if (!dbConfigured()) {
    console.error("DATABASE_URL 이 없습니다.");
    process.exitCode = 1;
    return;
  }

  console.log(`\n▸ 참조 데이터 적재  (${FIXTURES})\n`);
  const reports: LoadReport[] = [];

  // 국가 3종은 **전체 스냅샷**이다. 별칭 규칙이 바뀌면 이전 매핑이 남아선 안 되므로
  // upsert 가 아니라 교체한다. (베트남이 VD 로 적재됐던 행이 실제로 남았다)
  await getSql()`TRUNCATE country_grades, country_risk_index, country_aliases`;

  const grades = await loadCountryGrades();
  const risk = await loadRiskIndex();
  // 별칭은 두 소스에 등장한 이름 전체를 대상으로 한다
  const aliases = await loadAliases([...new Set([...grades.names, ...risk.names])]);
  const tariff = await loadTariff();
  const sanctions = await loadSanctions();

  await recordLoad(grades.report, grades.sha, null);
  await recordLoad(risk.report, risk.sha, null);
  await recordLoad(tariff.report, tariff.sha, tariff.asOf);
  await recordLoad(sanctions.report, sanctions.sha, sanctions.asOf);

  reports.push(aliases, grades.report, risk.report, tariff.report, sanctions.report);

  for (const r of reports) {
    console.log(`  ${r.target.padEnd(20)} ${String(r.inserted).padStart(6)}행  (제외 ${r.skipped})`);
    for (const n of r.notes) console.log(`    · ${n}`);
  }

  const sql = getSql();
  const [vn] = await sql`SELECT grade, grade_score, as_of FROM country_grades WHERE iso2 = 'VN'`;
  const [ru] = await sql`SELECT grade, grade_score FROM country_grades WHERE iso2 = 'RU'`;
  console.log(`\n  검증  VN 등급 ${vn?.grade}(${vn?.grade_score}점, ${vn?.as_of?.toISOString?.().slice(0, 10)})  ·  RU 등급 ${ru?.grade}(${ru?.grade_score}점)`);
  console.log("\n✓ 적재 완료\n");
}

main()
  .catch((error) => {
    console.error("\n✗ 적재 실패\n", error);
    process.exitCode = 1;
  })
  .finally(() => closeDb());
