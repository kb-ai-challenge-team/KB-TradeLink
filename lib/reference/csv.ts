/**
 * RFC4180 CSV 파서.
 *
 * 공공데이터 원본에는 따옴표로 감싼 쉼표 필드가 실제로 존재한다
 * (K-SURE 국가명 `"콩고, 민주공화국"`). `split(",")` 는 그 행을 조용히 망가뜨린다.
 * 조용히 망가지는 것이 가장 나쁘므로 파서를 따로 둔다.
 *
 * 함께 처리하는 공공데이터 함정 2가지 (design/10 §6-B):
 *  · 0x1A (DOS EOF) 가 파일 끝에 붙어 빈 행이 하나 더 잡힌다 — trim() 으로는 안 걸러진다
 *  · BOM (﻿) 이 첫 헤더 이름에 섞여 컬럼 조회가 실패한다
 */

export type CsvRow = Record<string, string>;

export function parseCsv(text: string): CsvRow[] {
  const clean = text.replace(/^﻿/, "").replace(//g, "");
  const rows = parseRows(clean);
  if (rows.length === 0) return [];

  const header = rows[0].map((h) => h.trim());
  const out: CsvRow[] = [];

  for (let i = 1; i < rows.length; i += 1) {
    const cells = rows[i];
    // 전부 빈 칸인 행은 파일 끝의 잔여물이다
    if (cells.every((c) => c.trim() === "")) continue;
    const row: CsvRow = {};
    for (let c = 0; c < header.length; c += 1) row[header[c]] = (cells[c] ?? "").trim();
    out.push(row);
  }
  return out;
}

function parseRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (ch !== "\r") {
      field += ch;
    }
  }

  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/** 숫자 칸. 빈 값과 파싱 실패는 null 이다 — 0 으로 채우지 않는다. */
export function numOrNull(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const t = raw.trim();
  if (t === "" || t === "-") return null;
  const n = Number(t.replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
}

/** 날짜 칸 → YYYY-MM-DD. 형식이 다르면 null. */
export function dateOrNull(raw: string | undefined): string | null {
  if (!raw) return null;
  const t = raw.trim();
  if (!t) return null;
  const m = t.match(/^(\d{4})[-.\/]?(\d{2})[-.\/]?(\d{2})$/);
  if (!m) return null;
  return `${m[1]}-${m[2]}-${m[3]}`;
}
