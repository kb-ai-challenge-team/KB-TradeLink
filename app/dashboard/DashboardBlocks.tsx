"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { UNKNOWN_CURRENCY, type DealSummary } from "@/lib/deal/summary";
import { stateLabel } from "@/lib/deal/state-labels";

/**
 * 대시보드에서 클라이언트 데이터가 필요한 두 블록.
 *
 * 나머지 블록은 서버에서 집계해 그대로 내려보낸다. 여기 두 개만 클라이언트인 이유:
 *  · 이번 주 기한 — D-n 은 기준시각에 따라 달라진다. 정적 캐시에 갇히면 화면이
 *    "D-3"이라고 말하는 동안 실제로는 기한이 지나 있을 수 있다.
 *  · 수출·수입 요약 — 서버가 계산한 값을 받아 그리기만 한다. 도넛의 조각 각도
 *    계산이 순수하게 브라우저 표현 문제라 여기에 있다.
 */

interface TimelineItem {
  key: string;
  dealId: string;
  companyName: string;
  title: string;
  dateLabel: string;
  dDayLabel: string;
  daysRemaining: number;
}

/** 이번 주 = 오늘 포함 7일. 지난 기한은 API 가 이미 뺀 채로 준다. */
const WEEK_DAYS = 7;
const MAX_ROWS = 6;

export function WeekDeadlines() {
  const [items, setItems] = useState<TimelineItem[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch("/api/timeline", { cache: "no-store" });
        if (!response.ok) throw new Error(String(response.status));
        const body = (await response.json()) as { items?: TimelineItem[] };
        if (!cancelled) setItems(body.items ?? []);
      } catch {
        // 실패를 빈 목록으로 뭉개면 "이번 주에 할 일이 없다"로 읽힌다.
        // 사실은 확인하지 못한 것이므로 그렇게 말한다.
        if (!cancelled) setError("기한을 불러오지 못했습니다. 새로고침해 주세요.");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const week = (items ?? []).filter((item) => item.daysRemaining <= WEEK_DAYS);

  return (
    <section className="card">
      <div className="card-head">
        <h2>이번 주 기한</h2>
        <Link className="btn-ghost btn-sm" href="/schedule">
          전체 일정
        </Link>
      </div>

      {error ? <p className="empty-note dash-list">{error}</p> : null}

      {!error && items === null ? <p className="empty-note dash-list">불러오는 중…</p> : null}

      {!error && items !== null && week.length === 0 ? (
        <p className="empty-note dash-list">이번 주에 도래하는 기한이 없습니다.</p>
      ) : null}

      {week.length > 0 ? (
        <ul className="attn-list dash-list">
          {week.slice(0, MAX_ROWS).map((item) => (
            <li key={item.key}>
              <Link href={`/analysis/${item.dealId}?view=summary`}>
                <strong>{item.title}</strong>
                <span className="sub">
                  {item.companyName} · {item.dateLabel}
                </span>
                <span className="amount">{item.dDayLabel}</span>
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

/**
 * 상태별 도넛 색.
 *
 * 상태는 위험도가 아니라 진행 단계다. 그래서 전 구간에 상태색(빨강·노랑)을 쓰지
 * 않는다 — HALTED 만 예외다. 중지는 단계가 아니라 사고이고, 확인 필요·승인 대기는
 * 사람의 행동을 기다리는 칸이라 주의색을 준다.
 * 조각 색을 상태에 고정하는 이유: 건수 순으로 색을 돌리면 어제 파랑이던 상태가
 * 오늘 초록이 되어 같은 화면을 매번 다시 읽어야 한다.
 */
const STATE_COLOR: Record<string, string> = {
  INTAKE: "var(--ink-3)",
  STRUCTURE: "#a8b3bd",
  ANALYZE: "#3f6f9c",
  SYNTHESIZE: "#6b8ca8",
  VERIFY: "var(--caution)",
  APPROVE: "var(--ok)",
  MONITOR: "var(--ink-2)",
  HALTED: "var(--danger)",
};
const FALLBACK_COLOR = "var(--line-strong)";

export function DirectionSummary({ summary }: { summary: DealSummary }) {
  if (summary.total === 0) {
    return (
      <section className="card">
        <div className="card-head">
          <h2>수출·수입 요약</h2>
        </div>
        <p className="empty-note dash-list">
          아직 등록된 거래가 없습니다. 거래를 등록하면 수출·수입 건수와 통화별 금액이 여기에
          집계됩니다.
        </p>
      </section>
    );
  }

  // 도넛 조각 — 누적 각도로 자른다. byState 에는 건수 0 인 상태가 없으므로
  // 두께 0 짜리 가짜 조각은 만들어지지 않는다 (summarizeDeals 참조).
  // 상태는 많아야 8종이라 누적합을 매번 다시 접어도 비용이 없다.
  const cumulative = summary.byState.map((_, i) =>
    summary.byState.slice(0, i + 1).reduce((sum, s) => sum + s.count, 0),
  );
  const stops = summary.byState.map((slice, i) => {
    const start = ((i === 0 ? 0 : cumulative[i - 1]) / summary.total) * 360;
    const end = (cumulative[i] / summary.total) * 360;
    const color = STATE_COLOR[slice.state] ?? FALLBACK_COLOR;
    return `${color} ${start.toFixed(2)}deg ${end.toFixed(2)}deg`;
  });

  const donutLabel = `거래 상태 분포 · 총 ${summary.total}건 — ${summary.byState
    .map((slice) => `${stateLabel(slice.state)} ${slice.count}건`)
    .join(", ")}`;

  // "통화 미상"은 통화가 아니다 — 종수에 넣으면 계약통화를 안 넣은 거래가
  // 새로운 통화 한 종으로 둔갑한다. 세지 않고 따로 밝힌다.
  const knownCurrencies = summary.byCurrency.filter((c) => c.currency !== UNKNOWN_CURRENCY);
  const unknownCurrency = summary.byCurrency.find((c) => c.currency === UNKNOWN_CURRENCY) ?? null;

  // 통화는 금액이 큰 순으로 최대 2종. 나머지는 세지 않은 게 아니라 자리 문제라
  // 밑에 남은 종수를 밝힌다.
  const topCurrencies = knownCurrencies.slice(0, 2);
  const restCurrencies = knownCurrencies.length - topCurrencies.length;
  // 합계에 들어가지 못한 거래 수 — 모르는 금액을 0 으로 더하지 않았으므로 부분합이다
  const unknownAmounts = summary.byCurrency.reduce((n, c) => n + c.amountUnknown, 0);

  return (
    <section className="card card-pad">
      <div className="card-head" style={{ padding: "0 0 14px" }}>
        <h2>수출·수입 요약</h2>
        <span className="foot-note">최근 {summary.total}건 기준</span>
      </div>

      <div className="stat-row">
        <div className="card">
          <span className="stat-label">수출</span>
          <strong className="stat-value">{summary.byDirection.export}</strong>
          <span className="stat-note">건</span>
        </div>
        <div className="card">
          <span className="stat-label">수입</span>
          <strong className="stat-value">{summary.byDirection.import}</strong>
          <span className="stat-note">건</span>
        </div>
        <div className="card">
          <span className="stat-label">통화</span>
          <strong className="stat-value">{knownCurrencies.length}</strong>
          <span className="stat-note">
            {topCurrencies
              .map((c) => `${c.currency} ${c.amount.toLocaleString("en-US")}`)
              .join(" · ")}
            {restCurrencies > 0 ? ` 외 ${restCurrencies}종` : ""}
            {unknownCurrency ? ` · 통화 미상 ${unknownCurrency.count}건` : ""}
            {unknownAmounts > 0 ? ` · 금액 미입력 ${unknownAmounts}건 제외` : ""}
          </span>
        </div>
      </div>

      <div className="donut-row">
        <div
          className="donut"
          role="img"
          aria-label={donutLabel}
          style={{ background: `conic-gradient(${stops.join(", ")})` }}
        />
        <ul className="donut-legend">
          {summary.byState.map((slice) => (
            <li key={slice.state}>
              <i style={{ background: STATE_COLOR[slice.state] ?? FALLBACK_COLOR }} />
              {stateLabel(slice.state)}
              <em>{slice.count}건</em>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
