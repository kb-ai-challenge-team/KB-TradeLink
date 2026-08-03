/**
 * 전 거래 집계 — 대시보드 요약 카드·주의 거래 랭킹의 순수 함수.
 *
 * SQL 에서 이미 집계된 행(`DealSummaryRow`)을 받아 순수하게 계산한다.
 * "무엇이 주의 거래인가" 는 정책이라 자주 바뀐다. DB 왕복 없이 테스트하려고
 * 여기서 분리했다 — repository.ts 는 숫자만 세고, 판정은 여기서 한다.
 *
 * 근거 없는 값은 화면에 렌더링하지 않는다: 서류도 없고 위험 판정도 없는 거래는
 * "정상"이 아니라 "아직 아무것도 모른다"이다. 그런 거래는 요약에서도, 주의
 * 목록에서도 근거로 쓰지 않는다.
 */

export interface DealSummaryRow {
  dealId: string;
  companyName: string;
  direction: string;
  state: string;
  country: string;
  currency: string;
  /** 계약금액을 아직 넣지 않았으면 null — 0 으로 채우면 "0원짜리 거래"로 읽힌다 */
  amount: number | null;
  updatedAt: string;
  /** 위험 엔진이 아직 돌지 않았으면 null — 0 으로 채우면 "안전"으로 읽힌다 */
  overallScore: number | null;
  hardBlockCount: number;
  documentCount: number;
  discrepancyCount: number;
  criticalCount: number;
}

export interface DealSummary {
  total: number;
  byDirection: { export: number; import: number };
  byCurrency: CurrencyBucket[];
  byState: { state: string; count: number }[];
}

export interface CurrencyBucket {
  /** 통화가 비어 있으면 UNKNOWN_CURRENCY. 빈 문자열이면 화면에 금액만 덩그러니 남는다 */
  currency: string;
  count: number;
  /** 금액을 아는 거래만 더한 합계 — 모르는 금액을 0 으로 넣어 합치지 않는다 */
  amount: number;
  /** 그중 금액을 모르는 거래 수. 0 이 아니면 amount 는 부분합이므로 화면이 그렇게 밝혀야 한다 */
  amountUnknown: number;
}

/** 계약통화가 비어 있는 거래의 버킷 라벨 */
export const UNKNOWN_CURRENCY = "미상";

export interface AttentionItem {
  dealId: string;
  companyName: string;
  reason: string;
  severity: "critical" | "warning";
  href: string;
}

export function summarizeDeals(rows: DealSummaryRow[]): DealSummary {
  const byDirection = { export: 0, import: 0 };
  const currencyMap = new Map<string, { count: number; amount: number; amountUnknown: number }>();
  const stateMap = new Map<string, number>();

  for (const row of rows) {
    if (row.direction === "export" || row.direction === "import") {
      byDirection[row.direction] += 1;
    }

    // 통화가 없는 거래를 빈 키로 모으면 화면에 라벨 없는 금액 줄이 생긴다
    const code = row.currency || UNKNOWN_CURRENCY;
    const currency = currencyMap.get(code) ?? { count: 0, amount: 0, amountUnknown: 0 };
    currency.count += 1;
    // 모르는 금액은 0 으로 더하지 않고 "모른다"로 센다
    if (row.amount === null) currency.amountUnknown += 1;
    else currency.amount += row.amount;
    currencyMap.set(code, currency);

    // 건수가 0 인 상태는 넣지 않는다 — 도넛 차트의 빈 조각은 거짓말이다
    stateMap.set(row.state, (stateMap.get(row.state) ?? 0) + 1);
  }

  const byCurrency = [...currencyMap.entries()]
    .map(([currency, v]) => ({
      currency,
      count: v.count,
      amount: v.amount,
      amountUnknown: v.amountUnknown,
    }))
    .sort((a, b) => b.amount - a.amount);

  const byState = [...stateMap.entries()]
    .map(([state, count]) => ({ state, count }))
    .sort((a, b) => b.count - a.count);

  return { total: rows.length, byDirection, byCurrency, byState };
}

/**
 * 위험 엔진의 "높음" 컷오프와 같은 값이다 (lib/risk/engine.ts LEVEL_CUTOFF.medium).
 * 두 값이 갈라지면 화면(위험 축)과 대시보드(주의 목록)가 서로 다른 기준으로
 * "위험하다"를 말하게 된다.
 */
const HIGH_RISK_SCORE_THRESHOLD = 65;

interface AttentionRule {
  test: (row: DealSummaryRow) => boolean;
  reason: (row: DealSummaryRow) => string;
  severity: AttentionItem["severity"];
  view: "risk" | "documents";
}

const RULES: AttentionRule[] = [
  {
    test: (r) => r.hardBlockCount > 0,
    reason: (r) => `하드 블록 ${r.hardBlockCount}건`,
    severity: "critical",
    view: "risk",
  },
  {
    test: (r) => r.state === "HALTED",
    reason: () => "거래 중지",
    severity: "critical",
    view: "risk",
  },
  {
    test: (r) => r.criticalCount > 0,
    reason: (r) => `치명 불일치 ${r.criticalCount}건`,
    severity: "critical",
    view: "documents",
  },
  {
    test: (r) => r.discrepancyCount > 0,
    reason: (r) => `서류 불일치 ${r.discrepancyCount}건`,
    severity: "warning",
    view: "documents",
  },
  {
    test: (r) => r.overallScore !== null && r.overallScore >= HIGH_RISK_SCORE_THRESHOLD,
    reason: (r) => `위험 ${Math.round(r.overallScore as number)} · 높음`,
    severity: "warning",
    view: "risk",
  },
];

/**
 * 주의 거래 랭킹 결과.
 *
 * 배열이 아니라 객체를 돌려주는 이유가 이 타입의 존재 이유다: 예전에는
 * `AttentionItem[]` 이라 호출부가 `attention.length` 를 건수로 찍었고, 그 값은
 * 상한(5)에 걸린 목록의 길이였다. 12건이 걸려도 화면과 알림 벨이 나란히 "5건"이라
 * 말했다. 이제 전체 건수는 `total` 에만 있고 `items.length` 로는 셀 수 없으므로,
 * 호출부가 잘림을 밝히는 것을 잊으려야 잊을 수 없다.
 */
export interface AttentionRanking {
  /** 상한까지 자른 목록 */
  items: AttentionItem[];
  /** 규칙에 걸린 전체 건수. items.length 와 다를 수 있다 */
  total: number;
  /** 잘려 나간 건수 (total - items.length). 0 이면 자르지 않았다 */
  hidden: number;
}

/**
 * 주의가 필요한 거래를 우선순위대로 뽑는다. 거래당 최대 1건 — 규칙 중 먼저
 * 맞는 것 하나만 이유로 쓴다 (하드블록이 있으면 불일치 개수는 부차적이다).
 *
 * 서류가 하나도 없고 위험 점수도 없는 거래는 규칙을 통과하지 못하고 그대로
 * 빠진다 — "불일치 0건"은 검사 결과가 아니라 검사를 안 했다는 뜻이라서다.
 */
export function rankAttention(rows: DealSummaryRow[], limit = 5): AttentionRanking {
  const ranked = rows
    .map((row) => {
      const priority = RULES.findIndex((rule) => rule.test(row));
      if (priority === -1) return null;
      const rule = RULES[priority];
      return {
        priority,
        item: {
          dealId: row.dealId,
          companyName: row.companyName,
          reason: rule.reason(row),
          severity: rule.severity,
          href: `/analysis/${row.dealId}?view=${rule.view}`,
        } satisfies AttentionItem,
      };
    })
    .filter((x): x is { priority: number; item: AttentionItem } => x !== null)
    .sort((a, b) => a.priority - b.priority || (a.item.dealId < b.item.dealId ? -1 : 1));

  const items = ranked.slice(0, limit).map((x) => x.item);
  return { items, total: ranked.length, hidden: ranked.length - items.length };
}
