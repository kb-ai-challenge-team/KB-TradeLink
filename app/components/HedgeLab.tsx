"use client";

import { AlertTriangle, Info, Loader2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Cite } from "./EvidenceDrawer";

/**
 * Hedge Lab — 예측 화면이 아니라 의사결정 도구.
 *
 * 점예측을 보여주지 않는다. 원화 수취액의 **구간**과 네 가지 대안의 trade-off 를 비교한다.
 * 각 비율이 어떻게 정해졌는지(basis)를 함께 보여주는 것이 핵심이다 —
 * 숫자만 있고 근거가 없으면 "AI가 정해준 60%"가 되어버린다.
 */

interface Scenario {
  id: string;
  label: string;
  suitedFor: string;
  basis: string;
  hedgeRatio: number;
  hedgedNotional: number;
  openNotional: number;
  krwP05: number;
  krwP50: number;
  krwP95: number;
  cvarKrw: number;
  costKrw: number;
  overHedgeRisk: number;
  cvarImprovement: number;
  cvarImprovementPct: number;
}

interface HedgeResponse {
  available: boolean;
  reason?: string;
  spot: number;
  forward: number;
  horizonDays: number;
  exposure: {
    currency: string;
    direction: "export" | "import";
    grossReceivable: number;
    grossPayable: number;
    naturalHedge: number;
    netExposure: number;
    maturityMismatchDays: number;
  };
  scenarios: Scenario[];
  grid: { hedgeRatio: number; krwP05: number; krwP50: number; krwP95: number; cvarKrw: number; costKrw: number }[];
  stress: { id: string; label: string; description: string; krw: number; deltaVsUnhedged: number }[];
  custom?: Scenario;
  simulation: { nSimulations: number; seed: number; blockSize: number; observations: number; volAnnualizedPct: number };
  assumptions: string[];
  scenariosDistinct: boolean;
}

function won(v: number): string {
  const m = v / 1_000_000;
  return `${m.toLocaleString("ko-KR", { maximumFractionDigits: 1 })}백만원`;
}

/** 비교표 안에서는 단위를 열 머리글에 한 번만 쓰고 셀에는 숫자만 남긴다 */
function num(v: number): string {
  return (v / 1_000_000).toLocaleString("ko-KR", { maximumFractionDigits: 1 });
}

/**
 * 외화 금액. 통화기호를 고정하면 JPY·CNY 거래에 달러 기호가 붙는다.
 * 기호 대신 ISO 코드를 뒤에 붙여 어떤 통화인지 항상 드러낸다.
 */
function fx(v: number, currency: string): string {
  return `${Math.round(v).toLocaleString("en-US")} ${currency}`;
}

async function fetchHedge(dealId: string, ratio?: number): Promise<HedgeResponse> {
  const params = new URLSearchParams({ dealId });
  if (ratio !== undefined) params.set("ratio", String(ratio));
  const response = await fetch(`/api/hedge?${params}`);
  if (!response.ok) {
    const detail = await response.json().catch(() => null);
    throw new Error(detail?.error ?? "헤지 분석을 불러오지 못했습니다.");
  }
  return (await response.json()) as HedgeResponse;
}

export function HedgeLab({ dealId }: { dealId: string }) {
  const [data, setData] = useState<HedgeResponse | null>(null);
  const [status, setStatus] = useState<"loading" | "done" | "error">("loading");
  const [ratio, setRatio] = useState<number | null>(null);
  const debounce = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(async (r?: number) => {
    try {
      const first = await fetchHedge(dealId, r);

      if (r === undefined && first.available) {
        // 첫 로드에서는 기준안 비율로 한 번 더 계산해 판독값을 채운다
        const baseRatio = first.scenarios.find((s) => s.id === "base")?.hedgeRatio ?? 0.5;
        setRatio(baseRatio);
        setData(await fetchHedge(dealId, baseRatio));
      } else {
        setData(first);
      }
      setStatus("done");
    } catch (e) {
      setError(e instanceof Error ? e.message : "헤지 분석을 불러오지 못했습니다.");
      setStatus("error");
    }
  }, [dealId]);

  useEffect(() => {
    // 마운트 시 분석을 불러오는 것은 외부 시스템(분석 API) 동기화다.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  // 슬라이더는 debounce 후 서버에서 재계산한다 (시뮬레이션은 서버 소유)
  function onRatioChange(next: number) {
    setRatio(next);
    if (debounce.current) clearTimeout(debounce.current);
    debounce.current = setTimeout(() => void load(next), 180);
  }

  /**
   * 곡선은 16:9 좌표계에서 그린다. 이전 viewBox(300×104)를 1,200px 폭으로 늘리면
   * 종횡비가 11:1 이 되어 곡선이 직선처럼 납작해졌다.
   */
  const chart = useMemo(() => {
    if (!data?.grid.length) return null;
    // 서버 값은 "좋을수록 큰" 부호다. 수입은 되돌려 지급액으로 그린다 —
    // 축이 음수로 내려가면 읽는 사람이 부호부터 해석해야 한다.
    const sg = data.exposure.direction === "import" ? -1 : 1;
    const W = 640;
    const H = 360;
    const L = 52;
    const R = 12;
    const T = 16;
    const B = 320;

    const all = data.grid.flatMap((g) => [sg * g.krwP05, sg * g.krwP95, sg * g.cvarKrw]);
    const rawMin = Math.min(...all);
    const rawMax = Math.max(...all);
    const pad = (rawMax - rawMin) * 0.08 || 1;
    const min = rawMin - pad;
    const max = rawMax + pad;

    const x = (i: number) => L + (i / (data.grid.length - 1)) * (W - L - R);
    const y = (v: number) => B - ((v - min) / (max - min || 1)) * (B - T);

    const upper = data.grid.map((g, i) => `${x(i).toFixed(1)},${y(sg * g.krwP95).toFixed(1)}`);
    const lower = [...data.grid]
      .reverse()
      .map((g, i) => `${x(data.grid.length - 1 - i).toFixed(1)},${y(sg * g.krwP05).toFixed(1)}`);

    return {
      W,
      H,
      L,
      R,
      T,
      B,
      band: `M${upper.join(" L")} L${lower.join(" L")} Z`,
      median: `M${data.grid.map((g, i) => `${x(i).toFixed(1)},${y(sg * g.krwP50).toFixed(1)}`).join(" L")}`,
      cvar: `M${data.grid.map((g, i) => `${x(i).toFixed(1)},${y(sg * g.cvarKrw).toFixed(1)}`).join(" L")}`,
      markerX: L + (ratio ?? 0) * (W - L - R),
      yTicks: [0, 0.25, 0.5, 0.75, 1].map((t) => {
        const value = max - (max - min) * t;
        return { value, y: y(value) };
      }),
      xTicks: [0, 25, 50, 75, 100].map((p) => ({
        label: `${p}%`,
        x: L + (p / 100) * (W - L - R),
      })),
    };
  }, [data, ratio]);

  if (status === "error") {
    return (
      <div className="doc-guard-empty">
        <AlertTriangle size={22} />
        <p>{error || "헤지 분석을 불러오지 못했습니다."}</p>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="doc-guard-empty">
        <Loader2 size={22} className="spin" />
        <p>노출 계산 · 시뮬레이션 실행 중…</p>
      </div>
    );
  }

  if (!data.available) {
    return (
      <div className="doc-guard-empty">
        <Info size={22} />
        <p>{data.reason}</p>
      </div>
    );
  }

  const e = data.exposure;
  const custom = data.custom;
  const baseRatio = data.scenarios.find((s) => s.id === "base")?.hedgeRatio ?? 0;
  const isSelected = (r: number) => ratio !== null && Math.abs(ratio - r) < 0.001;
  const col = (s: Scenario) => (s.id === "base" ? "reco" : "");

  /**
   * 방향에 따른 표시 규약.
   *
   * 서버 값은 "좋을수록 큰" 부호로 통일돼 있다(수입은 지급액의 음수).
   * 화면에서는 부호를 되돌려 수입자에게 "지급액"으로 보여준다 —
   * 수입 거래에 "원화 수취 −95.7백만원"이 뜨면 읽는 사람이 부호부터 풀어야 한다.
   */
  const isImport = e.direction === "import";
  const sg = isImport ? -1 : 1;
  const flowWord = isImport ? "지급" : "수취";
  /** 구간은 부호를 되돌리면 순서가 뒤집히므로 항상 작은 값부터 쓴다 */
  const range = (lo: number, hi: number, f: (v: number) => string) =>
    `${f(Math.min(sg * lo, sg * hi))} ~ ${f(Math.max(sg * lo, sg * hi))}`;

  return (
    <div className="hedge-lab">
      {/* 노출 장부 — 시뮬레이션보다 먼저 보여준다 */}
      <section className="card exposure-eq" aria-label="노출 산출">
        <div>
          <span className="k">기대 {flowWord}</span>
          <strong>{fx(isImport ? e.grossPayable : e.grossReceivable, e.currency)}</strong>
          <small>결제방식별 이행확률 반영</small>
        </div>
        <span className="op" aria-hidden="true">−</span>
        <div>
          <span className="k">자연헤지 상계</span>
          <strong>{fx(e.naturalHedge, e.currency)}</strong>
          <small>
            동일 통화 {isImport ? "수취" : "지급"} · 만기 차이{" "}
            {Math.round(e.maturityMismatchDays)}일
          </small>
        </div>
        <span className="op" aria-hidden="true">=</span>
        <div className="net">
          <span className="k">순노출</span>
          <Cite ids={["FX-SPOT"]} label="순노출 산출 근거">
            <strong>{fx(e.netExposure, e.currency)}</strong>
          </Cite>
          <small>
            {e.currency} · {data.horizonDays}일
          </small>
        </div>
      </section>

      {!data.scenariosDistinct ? (
        <p className="hedge-note">
          <Info size={13} /> 이 거래에서는 일부 대안의 헤지비율이 같습니다. 억지로 다르게
          만들지 않고 그대로 표시합니다.
        </p>
      ) : null}

      {/* 4안 비교 — 세로 카드 4장이 아니라 가로 비교표. 1번과 4번을 동시에 본다. */}
      <section className="card">
        <div className="card-head">
          <h3>대안 비교</h3>
          {/* 수입은 지급액이라 작을수록 유리하다 — %는 방향과 무관하게 개선폭이다 */}
          <span className="foot-note">
            모든 값은 {data.horizonDays}일 후 원화 {flowWord} 기준 · 단위 백만원
            {isImport ? " · 작을수록 유리" : ""} · %는 미헤지 대비 개선폭
          </span>
        </div>
        <div className="table-scroll">
          <table className="scenario-table">
            <thead>
              <tr>
                <th>지표</th>
                {data.scenarios.map((s) => (
                  <th key={s.id} className={col(s)} scope="col">
                    {s.id === "base" ? <span className="pill neutral">권장</span> : null}
                    <span style={{ display: "block" }}>{s.label}</span>
                    <span className="col-mark">{s.basis}</span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>헤지비율</td>
                {data.scenarios.map((s) => (
                  <td key={s.id} className={col(s)}>
                    {(s.hedgeRatio * 100).toFixed(0)}%
                  </td>
                ))}
              </tr>
              <tr>
                <td>원화 {flowWord} 구간 (90%)</td>
                {data.scenarios.map((s) => (
                  <td key={s.id} className={col(s)}>
                    {range(s.krwP05, s.krwP95, num)}
                  </td>
                ))}
              </tr>
              <tr>
                <td>CVaR (최악 5% 평균)</td>
                {data.scenarios.map((s) => (
                  <td key={s.id} className={col(s)}>
                    {num(sg * s.cvarKrw)}
                    {s.id !== "unhedged" ? (
                      <em className={s.cvarImprovement >= 0 ? "" : "down"}>
                        {s.cvarImprovement >= 0 ? "+" : ""}
                        {s.cvarImprovementPct.toFixed(1)}%
                      </em>
                    ) : null}
                  </td>
                ))}
              </tr>
              <tr>
                <td>헤지비용</td>
                {data.scenarios.map((s) => (
                  <td key={s.id} className={col(s)}>
                    {s.costKrw > 0 ? num(s.costKrw) : "—"}
                  </td>
                ))}
              </tr>
              <tr>
                <td>초과 헤지 위험</td>
                {data.scenarios.map((s) => (
                  <td
                    key={s.id}
                    className={`${col(s)} ${s.overHedgeRisk > 0 ? "risk-flag" : ""}`}
                  >
                    {s.overHedgeRisk > 0 ? num(s.overHedgeRisk) : "—"}
                  </td>
                ))}
              </tr>
              <tr>
                <td>적합 상황</td>
                {data.scenarios.map((s) => (
                  <td key={s.id} className={`${col(s)} suited`}>
                    {s.suitedFor}
                  </td>
                ))}
              </tr>
              <tr>
                <td />
                {data.scenarios.map((s) => (
                  <td key={s.id} className={`${col(s)} pick`}>
                    <button
                      className="btn-secondary btn-sm"
                      onClick={() => onRatioChange(s.hedgeRatio)}
                      aria-pressed={isSelected(s.hedgeRatio)}
                    >
                      {isSelected(s.hedgeRatio) ? "보는 중" : "이 비율로 보기"}
                    </button>
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      {/* 비율 곡선 + 슬라이더 */}
      <section className="card">
        <div className="curve-head">
          <div>
            <h3>헤지비율에 따른 원화 {flowWord} 구간</h3>
            <p className="foot-note">가로축 헤지비율 · 세로축 원화 {flowWord}(백만원)</p>
          </div>
          {custom ? (
            <div className="curve-readout">
              <strong>{(custom.hedgeRatio * 100).toFixed(0)}%</strong>
              <span>{range(custom.krwP05, custom.krwP95, won)}</span>
              <small>
                CVaR {won(sg * custom.cvarKrw)} · 비용 {won(custom.costKrw)}
              </small>
            </div>
          ) : null}
        </div>

        {chart ? (
          <figure className="curve-figure">
            <svg
              viewBox={`0 0 ${chart.W} ${chart.H}`}
              className="curve-svg"
              role="img"
              aria-label={`헤지비율별 원화 ${flowWord} 구간`}
            >
              {chart.yTicks.map((t) => (
                <g key={t.value}>
                  <line
                    className="grid-line"
                    x1={chart.L}
                    x2={chart.W - chart.R}
                    y1={t.y}
                    y2={t.y}
                  />
                  <text className="curve-tick" x={chart.L - 8} y={t.y + 3.5} textAnchor="end">
                    {(t.value / 1_000_000).toFixed(0)}
                  </text>
                </g>
              ))}
              <line
                className="axis-line"
                x1={chart.L}
                x2={chart.W - chart.R}
                y1={chart.B}
                y2={chart.B}
              />
              {chart.xTicks.map((t) => (
                <text key={t.label} className="curve-tick" x={t.x} y={chart.B + 18} textAnchor="middle">
                  {t.label}
                </text>
              ))}

              <path className="curve-band" d={chart.band} />
              <path className="curve-median" d={chart.median} />
              <path className="curve-cvar" d={chart.cvar} />
              <line
                className="curve-marker"
                x1={chart.markerX}
                x2={chart.markerX}
                y1={chart.T}
                y2={chart.B}
              />
            </svg>
          </figure>
        ) : null}

        <div className="curve-legend">
          <span>
            <i className="band" /> 90% 구간
          </span>
          <span>
            <i /> 중앙값
          </span>
          <span>
            <i className="cvar" /> CVaR (최악 5%)
          </span>
        </div>

        <label className="ratio-slider">
          <span>헤지비율</span>
          <input
            type="range"
            min={0}
            max={100}
            step={5}
            value={ratio !== null ? Math.round(ratio * 100) : 0}
            onChange={(event) => onRatioChange(Number(event.target.value) / 100)}
            aria-label="헤지비율 조정"
          />
          <output>{ratio !== null ? (ratio * 100).toFixed(0) : 0}%</output>
        </label>
      </section>

      {/* 스트레스 */}
      <section className="card">
        <div className="card-head">
          <h3>스트레스 시나리오 (기준안 {(baseRatio * 100).toFixed(0)}%)</h3>
        </div>
        <table className="stress-table">
          <thead>
            <tr>
              <th>시나리오</th>
              <th className="num">원화 {flowWord}</th>
              {/* 값이 아니라 효과다 — 수입은 지급 절감분이라 부호를 되돌리지 않는다 */}
              <th className="num">미헤지 대비 (+유리)</th>
            </tr>
          </thead>
          <tbody>
            {data.stress.map((s) => (
              <tr key={s.id}>
                <td>
                  <strong>{s.label}</strong>
                  <small>{s.description}</small>
                </td>
                <td className="num">{won(sg * s.krw)}</td>
                <td className={`num ${s.deltaVsUnhedged >= 0 ? "up" : "down"}`}>
                  {s.deltaVsUnhedged >= 0 ? "+" : ""}
                  {won(s.deltaVsUnhedged)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      {/* 가정 — 불릿 목록이 아니라 정의 그리드 */}
      <section className="card">
        <div className="card-head">
          <h3>사용한 가정</h3>
        </div>
        <dl className="assumption-grid">
          {data.assumptions.map((a) => {
            const [label, ...rest] = a.split(/[:：]\s*/);
            const value = rest.join(": ");
            return (
              <div key={a}>
                <dt>{value ? label : "가정"}</dt>
                <dd>{value || label}</dd>
              </div>
            );
          })}
        </dl>
        {/* 시뮬레이션 조건은 읽을거리, 근거는 버튼 — 둘을 한 덩어리로 묶으면 둘 다 안 보인다 */}
        <div className="assumption-foot">
          <span className="assumption-cite">
            부트스트랩 {data.simulation.nSimulations.toLocaleString("en-US")}회 · 관측{" "}
            {data.simulation.observations}일 · 연율 변동성 {data.simulation.volAnnualizedPct}% ·
            난수 시드 {data.simulation.seed}
          </span>
          <Cite ids={["SIM-HEDGE", "FX-FORWARD", "FX-SERIES"]} label="시뮬레이션 계산 근거 보기" />
        </div>
      </section>
    </div>
  );
}
