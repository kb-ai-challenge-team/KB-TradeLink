/**
 * 화면에 띄울 수 있는 대원화 환율 통화 목록.
 *
 * 값은 한국은행 ECOS 통계표 731Y001 "주요국 통화의 대원화환율"에서 온다.
 * 항목코드는 ECOS 가 정한 것이라 여기서 지어내지 않는다 — 통계항목목록
 * (StatisticItemList/731Y001) 에 있는 코드를 그대로 옮겨 적었다.
 *
 * ⚠️ **고시 단위가 통화마다 다르다.** 엔·동·루피아는 100단위로 고시된다.
 * 이걸 라벨에 쓰지 않으면 엔 환율이 9.27원으로 읽힌다. 그래서 단위는
 * 선택 사항이 아니라 이 표의 필수 항목이다.
 */

export interface CurrencySpec {
  /** ISO 4217 — 거래의 계약통화와 맞물리는 키다 */
  code: string;
  /** 선택기에 뜨는 짧은 이름 */
  label: string;
  /** ECOS 731Y001 항목코드 */
  ecosItemCode: string;
  /** 고시 단위 (엔·동·루피아는 100) */
  perUnits: number;
  /** 축·현재가 옆에 붙는 단위 문구 */
  unitLabel: string;
}

/**
 * 조회 가능한 통화 전부. 2026-07-31 기준으로 ECOS 가 일별 고시를 계속 내보내는 항목만
 * 담았다 (마르크·프랑처럼 유로 전환으로 끊긴 계열은 뺐다 — 곡선이 2002년에서 멈춘다).
 */
export const CURRENCIES: CurrencySpec[] = [
  { code: "USD", label: "미국 달러", ecosItemCode: "0000001", perUnits: 1, unitLabel: "원/달러" },
  { code: "JPY", label: "일본 엔", ecosItemCode: "0000002", perUnits: 100, unitLabel: "원/100엔" },
  { code: "EUR", label: "유로", ecosItemCode: "0000003", perUnits: 1, unitLabel: "원/유로" },
  { code: "CNY", label: "중국 위안", ecosItemCode: "0000053", perUnits: 1, unitLabel: "원/위안" },
  { code: "VND", label: "베트남 동", ecosItemCode: "0000035", perUnits: 100, unitLabel: "원/100동" },
  { code: "HKD", label: "홍콩 달러", ecosItemCode: "0000015", perUnits: 1, unitLabel: "원/홍콩달러" },
  { code: "SGD", label: "싱가포르 달러", ecosItemCode: "0000024", perUnits: 1, unitLabel: "원/싱가포르달러" },
  { code: "GBP", label: "영국 파운드", ecosItemCode: "0000012", perUnits: 1, unitLabel: "원/파운드" },
  { code: "AUD", label: "호주 달러", ecosItemCode: "0000017", perUnits: 1, unitLabel: "원/호주달러" },
  { code: "CAD", label: "캐나다 달러", ecosItemCode: "0000013", perUnits: 1, unitLabel: "원/캐나다달러" },
  { code: "CHF", label: "스위스 프랑", ecosItemCode: "0000014", perUnits: 1, unitLabel: "원/스위스프랑" },
  { code: "TWD", label: "대만 달러", ecosItemCode: "0000031", perUnits: 1, unitLabel: "원/대만달러" },
  { code: "THB", label: "태국 바트", ecosItemCode: "0000028", perUnits: 1, unitLabel: "원/바트" },
  { code: "MYR", label: "말레이시아 링깃", ecosItemCode: "0000025", perUnits: 1, unitLabel: "원/링깃" },
  { code: "IDR", label: "인도네시아 루피아", ecosItemCode: "0000029", perUnits: 100, unitLabel: "원/100루피아" },
  { code: "PHP", label: "필리핀 페소", ecosItemCode: "0000034", perUnits: 1, unitLabel: "원/필리핀페소" },
  { code: "INR", label: "인도 루피", ecosItemCode: "0000037", perUnits: 1, unitLabel: "원/루피" },
  { code: "AED", label: "UAE 디르함", ecosItemCode: "0000023", perUnits: 1, unitLabel: "원/디르함" },
  { code: "MXN", label: "멕시코 페소", ecosItemCode: "0000040", perUnits: 1, unitLabel: "원/멕시코페소" },
  { code: "BRL", label: "브라질 헤알", ecosItemCode: "0000041", perUnits: 1, unitLabel: "원/헤알" },
];

/**
 * 선택기에 기본으로 뜨는 통화.
 *
 * 전체를 다 띄우면 20개 탭이 줄바꿈되고, 정작 자기 거래 통화는 찾기 어렵다.
 * 여기에 **등록된 거래의 계약통화**가 합쳐진다 (`dashboardCurrencies`).
 */
export const DEFAULT_CURRENCY_CODES = ["USD", "JPY", "EUR", "CNY", "VND"];

/**
 * 거래 맥락이 없는 화면(대시보드 등)의 기준 통화.
 *
 * 예측 구간은 더 이상 통화로 제한하지 않는다 — 250영업일 이상 적재된 통화면
 * 무엇이든 부트스트랩을 돌린다. 판단 기준은 통화 이름이 아니라 데이터 양이다.
 */
export const BASE_CURRENCY = "USD";

const BY_CODE = new Map(CURRENCIES.map((c) => [c.code, c]));

export function currencySpec(code: string): CurrencySpec | null {
  return BY_CODE.get(code.trim().toUpperCase()) ?? null;
}

/**
 * fx_rates.pair 표기. 기존 'USDKRW' 와 같은 규칙이다.
 *
 * 문자열을 손으로 잇는 곳이 늘면 'JPY/KRW' 같은 변종이 섞여 조회가 조용히 0행이 된다.
 */
export function fxPair(code: string): string {
  return `${code.trim().toUpperCase()}KRW`;
}

/**
 * 환율 근거·차트가 보여줄 통화.
 *
 * 계약통화를 그대로 쓰되, 원화 거래나 ECOS 고시 밖 통화는 기준통화(USD)로 내려간다 —
 * 이 경우 환율 축은 어차피 0점이거나 기권이라 근거는 '시장 기준값' 역할만 한다.
 *
 * 이 함수가 없으면 근거 카드가 계약통화를 따라가지 않아, 엔화 거래를 열었는데
 * 환율 축은 엔으로 채점되고 근거에는 달러 시계열이 뜨는 상태가 된다.
 */
export function evidenceCurrency(contractCurrency: string | null | undefined): string {
  const code = contractCurrency?.trim().toUpperCase();
  if (!code || code === "KRW") return BASE_CURRENCY;
  return BY_CODE.has(code) ? code : BASE_CURRENCY;
}

/**
 * 대시보드 환율 카드가 그릴 통화 목록.
 *
 * 기본 통화 + 실제로 등록된 거래의 계약통화. 내가 쓰는 통화가 목록에 없으면
 * "다양한 통화를 본다"는 말이 무의미하므로, 거래 통화는 항상 끼워 넣는다.
 * ECOS 에 없는 통화(원화 계약 등)는 그릴 수 없으므로 조용히 빠진다.
 */
export function dashboardCurrencies(dealCurrencies: string[] = []): CurrencySpec[] {
  const codes = new Set(DEFAULT_CURRENCY_CODES);
  for (const raw of dealCurrencies) {
    const code = raw?.trim().toUpperCase();
    if (code && code !== "KRW" && BY_CODE.has(code)) codes.add(code);
  }
  // CURRENCIES 순서를 따른다 — Set 삽입 순서를 쓰면 거래가 늘 때마다 탭이 재배열된다
  return CURRENCIES.filter((c) => codes.has(c.code));
}
