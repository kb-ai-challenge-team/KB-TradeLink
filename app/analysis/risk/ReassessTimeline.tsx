"use client";

import { useCallback, useEffect, useRef } from "react";

import type { RiskSnapshotPoint } from "@/lib/risk/snapshots";
import type { ReassessmentSummary } from "@/lib/tradegraph/types";

/**
 * 재평가 타임라인.
 *
 * 화면이 할 수 있는 거짓말 다섯 개를 코드로 막는다.
 *  1. 보류 구간은 선을 잇지 않는다 — 이으면 보간한 것으로 읽힌다.
 *  2. 마커 없는 기간에 "안정적"이라 쓰지 않는다 — 재평가가 없었을 뿐이다.
 *  3. y축은 0-100 고정 — 자동 스케일하면 3점 변화가 절벽처럼 보인다.
 *  4. Mock 예측은 빗금으로 구분한다.
 *  5. 이력 0건이면 빈 차트를 그리지 않고 문장으로 답한다.
 *
 * SVG 는 장식이고(role="img" + 요약 대체텍스트), 조작은 아래 버튼 목록이 받는다.
 * SVG 안에 인터랙션을 넣으면 키보드·스크린리더에서 무너진다.
 */
/*
 * 가로로 넓고 낮은 비율(≈8.5:1)이다. 예전 4:1 은 넓은 화면에서 차트 하나가
 * 500px 을 먹었고, 폭을 묶으면 열 오른쪽이 비었다. 시간축은 길수록 읽기 좋고
 * y 는 0-100 고정이라 높이는 더 필요하지 않다.
 */
const W = 1200;
const H = 140;
const PAD_X = 28;
const TOP = 14;
const BOTTOM = 124;

type Point = { at: number; score: number | null };

function xOf(at: number, min: number, span: number): number {
  return PAD_X + ((at - min) / span) * (W - PAD_X * 2);
}

function yOf(score: number): number {
  return BOTTOM - (Math.max(0, Math.min(100, score)) / 100) * (BOTTOM - TOP);
}

/** null 을 만나면 끊는다. 이어붙이면 보류 구간이 직선으로 보간된다. */
function segments(points: Point[], min: number, span: number): string[] {
  const out: string[] = [];
  let current: string[] = [];
  for (const point of points) {
    if (point.score === null) {
      if (current.length > 1) out.push(current.join(" "));
      current = [];
      continue;
    }
    current.push(`${xOf(point.at, min, span).toFixed(1)},${yOf(point.score).toFixed(1)}`);
  }
  if (current.length > 1) out.push(current.join(" "));
  return out;
}

function fmtDay(value: string): string {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return value;
  return new Date(parsed).toLocaleDateString("ko-KR", { month: "numeric", day: "numeric" });
}

export function ReassessTimeline({
  items,
  scoreTrack,
  selectedId,
  onSelect,
  persisted,
}: {
  /** 최신순으로 들어온다. 그리기 전에 오래된 순으로 뒤집는다. */
  items: ReassessmentSummary[];
  scoreTrack: RiskSnapshotPoint[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  /** false 면 이력이 프로세스 메모리에만 있다. 숨기지 않고 말한다. */
  persisted: boolean;
}) {
  const listRef = useRef<HTMLOListElement>(null);

  /*
   * 목록은 열 건이 넘을 수 있어 자체 높이를 갖는다(globals.css). 선택된 항목이
   * 그 안에서 잘려 보이지 않으면 사용자는 자기가 무엇을 읽고 있는지 모른다.
   * 스크롤은 목록 안에서만 움직인다 — block:"nearest" 라 패널 전체가 튀지 않는다.
   */
  useEffect(() => {
    if (!selectedId) return;
    const active = listRef.current?.querySelector<HTMLButtonElement>("button.active");
    active?.scrollIntoView({ block: "nearest" });
  }, [selectedId]);

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLOListElement>) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      const buttons = Array.from(
        listRef.current?.querySelectorAll<HTMLButtonElement>("button") ?? [],
      );
      const index = buttons.findIndex((button) => button === document.activeElement);
      if (index < 0) return;
      event.preventDefault();
      const next = buttons[index + (event.key === "ArrowRight" ? 1 : -1)];
      next?.focus();
    },
    [],
  );

  if (items.length === 0) {
    return (
      <section className="card">
        <div className="card-head">
          <h3>재평가 타임라인</h3>
        </div>
        <p className="signal-empty">
          이 거래에 걸린 재평가가 아직 없습니다. 위험이 없다는 뜻이 아니라 아직 판단할
          근거가 없다는 뜻입니다.
        </p>
      </section>
    );
  }

  const ordered = [...items].reverse();
  // 보류는 currentScore 가 null 인 것과 같지 않다. 실제 데이터에는
  // status="abstained" 인데 currentScore 에 값이 있는 레코드가 나온다
  // (deal-risk.ts 가 예측구간은 냈지만 유사사건 부족·모델 불일치로 판단을
  // 보류한 경우). 그 값을 그대로 찍으면 상세 화면은 "판단 보류"라고 하는데
  // 궤적은 확신에 찬 점을 찍고 선까지 이어버린다. 보류면 점을 만들지 않는다.
  const plotted = (item: ReassessmentSummary): number | null =>
    item.status === "abstained" ? null : item.currentScore;
  const contextPoints: Point[] = ordered.map((item) => ({
    at: Date.parse(item.triggeredAt),
    score: plotted(item),
  }));
  const rulePoints: Point[] = scoreTrack.map((point) => ({
    at: Date.parse(point.computedAt),
    score: point.overallScore,
  }));

  const stamps = [...contextPoints, ...rulePoints]
    .map((point) => point.at)
    .filter((value) => Number.isFinite(value));
  const min = Math.min(...stamps);
  const max = Math.max(...stamps);
  const span = Math.max(1, max - min);

  const summary =
    `재평가 ${items.length}건. ` +
    ordered
      .map(
        (item) =>
          `${fmtDay(item.triggeredAt)} ${item.eventTitle} ${
            item.status === "abstained" ? "보류" : `맥락위험 ${item.currentScore ?? "없음"}`
          }`,
      )
      .join(", ");

  return (
    <section className="card reassess-timeline">
      <div className="card-head">
        <h3>재평가 타임라인</h3>
        <span className="foot-note">
          ● 규칙 점수 · ◆ 맥락 위험 · ⊘ 보류
        </span>
      </div>

      <div className="card-pad">
        <svg viewBox={`0 0 ${W} ${H}`} className="reassess-svg" role="img" aria-label={summary}>
          <defs>
            <pattern id="mockHatch" width="6" height="6" patternTransform="rotate(45)"
                     patternUnits="userSpaceOnUse">
              <line x1="0" y1="0" x2="0" y2="6" strokeWidth="3" className="reassess-hatch" />
            </pattern>
          </defs>

          {[0, 25, 50, 75, 100].map((tick) => (
            <g key={tick}>
              <line x1={PAD_X} y1={yOf(tick)} x2={W - PAD_X} y2={yOf(tick)} className="reassess-grid" />
              <text x={4} y={yOf(tick) + 4} className="reassess-tick">{tick}</text>
            </g>
          ))}

          {segments(rulePoints, min, span).map((points) => (
            <polyline key={points} points={points} className="reassess-line-rule" fill="none" />
          ))}
          {segments(contextPoints, min, span).map((points) => (
            <polyline key={points} points={points} className="reassess-line-ctx" fill="none" />
          ))}

          {/* 규칙 점수는 작은 원(●). 색으로만 구분하지 않는다 — 범례와 모양이 같아야 한다. */}
          {rulePoints.map((point) =>
            point.score === null ? null : (
              <circle
                key={`rule-${point.at}`}
                cx={xOf(point.at, min, span)}
                cy={yOf(point.score)}
                r={3}
                className="reassess-dot-rule"
              />
            ),
          )}

          {/* 맥락 위험은 마름모(◆). 45도 회전한 사각형으로 그린다. */}
          {ordered.map((item) => {
            const at = Date.parse(item.triggeredAt);
            const x = xOf(at, min, span);
            const score = plotted(item);
            if (score === null) {
              return (
                <text key={item.reassessmentId} x={x} y={BOTTOM - 6} textAnchor="middle"
                      className="reassess-hold">⊘</text>
              );
            }
            const size = item.reassessmentId === selectedId ? 9 : 7;
            const y = yOf(score);
            return (
              <rect
                key={item.reassessmentId}
                x={x - size / 2}
                y={y - size / 2}
                width={size}
                height={size}
                transform={`rotate(45 ${x} ${y})`}
                className="reassess-dot-ctx"
                fill={item.isMock ? "url(#mockHatch)" : undefined}
              />
            );
          })}
        </svg>

        {/* 조작은 여기가 받는다. SVG 안의 클릭 타깃은 키보드에서 무너진다. */}
        <ol className="reassess-markers" ref={listRef} onKeyDown={onKeyDown}>
          {ordered.map((item) => (
            <li key={item.reassessmentId}>
              <button
                type="button"
                className={item.reassessmentId === selectedId ? "active" : ""}
                aria-pressed={item.reassessmentId === selectedId}
                onClick={() => onSelect(item.reassessmentId)}
                data-testid={`reassess-marker-${item.reassessmentId}`}
              >
                <span className="marker-when">{fmtDay(item.triggeredAt)}</span>
                <span className="marker-title">{item.eventTitle}</span>
                {/*
                  approvalStatus 는 "pending_review" 마커를 그리지 않는다 — commitProposal 이
                  auto·approved 만 커밋하므로(repository.ts) 화면에 뜨는 레코드는 그 값을
                  가질 수 없다. 없는 상태를 범례·마커에 약속하면 사용자가 영원히 오지 않을
                  화면을 기다리게 된다.
                */}
                <span className="marker-state">
                  {item.status === "abstained"
                    ? "⊘ 보류"
                    : item.currentScore !== null && item.previousScore !== null
                      ? `${item.currentScore - item.previousScore > 0 ? "+" : ""}${Math.round(
                          item.currentScore - item.previousScore,
                        )}`
                      : "첫 판정"}
                </span>
                {item.isMock ? <span className="marker-mock">Mock</span> : null}
              </button>
            </li>
          ))}
        </ol>

        {!persisted ? (
          <p className="foot-note">
            데이터베이스가 연결되지 않아 이 이력은 이 세션에서만 유지됩니다. 서버를
            다시 시작하면 사라집니다.
          </p>
        ) : null}
      </div>
    </section>
  );
}
