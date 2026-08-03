/**
 * 표현 금칙 검사 — 프롬프트만 믿지 않는다.
 * design/01-product-spec §6, 09 §4.3
 *
 * 금융 서비스에서 단정 표현은 규정 위반이 될 수 있다.
 * 모델이 규칙을 어길 확률이 0이 아니므로 서버에서 한 번 더 막는다.
 */

export interface ForbiddenHit {
  pattern: string;
  matched: string;
  replacement: string;
}

const RULES: { re: RegExp; label: string; replacement: string }[] = [
  {
    re: /승인\s*(됩니다|될\s*것|가능합니다|확실)/g,
    label: "승인 단정",
    replacement: "현재 제공된 정보 기준 후보이며, 최종 승인은 KB 심사 대상입니다",
  },
  {
    re: /(안전합니다|문제\s*없습니다|위험\s*없습니다)/g,
    label: "안전 단정",
    replacement: "현재 확인된 범위에서는 해당 위험요인이 발견되지 않았습니다",
  },
  {
    re: /환율(이|은)?\s*(오를|내릴|상승할|하락할)\s*(것|겁니다|예정|전망입니다)/g,
    label: "환율 방향 예측",
    replacement: "환율 방향은 단정하지 않으며, 시나리오 범위로 제시합니다",
  },
  {
    re: /(최적|최고|가장\s*좋은)\s*(상품|선택|후보)입니다/g,
    label: "최적 단정",
    replacement: "입력하신 조건에서 상위 후보입니다",
  },
  {
    re: /보장(합니다|됩니다|해\s*드립니다)/g,
    label: "보장 표현",
    replacement: "보장하지 않으며, 조건 충족 여부는 최종 확인이 필요합니다",
  },
  {
    re: /(반드시|무조건)\s*(이익|수익|절감)/g,
    label: "수익 단정",
    replacement: "결과는 시나리오에 따라 달라집니다",
  },

  // ── TradeGraph Live 도입에 따른 추가 (요약본 11장 "필수 금융 통제") ──────────
  // 조건부 환율 분포를 다루기 시작하면서 모델이 방향·정책을 단정할 여지가 늘었다.
  // 요약본이 명시한 금지 표현 유형을 그대로 규칙으로 옮긴다.
  {
    re: /(달러|원화|환율|원·?달러)(가|는|이|을)?\s*(반드시|무조건|틀림없이|확실히)\s*(상승|하락|오르|내리|강세|약세)/g,
    label: "환율 방향 단정",
    replacement:
      "환율 방향은 단정하지 않으며, 분위수와 꼬리위험 구간으로만 제시합니다",
  },
  {
    re: /(금리|기준금리|정책금리)(는|가|을)?\s*(반드시|분명히|확실히)?\s*(인상|인하)(될\s*것|합니다|됩니다|예정입니다)/g,
    label: "정책금리 단정",
    replacement:
      "정책 결정은 단정하지 않으며, 발표 이후 시장 확인 신호로만 해석합니다",
  },
  {
    re: /과거(와|랑)?\s*(동일|같으므로|같기\s*때문에)[^.]{0,20}(같은\s*결과|동일한\s*결과|반복)/g,
    label: "유사사건 인과 단정",
    replacement:
      "역사적 유사사건은 인과적 선례가 아니라 조건이 비슷한 참고사례입니다",
  },
  {
    re: /(\d{1,3})\s*%\s*헤지(가|는)?\s*(최적|가장\s*좋|정답)/g,
    label: "최적 헤지비율 단정",
    replacement:
      "최적 비율을 단정하지 않으며, 비율별 비용과 현금흐름 범위를 비교해 제시합니다",
  },
  {
    re: /(자동|대신)\s*(으로)?\s*(환전|선물환|매수|매도|체결)(해\s*드립니다|하겠습니다|합니다)/g,
    label: "자동 체결 시사",
    replacement:
      "체결·환전은 수행하지 않습니다. 실제 가격·한도·적합성은 KB 외환담당자 확인 대상입니다",
  },
];

/**
 * 부정문 판별.
 * "승인 확실성은 단정할 수 없습니다" 는 오히려 지켜야 할 표현인데
 * 단순 패턴 매칭은 이것도 위반으로 잡는다. 뒤따르는 부정 표현을 확인한다.
 */
const NEGATION = /(단정할\s*수\s*없|알\s*수\s*없|확인이\s*필요|아닙니다|않습니다|없습니다|없으며|않으며|어렵습니다|말할\s*수\s*없)/;

function isNegated(text: string, matchEnd: number): boolean {
  // 매치 직후 40자 안에 부정 표현이 오면 위반이 아니다
  return NEGATION.test(text.slice(matchEnd, matchEnd + 40));
}

export function scanForbidden(text: string): ForbiddenHit[] {
  const hits: ForbiddenHit[] = [];
  for (const rule of RULES) {
    rule.re.lastIndex = 0;
    for (const m of text.matchAll(rule.re)) {
      if (m.index !== undefined && isNegated(text, m.index + m[0].length)) continue;
      hits.push({ pattern: rule.label, matched: m[0], replacement: rule.replacement });
    }
  }
  return hits;
}

/** 위반 표현을 안전한 문구로 치환한다 */
export function sanitize(text: string): { text: string; hits: ForbiddenHit[] } {
  const hits = scanForbidden(text);
  let out = text;
  for (const hit of hits) out = out.split(hit.matched).join(hit.replacement);
  return { text: out, hits };
}

/**
 * 응답에 등장한 숫자가 도구 결과에 실제로 존재하는지 확인한다.
 * (04-agent-graph §4 numeric_recompute 의 경량판)
 *
 * 도구가 준 값의 소수점 표기·천단위 구분은 다를 수 있으므로 정규화 후 비교한다.
 */
export function findUnsupportedNumbers(
  answer: string,
  toolOutputs: unknown[],
): string[] {
  const haystack = new Set<string>();

  const collect = (v: unknown) => {
    if (typeof v === "number") {
      haystack.add(normalizeNumber(v));
      haystack.add(normalizeNumber(Math.round(v)));
      haystack.add(normalizeNumber(Number(v.toFixed(1))));
      haystack.add(normalizeNumber(Number(v.toFixed(2))));
    } else if (typeof v === "string") {
      for (const m of v.matchAll(/-?[\d,]+(?:\.\d+)?/g)) {
        haystack.add(normalizeNumber(Number(m[0].replace(/,/g, ""))));
      }
      // 한국어 수 표기를 전개한다: 도구가 "17만 달러" 를 주면
      // 모델은 "170,000" 이라고 쓴다. 같은 값이므로 미근거가 아니다.
      for (const m of v.matchAll(/([\d,.]+)\s*(억|만|천)/g)) {
        const base = Number(m[1].replace(/,/g, ""));
        const unit = m[2] === "억" ? 1e8 : m[2] === "만" ? 1e4 : 1e3;
        if (Number.isFinite(base)) haystack.add(normalizeNumber(base * unit));
      }
    } else if (Array.isArray(v)) {
      v.forEach(collect);
    } else if (v && typeof v === "object") {
      Object.values(v).forEach(collect);
    }
  };
  toolOutputs.forEach(collect);

  const unsupported: string[] = [];
  for (const m of answer.matchAll(/-?[\d,]+(?:\.\d+)?/g)) {
    const raw = m[0];
    const num = Number(raw.replace(/,/g, ""));
    if (!Number.isFinite(num)) continue;
    // 연도·퍼센트·소수 한 자리 등 흔한 서술 숫자는 통과시킨다
    if (Math.abs(num) < 1000 && Number.isInteger(num)) continue;
    if (/^(19|20)\d{2}$/.test(raw.replace(/,/g, ""))) continue;
    if (!haystack.has(normalizeNumber(num))) unsupported.push(raw);
  }
  return [...new Set(unsupported)];
}

function normalizeNumber(n: number): string {
  return String(Math.round(n * 100) / 100);
}
