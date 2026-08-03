"use client";

import { HedgeLab } from "../../components/HedgeLab";
import type { ViewContext } from "../types";

/** 환헤지 랩 */
export function HedgeView({ twin }: ViewContext) {
  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>환헤지 랩</h1>
          <p>환율을 예측하지 않고, 원화 수취 현금흐름의 하방 변동을 설계합니다.</p>
        </div>
      </div>
      <HedgeLab dealId={twin.identity.dealId} />
    </div>
  );
}
