/**
 * 정규화 — Document Guard 작업의 절반.
 *
 * 무역서류는 같은 값을 다르게 쓴다. 정규화가 약하면 규칙이 오탐을 쏟아내고,
 * 오탐은 신뢰를 가장 빨리 깎는다. (design/07-document-guard §3)
 *
 * 정규화 실패 시 불일치로 올리지 말고 low confidence 로 강등한다.
 */

/** L/C 는 YYMMDD 가 흔하다. 계약서·B/L 은 ISO·DD-MMM-YYYY 등 제각각이다. */
export function normalizeDate(raw: string): string | null {
  const s = raw.trim().replace(/[.]/g, "-").replace(/\s+/g, " ");

  // 2026-09-18 | 2026/09/18 | 2026.09.18
  const iso = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (iso) return pad(iso[1], iso[2], iso[3]);

  // 260918 (SWIFT YYMMDD)
  const swift = s.match(/^(\d{2})(\d{2})(\d{2})$/);
  if (swift) {
    const yy = Number(swift[1]);
    // 무역서류의 YY 는 2000년대로 해석한다 (70 이상이면 1900년대)
    const year = yy >= 70 ? 1900 + yy : 2000 + yy;
    return pad(String(year), swift[2], swift[3]);
  }

  // 18-SEP-2026 | 18 SEP 2026
  const months = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
  const named = s.toUpperCase().match(/^(\d{1,2})[- ]([A-Z]{3})[- ](\d{4})$/);
  if (named) {
    const m = months.indexOf(named[2]);
    if (m >= 0) return pad(named[3], String(m + 1), named[1]);
  }

  return null;
}

function pad(y: string, m: string, d: string): string {
  return `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
}

export function daysBetween(a: string, b: string): number {
  return Math.round(
    (Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000,
  );
}

/** "USD 250,000.00" | "250000" → 250000 */
export function normalizeAmount(raw: string): number | null {
  const m = raw.replace(/[^\d.,-]/g, "").replace(/,/g, "");
  const n = Number(m);
  return Number.isFinite(n) && m !== "" ? n : null;
}

export function normalizeCurrency(raw: string): string | null {
  const m = raw.toUpperCase().match(/\b(USD|KRW|EUR|JPY|CNY|VND|GBP|AUD|SGD|HKD)\b/);
  return m ? m[1] : null;
}

/**
 * 법인격 표기·구두점·대소문자를 통일한다.
 * "K-BEAUTY GLOBAL CO., LTD." / "K-Beauty Global Co.,Ltd" → "kbeautyglobal"
 */
export function normalizeParty(raw: string): string {
  return raw
    .toUpperCase()
    .replace(/\b(CO|CORP|CORPORATION|INC|LTD|LIMITED|LLC|JSC|PLC|GMBH|SA|BV|PTE)\b\.?/g, "")
    .replace(/[^A-Z0-9]/g, "")
    .trim();
}

/** UN/LOCODE 소사전 — 데모 항로 위주 */
const PORTS: Record<string, string> = {
  BUSAN: "KRPUS",
  PUSAN: "KRPUS",
  KRPUS: "KRPUS",
  INCHEON: "KRINC",
  KRINC: "KRINC",
  HAIPHONG: "VNHPH",
  "HAI PHONG": "VNHPH",
  VNHPH: "VNHPH",
  "HO CHI MINH": "VNSGN",
  VNSGN: "VNSGN",
  SHANGHAI: "CNSHA",
  CNSHA: "CNSHA",
  TOKYO: "JPTYO",
  JPTYO: "JPTYO",
};

export function normalizePort(raw: string): string | null {
  const upper = raw.toUpperCase().replace(/[.,]/g, " ").replace(/\s+/g, " ").trim();
  for (const [key, code] of Object.entries(PORTS)) {
    if (upper.includes(key)) return code;
  }
  return null;
}

const INCOTERMS = [
  "EXW", "FCA", "FAS", "FOB", "CFR", "CIF", "CPT", "CIP", "DAP", "DPU", "DDP",
];

export function normalizeIncoterms(raw: string): string | null {
  const upper = raw.toUpperCase();
  return INCOTERMS.find((t) => new RegExp(`\\b${t}\\b`).test(upper)) ?? null;
}

/**
 * 주소 비교용 정규화.
 * 도로명·구·시는 유지하되 표기 차이(Republic of Korea ↔ Korea, 구 생략)를 드러내려면
 * 완전 정규화하면 안 된다 — 토큰 집합으로 비교한다.
 */
export function addressTokens(raw: string): Set<string> {
  const STOP = new Set(["REPUBLIC", "OF", "THE", "SOUTH"]);
  return new Set(
    raw
      .toUpperCase()
      .replace(/[.,]/g, " ")
      .split(/[\s-]+/)
      .map((t) => t.trim())
      .filter((t) => t.length > 1 && !STOP.has(t)),
  );
}

/** 0~1. 1이면 완전 동일 */
export function tokenSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 1;
  let shared = 0;
  for (const t of a) if (b.has(t)) shared += 1;
  return (2 * shared) / (a.size + b.size);
}

export function normalizeBool(raw: string): boolean | null {
  const u = raw.toUpperCase();
  if (/\b(PROHIBITED|NOT ALLOWED|NOT PERMITTED|FORBIDDEN|NO)\b/.test(u)) return false;
  if (/\b(ALLOWED|PERMITTED|YES|TRUE)\b/.test(u)) return true;
  return null;
}

/** "WITHIN 21 DAYS AFTER SHIPMENT DATE" → 21 */
export function normalizeDays(raw: string): number | null {
  const m = raw.match(/(\d{1,3})\s*DAYS?/i);
  return m ? Number(m[1]) : null;
}

/** "05/05" → { plus: 5, minus: 5 } */
export function normalizeTolerance(raw: string): { plus: number; minus: number } | null {
  const m = raw.match(/(\d{1,2})\s*\/\s*(\d{1,2})/);
  if (!m) return null;
  return { plus: Number(m[1]), minus: Number(m[2]) };
}
