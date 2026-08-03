"use client";

import { RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";

import { useMarketSnapshot } from "./useMarketSnapshot";

/**
 * 공개 시장데이터 소스 상태.
 *
 * 왜 화면에 두는가: "실데이터 연동"은 주장이 아니라 확인 가능해야 한다.
 * 어느 기관이 지금 응답하고 있고 그 값의 공표기준일이 언제인지를 보여주면,
 * 심사 자리에서 "이거 진짜 부르는 거 맞나요"에 화면으로 답할 수 있다.
 */
export function MarketStatus() {
  const router = useRouter();
  const { snapshot, failed, busy, reload } = useMarketSnapshot();

  const refresh = async () => {
    // 차트의 spot 도 같은 소스에서 온다 — 서버 컴포넌트까지 다시 그려 어긋나지 않게 한다
    if (await reload()) router.refresh();
  };

  if (failed && !snapshot) {
    return (
      <p className="market-status-empty">
        시장데이터 상태를 불러오지 못했습니다. 화면의 환율은 적재된 시계열을 사용합니다.
      </p>
    );
  }

  const modeLabel =
    snapshot?.mode === "live"
      ? "공개 API 연동"
      : snapshot?.mode === "partial"
        ? "일부 소스 연동"
        : "내부 시계열";
  const modeTone =
    snapshot?.mode === "live" ? "ok" : snapshot?.mode === "partial" ? "caution" : "neutral";

  return (
    <div className="market-status">
      <div className="market-status-head">
        <span className={`pill ${modeTone}`}>{snapshot ? modeLabel : "확인 중"}</span>
        {snapshot ? (
          <span className="market-status-note">
            공표기준일 {snapshot.fx.asOf} · {snapshot.fx.sourceLabel} · 캐시{" "}
            {Math.round(snapshot.cacheSeconds / 60)}분
          </span>
        ) : null}
        <button
          type="button"
          className="btn-ghost btn-sm"
          onClick={refresh}
          disabled={busy}
          aria-label="시장데이터 새로고침"
        >
          <RefreshCw size={13} className={busy ? "spin" : undefined} />
          {busy ? "조회 중" : "새로고침"}
        </button>
      </div>

      {snapshot ? (
        <ul className="market-source-list">
          {snapshot.sources.map((source) => (
            <li key={source.id} className={`market-source ${source.status}`}>
              <span className="market-source-name">{source.label}</span>
              <span className="market-source-detail">{source.detail}</span>
              {source.asOf ? (
                <span className="market-source-asof">{source.asOf.slice(0, 10)}</span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}

      {snapshot?.trade ? (
        <p className="market-trade">
          {snapshot.trade.reporter}→{snapshot.trade.partner} HS {snapshot.trade.hsCode}{" "}
          {snapshot.trade.period}년 {snapshot.trade.flow} $
          {Math.round(snapshot.trade.primaryValueUsd).toLocaleString("en-US")}
          <span className="market-source-detail"> · {snapshot.trade.sourceLabel}</span>
        </p>
      ) : null}
    </div>
  );
}
