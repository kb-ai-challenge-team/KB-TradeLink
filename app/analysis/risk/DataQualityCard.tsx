"use client";

import { useEvidence } from "../../components/EvidenceDrawer";
import type { ViewContext } from "../types";

export function DataQualityCard({
  fx,
  country,
  abstainedAxes,
  dataConfidence,
}: Pick<ViewContext, "fx" | "country" | "abstainedAxes" | "dataConfidence">) {
  const { open: openEvidence } = useEvidence();

  return (
    <article className="card">
      {/*
        92% 는 상수였다. 이제 판정된 축의 신뢰도 평균이다 —
        보류 축은 분모에서 뺀다. 근거가 없는 축을 신뢰도 0 으로 넣으면
        "데이터가 나쁘다"가 되지만, 실제로는 "아직 판정하지 않았다"이다.
      */}
      <div className="card-head">
        <h3>데이터 신뢰도</h3>
        <span className="quality-score">
          {dataConfidence === null ? "판정 보류" : `${dataConfidence}%`}
        </span>
      </div>
      <div className="quality-list">
        <div>
          <i className={`dot ${fx.spotProvenance.qualityFlag === "ok" ? "ok" : "caution"}`} />{" "}
          환율 <strong>{fx.spotProvenance.asOf.slice(0, 10)}</strong>
        </div>
        <div>
          <i className={`dot ${country?.grade !== null && country ? "ok" : "caution"}`} /> 국가등급{" "}
          <strong>{country?.asOf ? country.asOf.slice(0, 10) : "미수록"}</strong>
        </div>
        <div>
          <i className={`dot ${country?.riskIndex !== null && country ? "ok" : "caution"}`} /> 바이어
          신용 <strong>{country?.riskIndexYear ?? "미수록"}</strong>
        </div>
        {abstainedAxes.length > 0 ? (
          <div>
            <i className="dot caution" /> 보류 <strong>{abstainedAxes.length}축</strong>
          </div>
        ) : null}
      </div>
      <div style={{ padding: "12px 20px 18px" }}>
        <button className="btn-secondary btn-full" onClick={() => openEvidence()}>
          근거·계보 확인
        </button>
      </div>
    </article>
  );
}
