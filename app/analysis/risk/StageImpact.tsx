"use client";

import { Cite } from "../../components/EvidenceDrawer";
import type { DealReassessment } from "@/lib/tradegraph/types";

function krw(value: number | undefined): string | null {
  if (value === undefined || !Number.isFinite(value)) return null;
  return `${Math.round(value / 10_000).toLocaleString("ko-KR")}만원`;
}

/** ③ 내 거래엔 이렇게 — 보류면 숫자를 그리지 않고 사유를 그대로 보여준다. */
export function StageImpact({ record }: { record: DealReassessment }) {
  const { assessment, forecastSummary } = record;
  const { exposure, risk, drivers } = assessment;
  const abstained = assessment.status === "abstained";

  return (
    <article className="card stage-card">
      <div className="card-head">
        <h3>③ 내 거래엔 이렇게</h3>
        <span className="foot-note">
          {forecastSummary.provider}
          {forecastSummary.isMock ? " · 실제 예측 모델이 아닙니다" : ""}
        </span>
      </div>
      <div className="card-pad">
        {forecastSummary.status === "model_disagreement" ? (
          <p className="stage-callout hold">
            모델 간 차이로 예측구간을 넓혔고 강한 거래 권고를 금지했습니다 (불일치{" "}
            {Math.round(forecastSummary.disagreementScore * 100)}%).
          </p>
        ) : null}

        {abstained ? (
          <p className="stage-callout hold">
            {assessment.abstainReason ?? "판단을 보류했습니다. 사유가 기록되지 않았습니다."}
          </p>
        ) : (
          <>
            <dl className="impact-grid">
              <div>
                <dt>순노출</dt>
                <dd>
                  {exposure.currency} {Math.round(exposure.netAmount).toLocaleString("ko-KR")} ·{" "}
                  {exposure.direction === "receivable" ? "수취" : "지급"}
                </dd>
              </div>
              <div>
                <dt>결제일</dt>
                <dd>{exposure.dueDate.slice(0, 10)}</dd>
              </div>
              <div>
                <dt>결제일 예측구간</dt>
                <dd>
                  {assessment.forecast
                    ? `${assessment.forecast.p10.toFixed(0)} / ${assessment.forecast.p50.toFixed(0)} / ${assessment.forecast.p90.toFixed(0)}`
                    : "구간 없음"}
                </dd>
              </div>
              <div>
                <dt>{risk.tail === "lower_receipt" ? "하단 수취위험" : "상단 지급위험"}</dt>
                <dd>{krw(risk.var) ?? "산출 보류"}</dd>
              </div>
              <div>
                <dt>CVaR</dt>
                <dd>{krw(risk.cvar) ?? "산출 보류"}</dd>
              </div>
              <div>
                <dt>목표환율 미달확률</dt>
                <dd>
                  {risk.thresholdProbability === undefined
                    ? "목표환율 미입력"
                    : `${Math.round(risk.thresholdProbability * 100)}%`}
                </dd>
              </div>
            </dl>

            <div className="stage-slot">
              <span className="stage-slot-label">위험 요인 기여도</span>
              <ul className="driver-list">
                {drivers.map((driver) => (
                  <li key={driver.driver} data-direction={driver.direction}>
                    <span className="driver-name">{driver.driver}</span>
                    <span className="driver-track">
                      <i style={{ width: `${Math.round(Math.min(1, driver.contribution) * 100)}%` }} />
                    </span>
                    <small>{driver.explanation}</small>
                  </li>
                ))}
              </ul>
            </div>
          </>
        )}

        <footer className="stage-foot">
          <Cite ids={assessment.evidenceIds} label="근거" />
          <span className="foot-note">
            기준시점 {forecastSummary.asOf.slice(0, 16).replace("T", " ")} · 신뢰도{" "}
            {Math.round(forecastSummary.confidence * 100)}%
          </span>
        </footer>
      </div>
    </article>
  );
}
