/**
 * 한국어 국가명 → ISO alpha-2.
 *
 * K-SURE 원본에는 ISO 코드가 없고 한국어 국가명만 있다. 거래의 `destination_country`
 * 는 ISO 코드이므로 이 매핑이 없으면 국가위험 축이 성립하지 않는다.
 *
 * 두 층으로 만든다.
 *  1) `Intl.DisplayNames(['ko'], {type:'region'})` 역인덱스 — 표준 표기 192건 자동
 *  2) `data/reference/country-aliases.json` 수기 별칭 — 구 국명·이표기 115건
 *
 * ★ 매핑에 실패하면 null 을 반환한다. 비슷한 이름으로 추측하지 않는다.
 *   국가위험 점수를 엉뚱한 나라 등급으로 채우는 것이 값이 없는 것보다 훨씬 나쁘다.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { SUPERSEDED_ALPHA2, isoToKorean, normalize, standardNameToIso } from "./country-names";

export { isoToKorean };

const ALIAS_PATH = fileURLToPath(new URL("../../data/reference/country-aliases.json", import.meta.url));

export interface CountryLookup {
  iso2: string | null;
  source: "intl" | "curated" | "unmapped";
}

let _index: Map<string, CountryLookup> | null = null;

/** ISO alpha-2 전체를 한국어 표기로 펼친 역인덱스 */
function buildIntlIndex(): Map<string, string> {
  const dn = new Intl.DisplayNames(["ko"], { type: "region" });
  const map = new Map<string, string>();
  for (let a = 65; a <= 90; a += 1) {
    for (let b = 65; b <= 90; b += 1) {
      const code = String.fromCharCode(a, b);
      if (SUPERSEDED_ALPHA2.has(code)) continue;
      let name: string | undefined;
      try {
        name = dn.of(code);
      } catch {
        continue;
      }
      if (!name || name === code) continue;
      if (!map.has(name)) map.set(name, code);
    }
  }
  return map;
}

function loadIndex(): Map<string, CountryLookup> {
  if (_index) return _index;

  const index = new Map<string, CountryLookup>();
  for (const [name, iso2] of buildIntlIndex()) {
    index.set(normalize(name), { iso2, source: "intl" });
  }

  const raw = JSON.parse(readFileSync(ALIAS_PATH, "utf8")) as Record<string, unknown>;
  for (const [alias, value] of Object.entries(raw)) {
    if (alias.startsWith("_")) continue; // 주석 키
    if (value === null) {
      index.set(normalize(alias), { iso2: null, source: "curated" });
    } else if (typeof value === "string") {
      index.set(normalize(alias), { iso2: value, source: "curated" });
    }
  }

  _index = index;
  return index;
}

export function lookupCountry(nameKo: string): CountryLookup {
  const hit = loadIndex().get(normalize(nameKo));
  return hit ?? { iso2: null, source: "unmapped" };
}

/** 사용자 입력 국가명(한/영/코드) → ISO alpha-2 */
export function resolveCountryInput(input: string): string | null {
  const t = input.trim();
  if (!t) return null;
  // 2자리 코드 직접 입력. 폐지 코드는 받지 않는다.
  if (/^[A-Za-z]{2}$/.test(t)) {
    const code = t.toUpperCase();
    return SUPERSEDED_ALPHA2.has(code) ? null : code;
  }
  const ko = lookupCountry(t);
  if (ko.iso2) return ko.iso2;
  return standardNameToIso(t, "en");
}
