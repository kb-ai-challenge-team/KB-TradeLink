"use client";

import { HedgeLab } from "../../components/HedgeLab";
import type { ViewContext } from "../types";

/** 환헤지 랩 */
export function HedgeView({ twin }: ViewContext) {
  // 수출자는 받을 원화가 줄어드는 것이, 수입자는 낼 원화가 늘어나는 것이 위험이다.
  const lede =
    twin.identity.direction === "import"
      ? "환율을 예측하지 않고, 원화 지급 부담의 상방 변동을 설계합니다."
      : "환율을 예측하지 않고, 원화 수취 현금흐름의 하방 변동을 설계합니다.";
  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>환헤지 랩</h1>
          <p>{lede}</p>
        </div>
      </div>
      <HedgeLab dealId={twin.identity.dealId} />
    </div>
  );
}
