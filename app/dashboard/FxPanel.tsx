"use client";

import { useState } from "react";

import { FxChart, FxOrigin, FxQuotePlain } from "../components/FxChart";
import type { FxChartData } from "@/lib/fx/chart";

/**
 * 대시보드 환율 카드 — 통화 전환.
 *
 * 통화별 데이터는 **서버가 전부 만들어 내려보낸다**. 탭을 누를 때 조회하지 않는 이유:
 *  · 한국은행 고시는 일별 값이라 장중에 바뀌지 않는다. 눌러야 받아오는 값이 아니다.
 *  · 클라이언트 조회로 두면 탭마다 로딩 상태가 생기고, 실패한 통화는 빈 카드로 남는다.
 *  · 서버에서 병렬로 받고 30분 캐시를 태우므로 왕복은 통화 수와 무관하게 드물다.
 *
 * 조회에 실패한 통화도 탭에는 남는다 — 목록에서 조용히 빼면 "그 통화는 원래 없다"로 읽힌다.
 * 대신 그 탭을 열면 FxChart 가 스스로 못 불러왔다고 말한다.
 */
export function FxPanel({ series }: { series: FxChartData[] }) {
  const [code, setCode] = useState(series[0]?.currency ?? "USD");
  const active = series.find((s) => s.currency === code) ?? series[0];

  if (!active) {
    return <p className="empty-note dash-list">표시할 환율 통화가 없습니다.</p>;
  }

  return (
    <>
      <div className="fx-tabs dash-list" role="tablist" aria-label="환율 통화">
        {series.map((s) => (
          <button
            key={s.currency}
            type="button"
            role="tab"
            aria-selected={s.currency === active.currency}
            className={s.currency === active.currency ? "active" : ""}
            onClick={() => setCode(s.currency)}
            title={`${s.currencyLabel} · ${s.unitLabel}`}
            data-testid={`fx-tab-${s.currency}`}
          >
            {s.currency}
            {/* 조회에 실패한 통화는 탭에서 미리 표시한다 — 눌러보고 알게 하지 않는다 */}
            {s.unavailable ? <em className="fx-tab-off">–</em> : null}
          </button>
        ))}
      </div>

      <div className="dash-list">
        <FxQuotePlain data={active} />
        <FxChart data={active} />
        <FxOrigin data={active} />
      </div>
    </>
  );
}
