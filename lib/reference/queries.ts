/**
 * 참조 데이터 조회. 위험 엔진과 규칙 엔진이 쓴다.
 *
 * 전부 DB 를 읽는다 — CSV 를 런타임에 파싱하지 않는다.
 * 값이 없으면 null 을 반환하고, 호출부는 그것을 "판정 보류"로 전파한다.
 * 절대 기본값으로 채우지 않는다 (README §안전 설계).
 *
 * 모든 반환값에 Provenance 가 붙는다. 화면의 숫자를 클릭했을 때
 * "어느 파일의 몇 년도 행인지"가 나와야 하기 때문이다.
 */
import { getSql } from "@/lib/db";
import type { Provenance } from "@/lib/models/deal-twin";

/** 소스별 신선도 SLA. 초과하면 stale 배지가 뜬다. */
const SLA_DAYS: Record<string, number> = {
  KSURE_COUNTRY_GRADE_FILE: 550, // 연 1회 평가 — 90일 기준이면 전 국가가 stale 이다
  KSURE_RISK_INDEX_FILE: 550,
  CUSTOMS_TARIFF_FILE: 400,
  OFAC_SDN: 30,
};

function provenance(sourceId: string, asOf: string, license: Provenance["license"] = "public"): Provenance {
  const sla = SLA_DAYS[sourceId] ?? 90;
  const ageDays = (Date.now() - new Date(asOf).getTime()) / 86_400_000;
  return {
    sourceId,
    asOf,
    fetchedAt: new Date().toISOString(),
    qualityFlag: ageDays > sla ? "stale" : "ok",
    license,
  };
}

function iso(value: unknown): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value ?? "").slice(0, 10);
}

// -----------------------------------------------------------------------------

export interface CountryGrade {
  iso2: string;
  countryNameKo: string;
  /** OECD 국가위험도 1(최우량) ~ 7(최고위험) */
  grade: number;
  /** 0 ~ 60 */
  gradeScore: number;
  provenance: Provenance;
}

export async function getCountryGrade(iso2: string): Promise<CountryGrade | null> {
  const rows = await getSql()`
    SELECT iso2, country_name_ko, grade, grade_score, as_of, source_id
    FROM country_grades
    WHERE iso2 = ${iso2.toUpperCase()}
    LIMIT 1
  `;
  const r = rows[0];
  if (!r) return null;
  return {
    iso2: String(r.iso2),
    countryNameKo: String(r.country_name_ko),
    grade: Number(r.grade),
    gradeScore: Number(r.grade_score),
    provenance: provenance(String(r.source_id), iso(r.as_of)),
  };
}

export interface CountryRiskIndex {
  iso2: string;
  countryNameKo: string;
  baseYear: string;
  /** 해당국 바이어 중 신용불량(R급) 비율 % */
  riskIndex: number;
  evalCount: number | null;
  defaultCount: number | null;
  provenance: Provenance;
}

/** 최신 base_year 1건. 26개국만 존재하므로 대부분의 국가는 null 이다. */
export async function getCountryRiskIndex(iso2: string): Promise<CountryRiskIndex | null> {
  const rows = await getSql()`
    SELECT iso2, country_name_ko, base_year, risk_index, eval_count, default_count, as_of, source_id
    FROM country_risk_index
    WHERE iso2 = ${iso2.toUpperCase()}
    ORDER BY base_year DESC
    LIMIT 1
  `;
  const r = rows[0];
  if (!r) return null;
  return {
    iso2: String(r.iso2),
    countryNameKo: String(r.country_name_ko),
    baseYear: String(r.base_year),
    riskIndex: Number(r.risk_index),
    evalCount: r.eval_count === null ? null : Number(r.eval_count),
    defaultCount: r.default_count === null ? null : Number(r.default_count),
    provenance: provenance(String(r.source_id), iso(r.as_of)),
  };
}

/** 신용위험지수 전체 분포 — 한 나라의 값이 상대적으로 어디쯤인지 말하려면 필요하다. */
export async function getRiskIndexDistribution(): Promise<{ min: number; max: number; median: number; n: number } | null> {
  const rows = await getSql()`
    SELECT risk_index FROM country_risk_index
    WHERE base_year = (SELECT max(base_year) FROM country_risk_index)
    ORDER BY risk_index
  `;
  if (rows.length === 0) return null;
  const values = rows.map((r) => Number(r.risk_index));
  return {
    min: values[0],
    max: values[values.length - 1],
    median: values[Math.floor(values.length / 2)],
    n: values.length,
  };
}

// -----------------------------------------------------------------------------

export interface SanctionsHit {
  listId: string;
  entityId: string;
  name: string;
  sdnType: string | null;
  country: string | null;
  program: string | null;
  /** exact = 정규화 후 완전일치, fuzzy = 유사도 매칭 */
  matchType: "exact" | "fuzzy";
  similarity: number;
  provenance: Provenance;
}

/** 매칭 키 정규화. seed 스크립트와 **같은 규칙**이어야 한다. */
export function normalizeEntityName(name: string): string {
  return name
    .toUpperCase()
    .replace(/[.,'"()\-]/g, " ")
    .replace(/\b(CO|LTD|LIMITED|INC|CORP|CORPORATION|LLC|PLC|GMBH|SA|SAS|BV|AG|PTE|PVT|JSC|OOO)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * 제재 명단 조회.
 *
 * 완전일치를 먼저 보고, 없으면 trigram 유사도로 후보를 본다.
 * ★ fuzzy 히트는 **하드블록을 만들지 않는다.** 동명이인·유사상호로 거래를 막으면
 *   오탐 한 번에 신뢰를 잃는다. fuzzy 는 "준법 확인 필요" 경고로만 올린다.
 */
export async function screenSanctions(name: string, threshold = 0.55): Promise<SanctionsHit[]> {
  const norm = normalizeEntityName(name);
  if (norm.length < 3) return [];

  const rows = await getSql()`
    SELECT list_id, entity_id, name, sdn_type, country, program, as_of, source_id,
           similarity(name_norm, ${norm}) AS sim,
           (name_norm = ${norm}) AS exact
    FROM sanctions_entities
    WHERE name_norm = ${norm} OR name_norm % ${norm}
    ORDER BY exact DESC, sim DESC
    LIMIT 10
  `;

  return rows
    .filter((r) => r.exact === true || Number(r.sim) >= threshold)
    .map((r) => ({
      listId: String(r.list_id),
      entityId: String(r.entity_id),
      name: String(r.name),
      sdnType: r.sdn_type ? String(r.sdn_type) : null,
      country: r.country ? String(r.country) : null,
      program: r.program ? String(r.program) : null,
      matchType: r.exact === true ? ("exact" as const) : ("fuzzy" as const),
      similarity: r.exact === true ? 1 : Number(r.sim),
      provenance: provenance(String(r.source_id), iso(r.as_of)),
    }));
}

/** 명단 자체의 기준일 — "언제 받은 명단으로 조회했는가" */
export async function getSanctionsAsOf(): Promise<Provenance | null> {
  const rows = await getSql()`SELECT max(as_of) AS as_of, source_id FROM sanctions_entities GROUP BY source_id LIMIT 1`;
  const r = rows[0];
  if (!r?.as_of) return null;
  return provenance(String(r.source_id), iso(r.as_of));
}

// -----------------------------------------------------------------------------

export interface TariffRate {
  hsCode: string;
  rateType: string;
  rate: number | null;
  effectiveFrom: string;
  effectiveTo: string | null;
  provenance: Provenance;
}

/**
 * HS 코드의 유효 관세율.
 *
 * ★ 유효일은 **WHERE 절**이다. 사후 필터가 아니다 — 만료된 협정세율은 애초에
 *   조회되지 않는다. 실제로 데모 품목(HS 3304)의 EU·영국 협정세율 26행이
 *   2026-06-30 만료되어 여기서 잘린다.
 */
export async function getTariffRates(hsCode: string, onDate?: string): Promise<TariffRate[]> {
  const day = onDate ?? new Date().toISOString().slice(0, 10);
  const rows = await getSql()`
    SELECT hs_code, rate_type, rate, effective_from, effective_to, as_of, source_id
    FROM customs_tariff
    WHERE hs_code = ${hsCode}
      AND effective_from <= ${day}::date
      AND (effective_to IS NULL OR effective_to >= ${day}::date)
    ORDER BY rate NULLS LAST
  `;
  return rows.map((r) => ({
    hsCode: String(r.hs_code),
    rateType: String(r.rate_type),
    rate: r.rate === null ? null : Number(r.rate),
    effectiveFrom: iso(r.effective_from),
    effectiveTo: r.effective_to ? iso(r.effective_to) : null,
    provenance: provenance(String(r.source_id), iso(r.as_of)),
  }));
}

/** 같은 HS 의 만료된 세율 — "왜 이 협정세율이 후보에서 빠졌는가"의 근거 */
export async function getExpiredTariffRates(hsCode: string, onDate?: string): Promise<TariffRate[]> {
  const day = onDate ?? new Date().toISOString().slice(0, 10);
  const rows = await getSql()`
    SELECT hs_code, rate_type, rate, effective_from, effective_to, as_of, source_id
    FROM customs_tariff
    WHERE hs_code = ${hsCode} AND effective_to IS NOT NULL AND effective_to < ${day}::date
    ORDER BY effective_to DESC
  `;
  return rows.map((r) => ({
    hsCode: String(r.hs_code),
    rateType: String(r.rate_type),
    rate: r.rate === null ? null : Number(r.rate),
    effectiveFrom: iso(r.effective_from),
    effectiveTo: r.effective_to ? iso(r.effective_to) : null,
    provenance: provenance(String(r.source_id), iso(r.as_of)),
  }));
}

/** HS10 이 관세율표에 존재하는가 — Intake 단계의 품목코드 유효성 검사 */
export async function hsCodeExists(hsCode: string): Promise<boolean> {
  const rows = await getSql()`SELECT 1 FROM customs_tariff WHERE hs_code = ${hsCode} LIMIT 1`;
  return rows.length > 0;
}
