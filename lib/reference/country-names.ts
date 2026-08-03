/**
 * ISO alpha-2 ↔ 표시 이름. **의존성이 없다.**
 *
 * 별칭 매핑(`countries.ts`)은 `data/reference/country-aliases.json` 을 읽으므로
 * node:fs 에 의존하고 클라이언트 번들에 들어갈 수 없다. 화면은 코드 → 이름 변환만
 * 필요하므로 그 부분만 여기로 분리한다.
 */

/**
 * ISO 3166-1 에서 폐지·예외 유보된 alpha-2.
 *
 * Intl.DisplayNames 는 이들에게도 현행 국가와 같은 표기를 준다
 * (VD·VN 둘 다 "베트남", SU·RU 둘 다 "러시아"). 알파벳 순서로 고르는 규칙은
 * 반드시 틀린다 — SU 는 RU 뒤지만 VD 는 VN 앞이다. 명시적으로 배제한다.
 */
export const SUPERSEDED_ALPHA2 = new Set([
  "AN", // 네덜란드령 안틸레스 → CW/SX/BQ
  "BU", // 버마 → MM
  "CS", // 세르비아-몬테네그로 → RS/ME
  "DD", // 동독 → DE
  "DY", // 다호메이 → BJ
  "FX", // 프랑스 본토 → FR
  "HV", // 오트볼타 → BF
  "NH", // 뉴헤브리디스 → VU
  "RH", // 로디지아 → ZW
  "SU", // 소련 → RU
  "TP", // 동티모르(구) → TL
  "UK", // 영국 예외유보 → GB
  "VD", // 북베트남 → VN
  "YD", // 남예멘 → YE
  "YU", // 유고슬라비아 → RS
  "ZR", // 자이르 → CD
]);

/** ISO alpha-2 → 한국어 표기 (화면·근거 문구용) */
export function isoToKorean(iso2: string): string {
  try {
    return new Intl.DisplayNames(["ko"], { type: "region" }).of(iso2.toUpperCase()) ?? iso2;
  } catch {
    return iso2;
  }
}

/** 한국어/영문 표준 표기 → ISO alpha-2. 별칭은 포함하지 않는다. */
export function standardNameToIso(name: string, locale: "ko" | "en"): string | null {
  const dn = new Intl.DisplayNames([locale], { type: "region" });
  const target = normalize(name);
  for (let a = 65; a <= 90; a += 1) {
    for (let b = 65; b <= 90; b += 1) {
      const code = String.fromCharCode(a, b);
      if (SUPERSEDED_ALPHA2.has(code)) continue;
      let display: string | undefined;
      try {
        display = dn.of(code);
      } catch {
        continue;
      }
      if (display && normalize(display) === target) return code;
    }
  }
  return null;
}

/** 공백·중점 차이를 흡수한다. 원본에 '사우디 아라비아'/'사우디아라비아'가 섞여 있다. */
export function normalize(name: string): string {
  return name
    .toLowerCase()
    .replace(/[\s·]/g, "")
    .replace(/^"+|"+$/g, "")
    .trim();
}
