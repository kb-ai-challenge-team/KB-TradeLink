"use client";

import { ChevronRight } from "lucide-react";

import { DeltaBadge } from "../../components/DeltaBadge";
import type { RiskDelta } from "../types";
import type { ReassessmentSummary } from "@/lib/tradegraph/types";

/**
 * 화면 맨 위 한 줄이 답하는 것 세 가지.
 *   ① 구조적으로 얼마나 위험한가 (규칙 7축)
 *   ② 지금 시장에서 벌어진 일이 이 거래에 주는 영향 (사건 맥락)
 *   ③ 그 판단이 언제·무엇 때문에 마지막으로 바뀌었나 (최근 재평가)
 *
 * ①과 ②는 **합치지 않는다.** 규칙 점수는 거래의 구조를, 맥락 위험은 결제일·
 * 순노출에 대한 사건의 영향을 잰다. 합치면 "왜 바뀌었나"를 답할 수 없다.
 * 그래서 두 값을 나란히 두고, 합치지 않는 이유를 아래 한 줄로 남긴다.
 */
const SEVERITY_LABEL: Record<ReassessmentSummary["severity"], string> = {
  critical: "즉시 확인",
  caution: "주의",
  watch: "관찰",
  low: "참고",
};

function money(value: number | undefined): string | null {
  if (value === undefined || !Number.isFinite(value)) return null;
  return `${Math.round(value / 10_000).toLocaleString("ko-KR")}만원`;
}

function fmtDay(value: string): string {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return value;
  return new Date(parsed).toLocaleDateString("ko-KR", { month: "numeric", day: "numeric" });
}

export function RiskSummaryBar({
  overallScore,
  overallWord,
  overallTone,
  assessedAxes,
  abstainedAxes,
  riskDelta,
  latest,
  historyCount,
  historyError,
  historyLoading,
  contextVar,
  contextThresholdProbability,
  tailLabel,
  onOpenNarrative,
}: {
  overallScore: number | null;
  /** "높음 · 주의 · 낮음" — 색이 나르는 뜻을 말로도 적기 위해 받는다 */
  overallWord: string;
  /** "danger | caution | ok" — 판정 보류면 빈 문자열이다 */
  overallTone: string;
  assessedAxes: number | null;
  abstainedAxes: number;
  riskDelta: RiskDelta | null;
  latest: ReassessmentSummary | null;
  /** 재평가 이력 건수. 못 읽었으면 null — 0 으로 쓰지 않는다. */
  historyCount: number | null;
  /** 조회 실패 사유. "이력 없음"과 "못 읽었음"은 정반대 뜻이라 화면에서도 갈라 쓴다. */
  historyError: string | null;
  historyLoading: boolean;
  contextVar: number | undefined;
  contextThresholdProbability: number | undefined;
  tailLabel: string | null;
  onOpenNarrative: () => void;
}) {
  const varLabel = money(contextVar);

  // 상세(assessment)는 사건 서사를 열어야 불러온다. 아직 없으면 없는 대로 쓴다 —
  // 값이 안 왔다는 이유로 "노출 방향 미확인" 같은 판정 문구를 지어내지 않는다.
  const contextSub = latest
    ? latest.status === "abstained"
      ? (latest.abstainReason ?? "보류 사유가 기록되지 않았습니다")
      : [tailLabel, varLabel ? `VaR ${varLabel}` : null,
         contextThresholdProbability !== undefined
           ? `목표환율 미달 ${Math.round(contextThresholdProbability * 100)}%`
           : null,
        ]
          .filter(Boolean)
          .join(" · ") || `${fmtDay(latest.triggeredAt)} 재평가 기준`
    : "이 거래에 걸린 사건이 아직 없습니다";

  return (
    <section className="card risk-summary">
      <div className={`summary-cell summary-score${overallTone ? ` tone-${overallTone}` : ""}`}>
        <span className="score-cap">규칙 기반 종합</span>
        <strong className={`score-value${overallScore === null ? " is-hold" : ""}`}>
          {overallScore === null ? "판정 보류" : Math.round(overallScore)}
          {/* 색만으로 뜻을 나르지 않는다 — 같은 줄에 말로도 적는다 */}
          {overallScore === null ? null : <span className="score-word">{overallWord}</span>}
          {/* delta 가 null 이면 DeltaBadge 가 스스로 아무것도 렌더하지 않는다 */}
          <DeltaBadge delta={riskDelta?.overall ?? null} previousAt={riskDelta?.previousAt} />
        </strong>
        <span className="score-sub">
          {assessedAxes === null
            ? "아직 분석이 실행되지 않았습니다"
            : `7축 중 ${assessedAxes}축 판정 · ${abstainedAxes}축 보류`}
        </span>
      </div>

      <div className="summary-cell">
        <span className="score-cap">사건 기반 맥락 위험</span>
        <strong className="score-value">
          {latest === null
            ? "판정 보류"
            : latest.status === "abstained"
              ? "판단 보류"
              : SEVERITY_LABEL[latest.severity]}
          {latest && latest.status !== "abstained" &&
          latest.currentScore !== null &&
          latest.previousScore !== null ? (
            <DeltaBadge delta={latest.currentScore - latest.previousScore} />
          ) : null}
        </strong>
        <span className="score-sub" title={contextSub}>
          {contextSub}
        </span>
        {latest && !latest.ruleScoreRecomputed ? (
          <span className="score-warn">규칙 점수는 이 재평가에서 갱신되지 않음</span>
        ) : null}
      </div>

      {/* ③ 최근 재평가 — 여기가 사건 서사(①②③)로 들어가는 문이다 */}
      <div className="summary-cell summary-latest">
        <span className="score-cap">최근 재평가</span>
        {historyError !== null ? (
          <>
            <strong className="latest-title">불러오지 못함</strong>
            <span className="score-warn" title={historyError}>
              이력이 없다는 뜻이 아닙니다 — {historyError}
            </span>
          </>
        ) : historyLoading ? (
          <>
            <strong className="latest-title">확인 중</strong>
            <span className="score-sub">재평가 이력을 불러오는 중입니다</span>
          </>
        ) : latest === null ? (
          <>
            <strong className="latest-title">없음</strong>
            <span className="score-sub">
              위험이 없다는 뜻이 아니라 아직 걸린 사건이 없다는 뜻입니다
            </span>
          </>
        ) : (
          <>
            <strong className="latest-title" title={latest.eventTitle}>
              {fmtDay(latest.triggeredAt)} · {latest.eventTitle}
            </strong>
            <span className="score-sub">
              {latest.status === "abstained" ? "⊘ 보류" : SEVERITY_LABEL[latest.severity]}
              {historyCount !== null ? ` · 이력 ${historyCount}건` : ""}
            </span>
          </>
        )}
        <button
          className="btn-secondary btn-sm narrative-open"
          onClick={onOpenNarrative}
          disabled={latest === null}
        >
          사건 서사 자세히 <ChevronRight size={14} />
        </button>
      </div>

      <p className="summary-note">
        규칙 점수와 맥락 위험은 서로 다른 것을 잽니다. 규칙 점수는 거래의 구조를, 맥락
        위험은 지금 시장에서 벌어진 일이 이 거래의 결제일·순노출에 주는 영향을 잽니다.
        하나로 합치지 않습니다.
      </p>
    </section>
  );
}
