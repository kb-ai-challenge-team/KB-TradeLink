"use client";

import { useEffect, useRef, useState } from "react";

import { useEvidence } from "../../components/EvidenceDrawer";
import { scoreTone } from "../format";
import type { ViewContext } from "../types";
import type { RiskSnapshotDetail } from "@/lib/risk/snapshots";

/**
 * 이 화면의 주인공. 일곱 줄이 **스크롤 없이** 다 보여야 한다 — 네 줄만 보이면
 * "기여도"라는 말이 성립하지 않는다(비교할 대상이 화면 밖에 있다).
 *
 * 계산 근거는 예전에 144px 짜리 블록이었다. 그 블록이 표를 화면 밖으로 밀어내
 * 정작 비교할 일곱 줄을 못 보게 만들었으므로, 같은 문장을 카드 바닥 한 줄로
 * 옮겼다. 문장은 하나도 지우지 않았다 — 특히 "보류 축은 0점이 아니다"는
 * 이 서비스에서 가장 자주 오해되는 규칙이라 화면에 남아 있어야 한다.
 *
 * ── 재평가 전 진단 ────────────────────────────────────────────────
 * 재평가는 twin.risk 를 덮어쓴다. 그래서 "재평가 전에는 뭐라고 진단했나"는
 * deal_risk_snapshots 에서만 답할 수 있고, 이 카드가 그 답을 그린다.
 * 스냅샷이 보관하는 것은 **종합 점수와 축별 점수·보류 여부뿐**이다. 기여 근거
 * 문장·하드블록·참조 데이터 상태는 그때 것이 남아 있지 않으므로, 그 칸들은
 * 현재 값임을 화면에 적는다 — 현재 문장을 과거 판정의 근거처럼 보여주면
 * 그건 "그때 이렇게 알려드렸다"는 거짓 주장이 된다.
 */
type Mode = "current" | "before";

/**
 * "읽는 중"은 별도 상태로 두지 않는다 — idle 인 채로 before 모드에 들어와 있으면
 * 그게 곧 읽는 중이다. 상태를 하나 줄이면 effect 본문에서 동기 setState 를 할
 * 이유도 함께 사라진다(react-hooks/set-state-in-effect, useReassessments 와 같은 패턴).
 */
type SnapshotState =
  | { kind: "idle" }
  | { kind: "failed"; reason: string }
  /** snapshot 이 null 이면 그 시각 이전 계산이 없었다는 뜻 = 이게 첫 진단이다 */
  | { kind: "read"; snapshot: RiskSnapshotDetail | null };

function fmtWhen(value: string): string {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return value;
  return new Date(parsed).toLocaleString("ko-KR", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function AxisTable({
  twin,
  axes,
  abstainedAxes,
  overallScore,
  topContributors,
  dealId,
  reference,
}: Pick<ViewContext, "twin" | "axes" | "abstainedAxes" | "overallScore" | "topContributors"> & {
  dealId: string;
  /** 기준 재평가. 없으면(이력 0건·조회 실패) 토글 자체를 그리지 않는다. */
  reference: { id: string; title: string; triggeredAt: string } | null;
}) {
  const { open: openEvidence } = useEvidence();
  const [mode, setMode] = useState<Mode>("current");
  const [state, setState] = useState<SnapshotState>({ kind: "idle" });

  /*
   * 의존성은 **원시값**이어야 한다. reference 객체는 부모가 매 렌더 새로 만들기
   * 때문에, 객체를 의존성에 넣으면 effect 가 매번 다시 돌고 그 정리 함수가
   * 진행 중이던 fetch 를 취소해 화면이 "읽는 중"에서 멈춘다. 재조회 여부는
   * 상태가 아니라 ref 로 판단한다 — 상태를 조건에 쓰면 같은 순환에 걸린다.
   *
   * 기준 재평가가 바뀌었을 때의 초기화는 effect 가 아니라 부모의 key 가 한다
   * (RiskView). 그래야 effect 안에서 setState 를 할 일이 없다.
   */
  const referenceId = reference?.id ?? null;
  const referenceAt = reference?.triggeredAt ?? null;
  const fetchedFor = useRef<string | null>(null);

  useEffect(() => {
    if (mode !== "before" || !referenceAt || fetchedFor.current === referenceId) return;
    fetchedFor.current = referenceId;
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch(
          `/api/deals/${encodeURIComponent(dealId)}/risk-snapshot` +
            `?before=${encodeURIComponent(referenceAt)}`,
          { cache: "no-store" },
        );
        const body = (await response.json()) as {
          snapshot?: RiskSnapshotDetail | null;
          reason?: string;
        };
        if (cancelled) return;
        if (!response.ok) throw new Error(body.reason ?? "과거 진단을 읽지 못했습니다.");
        setState({ kind: "read", snapshot: body.snapshot ?? null });
      } catch (cause) {
        if (cancelled) return;
        // 실패한 시도는 다시 눌러볼 수 있어야 한다
        fetchedFor.current = null;
        setState({
          kind: "failed",
          reason: cause instanceof Error ? cause.message : String(cause),
        });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [mode, referenceId, referenceAt, dealId]);

  const past = state.kind === "read" ? state.snapshot : null;
  const showingPast = mode === "before" && past !== null;

  const why = twin.risk
    ? `7축 중 ${twin.risk.assessedAxes}축 판정 · ${twin.risk.abstainedAxes}축 보류 — ` +
      "보류 축은 분모에서 제외되며 0점으로 계산하지 않습니다." +
      (topContributors.length > 0
        ? ` 점수를 가장 많이 올린 요인: ${topContributors.join(" · ")}`
        : "")
    : "아직 분석이 실행되지 않았습니다.";

  const held =
    abstainedAxes.length > 0
      ? `보류: ${abstainedAxes.map((a) => `${a.name}(${a.detail})`).join(" · ")}`
      : null;

  // 그때와 지금이 다른 축. 하나도 없으면 그 사실을 문장으로 말한다 —
  // 같은 표를 두 번 보여주면서 아무 말도 하지 않으면 사용자는 차이를 찾느라 시간을 쓴다.
  const changed = showingPast
    ? axes.filter((axis) => {
        const before = past.axes[axis.key];
        if (!before) return false;
        if (before.abstained !== axis.abstained) return true;
        return (before.score ?? null) !== (axis.score ?? null);
      })
    : [];

  return (
    <article className="card axis-card">
      <div className="card-head">
        <h3>위험 요인별 기여도</h3>
        {reference ? (
          <div className="asof-switch" role="group" aria-label="진단 시점">
            <button
              className={mode === "current" ? "active" : ""}
              aria-pressed={mode === "current"}
              onClick={() => setMode("current")}
            >
              현재
            </button>
            <button
              className={mode === "before" ? "active" : ""}
              aria-pressed={mode === "before"}
              onClick={() => setMode("before")}
            >
              재평가 전
            </button>
          </div>
        ) : (
          <span className="foot-note">규칙 기반 상대 점수 · 100점 만점</span>
        )}
      </div>

      {mode === "before" ? (
        <p className={`asof-banner${state.kind === "failed" ? " asof-warn" : ""}`}>
          {state.kind === "idle"
            ? "재평가 전 진단을 읽는 중입니다."
            : state.kind === "failed"
              ? `재평가 전 진단을 읽지 못했습니다 — ${state.reason} 이력이 없다는 뜻이 아닙니다.`
              : past === null
                ? `${reference?.title ?? "이 재평가"} 이전에 계산된 진단이 없습니다 — 이 재평가가 첫 판정입니다.`
                : `${fmtWhen(past.computedAt)} 기준 · 종합 ${
                    past.overallScore === null ? "판정 보류" : Math.round(past.overallScore)
                  } · 재평가 「${reference?.title}」 직전 상태입니다. ` +
                  (changed.length === 0
                    ? "지금과 점수가 같습니다 — 이 재평가에서 규칙 점수가 바뀌지 않았습니다."
                    : `지금과 다른 축 ${changed.length}개: ${changed.map((a) => a.name).join(" · ")}`)}
        </p>
      ) : null}

      <table className="factor-table">
        <thead>
          <tr>
            <th>요인</th>
            {/* 그때의 근거 문장은 스냅샷에 없다. 현재 문장을 쓰면서 그 사실을 머리글에 적는다. */}
            <th>{showingPast ? "기여 근거 (현재 기준)" : "기여 근거"}</th>
            <th aria-label="막대" />
            <th>{showingPast ? "그때 점수" : "점수"}</th>
          </tr>
        </thead>
        <tbody>
          {axes.map((risk) => {
            const before = showingPast ? past.axes[risk.key] : undefined;
            const missing = showingPast && !before;
            const score = showingPast ? (before?.score ?? null) : risk.score;
            const abstained = showingPast ? (before?.abstained ?? true) : risk.abstained;
            const moved =
              showingPast && before && !abstained && !risk.abstained && before.score !== risk.score;

            return (
              <tr key={risk.key} className={abstained ? "abstained" : ""}>
                <td className="factor-name">{risk.name}</td>
                <td className={`factor-basis${showingPast ? " factor-basis-stale" : ""}`}>
                  {risk.detail}
                </td>
                <td className="factor-bar">
                  <div className="track">
                    <i className={scoreTone(score)} style={{ width: `${score ?? 0}%` }} />
                  </div>
                </td>
                <td className="factor-score">
                  {missing ? (
                    <span className="factor-missing">기록 없음</span>
                  ) : abstained ? (
                    "보류"
                  ) : (
                    score
                  )}
                  {/* 같은 줄에 둔다 — 아래로 쌓으면 그 행만 키가 커져 표가 흔들린다 */}
                  {moved ? <small className="factor-now">→ 지금 {risk.score}</small> : null}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>

      <footer className="axis-foot">
        {showingPast ? (
          <span className="axis-why">
            스냅샷에 남는 것은 종합 점수와 축별 점수·보류 여부뿐입니다. 기여 근거 문장·
            하드블록·참조 데이터 상태는 그때 것을 보관하지 않아 현재 값입니다.
          </span>
        ) : (
          <>
            <strong>
              {overallScore === null
                ? "종합 점수를 낼 수 없습니다"
                : `왜 ${Math.round(overallScore)}점인가요?`}
            </strong>
            <span className="axis-why">{why}</span>
            {held ? (
              <span className="axis-held" title={held}>
                {held}
              </span>
            ) : null}
          </>
        )}
        <button className="link-dotted axis-evidence" onClick={() => openEvidence()}>
          계산 근거 보기
        </button>
      </footer>
    </article>
  );
}
