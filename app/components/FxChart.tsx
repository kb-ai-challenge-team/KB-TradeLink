import { isOfficialSource, sourceLabel, toKst } from "@/lib/evidence/source-labels";
import type { FxChartData } from "@/lib/fx/chart";

import { Cite } from "./EvidenceDrawer";

/** toLocaleString 은 런타임마다 결과가 달라질 수 있어 하이드레이션이 깨진다. 직접 포맷한다. */
function fmt(value: number, digits = 1): string {
  const fixed = value.toFixed(digits);
  const [int, frac] = fixed.split(".");
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return frac ? `${grouped}.${frac}` : grouped;
}

function shortDate(iso: string): string {
  return `${Number(iso.slice(5, 7))}/${Number(iso.slice(8, 10))}`;
}

/**
 * 차트는 단색이다. 무지개 팔레트 대신 잉크 1색 + 점선(예측) + 회색 밴드(구간)로만 구분한다.
 * 종횡비는 16:9 를 고정한다 — 납작하게 늘어나면 곡선이 직선으로 죽는다.
 */
const VIEW_W = 640;
const VIEW_H = 360;
const PAD_L = 44;
const PAD_R = 8;
const TOP_Y = 14;
const BOTTOM_Y = 322;
const TODAY_X = PAD_L + (VIEW_W - PAD_L - PAD_R) * 0.62;

/**
 * 눈금에 쓸 소수 자릿수.
 *
 * 원/달러(1,500)와 원/100동(5.7)이 같은 자릿수를 쓰면 동 환율의 눈금이 전부 "6"이 된다.
 * 값의 크기로 정한다 — 통화마다 규칙을 따로 두면 통화가 늘 때마다 표를 고쳐야 한다.
 */
function tickDigits(magnitude: number): number {
  if (magnitude >= 500) return 0;
  if (magnitude >= 50) return 1;
  if (magnitude >= 5) return 2;
  return 3;
}

export function FxChart({ data }: { data: FxChartData }) {
  if (data.unavailable || data.history.length < 2) {
    /*
     * USD 는 적재(fx:backfill)로 해결되지만 나머지 통화는 한국은행 고시를 그때그때
     * 조회한다. 같은 문구를 쓰면 위안 환율이 안 뜨는 이유를 적재 문제로 오인하게 된다.
     */
    const isUsd = data.currency === "USD";
    return (
      <div className="fx-unavailable">
        <p>
          {data.currencyLabel} 환율 시계열을 불러오지 못했습니다.
          <br />
          {isUsd ? (
            <>
              <code>pnpm run fx:backfill</code> 실행 후 표시됩니다.
            </>
          ) : (
            "한국은행 공식 고시 조회에 실패했습니다. 잠시 후 다시 시도하세요."
          )}
        </p>
      </div>
    );
  }

  const { history, forecast } = data;

  // y 도메인 — 관측·예측 범위를 모두 담고 5% 여유
  const values = [
    ...history.map((p) => p.rate),
    data.spot,
    ...forecast.flatMap((f) => [f.p05, f.p95]),
  ];
  const rawMin = Math.min(...values);
  const rawMax = Math.max(...values);
  const pad = (rawMax - rawMin) * 0.05 || rawMax * 0.01;
  const yMin = rawMin - pad;
  const yMax = rawMax + pad;

  /*
   * 예측이 없는 통화는 관측 곡선이 폭을 다 쓴다.
   * 예측 자리(38%)를 빈 채로 남겨 두면 곡선이 왼쪽에 눌려 그려지고,
   * 화면은 그 여백이 무슨 뜻인지 말하지 못한다.
   */
  const hasForecast = forecast.length > 0;
  const spotX = hasForecast ? TODAY_X : VIEW_W - PAD_R;

  const toY = (rate: number) =>
    BOTTOM_Y - ((rate - yMin) / (yMax - yMin)) * (BOTTOM_Y - TOP_Y);
  const toHistoryX = (i: number) => PAD_L + (i / (history.length - 1)) * (spotX - PAD_L);
  const toForecastX = (day: number) =>
    TODAY_X + (day / data.horizonDays) * (VIEW_W - PAD_R - TODAY_X);

  const actualPath = `M${history
    .map((p, i) => `${toHistoryX(i).toFixed(1)},${toY(p.rate).toFixed(1)}`)
    .join(" L")}`;

  const spotY = toY(data.spot);

  // 예측 밴드: p95 를 따라 전진하고 p05 를 따라 후진해 닫는다
  const upper = forecast.map((f) => `${toForecastX(f.day).toFixed(1)},${toY(f.p95).toFixed(1)}`);
  const lower = [...forecast]
    .reverse()
    .map((f) => `${toForecastX(f.day).toFixed(1)},${toY(f.p05).toFixed(1)}`);
  const bandPath = `M${TODAY_X.toFixed(1)},${spotY.toFixed(1)} L${upper.join(" L")} L${lower.join(" L")} Z`;

  const medianPath = `M${TODAY_X.toFixed(1)},${spotY.toFixed(1)} L${forecast
    .map((f) => `${toForecastX(f.day).toFixed(1)},${toY(f.p50).toFixed(1)}`)
    .join(" L")}`;

  const terminal = forecast.at(-1);
  const midIndex = Math.floor(history.length / 2);
  const gridValues = [0, 0.25, 0.5, 0.75, 1].map((t) => yMax - (yMax - yMin) * t);
  // 눈금 자릿수는 통화의 크기가 정한다 (원/달러 1,500 과 원/100동 5.7 은 같은 자를 못 쓴다)
  const digits = tickDigits(rawMax);

  const label =
    `최근 ${history.length}거래일 ${data.unitLabel} 관측치` +
    (terminal
      ? `와 ${data.horizonDays}일 후 90% 시나리오 범위 ${fmt(terminal.p05, digits)}~${fmt(terminal.p95, digits)}원`
      : " (예측 구간 없음)");

  return (
    <>
      <figure className="fx-figure">
        <svg className="fx-chart" viewBox={`0 0 ${VIEW_W} ${VIEW_H}`} role="img" aria-label={label}>
          {gridValues.map((v) => (
            <g key={v}>
              <line className="grid-line" x1={PAD_L} x2={VIEW_W - PAD_R} y1={toY(v)} y2={toY(v)} />
              <text className="curve-tick" x={PAD_L - 8} y={toY(v) + 3.5} textAnchor="end">
                {fmt(v, digits)}
              </text>
            </g>
          ))}

          {hasForecast ? <path className="forecast-band" d={bandPath} /> : null}
          <path className="actual-line" d={actualPath} />
          {hasForecast ? <path className="forecast-line" d={medianPath} /> : null}
          {/* 예측이 없으면 '오늘' 경계선도 그리지 않는다 — 나눌 구간이 없다 */}
          {hasForecast ? (
            <line className="today-line" x1={TODAY_X} x2={TODAY_X} y1={TOP_Y} y2={BOTTOM_Y} />
          ) : null}
          <circle className="spot-dot" cx={spotX} cy={spotY} r="3.5" />
        </svg>
      </figure>
      <div className="chart-axis">
        <span>{shortDate(history[0].date)}</span>
        <span>{shortDate(history[midIndex].date)}</span>
        {hasForecast ? (
          <>
            <span>오늘</span>
            <span>{terminal ? shortDate(terminal.date) : ""}</span>
          </>
        ) : (
          // 예측이 없으면 마지막 눈금은 '오늘'이 아니라 마지막 고시일이다
          <span>{shortDate(history[history.length - 1].date)}</span>
        )}
      </div>
    </>
  );
}

/**
 * 전일대비 변화. 값이 없으면 아무것도 그리지 않는다 —
 * 비교할 직전 고시가 없는 것과 변동이 0인 것은 다른 사실이다.
 */
function Delta({ data, digits }: { data: FxChartData; digits: number }) {
  const change = data.change;
  if (!change) return null;
  const down = change.absolute < 0;
  return (
    <span className={`delta ${down ? "down" : "up"}`}>
      {change.absolute >= 0 ? "+" : ""}
      {fmt(change.absolute, digits)} ({change.percent >= 0 ? "+" : ""}
      {fmt(change.percent, 2)}%)
    </span>
  );
}

/**
 * 현재가 표시 자릿수. 눈금과 같은 규칙을 쓰되 한 자리 더 준다 —
 * 현재가는 하나뿐이라 정밀도를 줄일 이유가 없다.
 */
function quoteDigits(spot: number): number {
  return Math.min(tickDigits(spot) + 2, 4);
}

/** 현재가 + 직전 거래일 대비 변화 (근거 드로어가 있는 화면용) */
export function FxQuote({ data }: { data: FxChartData }) {
  const digits = quoteDigits(data.spot);

  return (
    <div className="market-quote">
      <Cite ids={["FX-SPOT"]} label="현재 환율의 출처 보기">
        <strong>{fmt(data.spot, digits)}</strong>
      </Cite>
      <span className="quote-unit">{data.unitLabel}</span>
      <Delta data={data} digits={digits} />
    </div>
  );
}

/**
 * 같은 현재가를, 근거 링크 없이.
 *
 * `<Cite>` 는 EvidenceProvider 밖에서 던진다. Provider 는 AI분석 탭에만 두는 설계라
 * 대시보드는 이 변형을 쓴다 — 값과 단위는 완전히 같다.
 */
export function FxQuotePlain({ data }: { data: FxChartData }) {
  if (data.unavailable) return null;
  const digits = quoteDigits(data.spot);

  return (
    <div className="market-quote">
      <strong>{fmt(data.spot, digits)}</strong>
      <span className="quote-unit">{data.unitLabel}</span>
      <Delta data={data} digits={digits} />
    </div>
  );
}

/**
 * 공표기준일과 조회시각을 분리해 표기한다.
 *
 * 공식기관 환율은 **영업일 고시값**이라 기준일이 어제일 수 있다. 이걸 조회시각과
 * 뭉뚱그리면 "지금 1450.1원"으로 읽혀 장중 시세로 오해된다.
 * 출처 라벨은 근거 레지스트리와 같은 사전을 쓴다 — 여기서 따로 매핑하면
 * 새 소스가 붙을 때마다 화면에 'BOK_ECOS' 같은 원문이 샌다.
 */
function Origin({ data }: { data: FxChartData }) {
  const p = data.spotProvenance;
  const label = sourceLabel(p.sourceId);
  const official = isOfficialSource(p.sourceId);
  const asOfDate = p.asOf.slice(0, 10);
  const fetchedAt = toKst(p.fetchedAt);
  const stale = p.qualityFlag !== "ok";

  return (
    <>
      {label} · 공표기준일 {asOfDate}
      {official ? " (영업일 고시값, 장중 틱 시세 아님)" : ""} · 조회 {fetchedAt}
      {stale ? " · 지연" : ""}
    </>
  );
}

/**
 * 출처 한 줄만 — 근거 드로어가 없는 화면(대시보드)용.
 *
 * `<Cite>` 는 `useEvidence()` 를 부르고, 그 훅은 EvidenceProvider 밖에서 던진다.
 * Provider 는 의도적으로 AI분석 탭에만 둔다(설계 결정). 그렇다고 대시보드가 출처
 * 없는 환율 곡선을 그릴 수는 없으므로, 시나리오 근거 링크만 뺀 같은 문장을 쓴다.
 * 출처 라벨은 반드시 sourceLabel() 을 거친다 — 공급사명은 화면에 쓰지 않는다.
 *
 * 기준일조차 없으면 "언제 것인지 모른다"고 말한다. 그 상태에서 곡선만 남기면
 * 사용자는 그것을 지금 값으로 읽는다.
 */
export function FxOrigin({ data }: { data: FxChartData }) {
  if (data.unavailable) return null; // 차트가 이미 못 불러왔다고 말한다
  if (!data.spotProvenance?.asOf) {
    return <p className="chart-source">이 값의 출처·공표기준일을 확인하지 못했습니다.</p>;
  }
  return (
    <p className="chart-source">
      <Origin data={data} />
      {/* 예측 구간이 없는 통화는 그 이유를 여기서 말한다 — 빈 오른쪽 절반은 스스로 설명하지 못한다 */}
      {data.forecastOmitted ? <> · {data.forecastOmitted}</> : null}
    </p>
  );
}

export function FxSource({ data }: { data: FxChartData }) {
  const origin = <Origin data={data} />;

  if (!data.simulation) {
    return (
      <p className="chart-source">
        {origin}.{" "}
        {data.forecastOmitted ?? "관측치가 250건 미만이라 시나리오 범위를 계산하지 않았습니다."}
      </p>
    );
  }

  const i = data.simulation.inputs;
  return (
    <p className="chart-source">
      {origin} ·{" "}
      <Cite ids={["SIM-HEDGE", "FX-SERIES"]} label="시나리오 범위 계산 근거 보기">
        관측 {i.observations}일 · 블록 부트스트랩 {fmt(i.nSimulations, 0)}회 · 연율 변동성{" "}
        {fmt(i.volAnnualizedPct, 2)}% · 난수 시드 {i.seed}
      </Cite>
      . 환율 방향을 단정하지 않으며, 스트레스 범위로 현금흐름을 비교합니다.
    </p>
  );
}
