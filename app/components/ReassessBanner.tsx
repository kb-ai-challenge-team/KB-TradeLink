"use client";

import { ArrowRight } from "lucide-react";

import type { ReassessmentSummary } from "@/lib/tradegraph/types";

/**
 * 재평가 도착 배너.
 *
 * 어느 서브탭에 있든 뜬다. 재평가는 사용자가 화면에 없을 때 서버에서 일어나므로,
 * 리스크 진단 탭을 열어야만 알 수 있다면 "다시 알린다"가 성립하지 않는다.
 *
 * 사용자가 이미 그 재평가를 선택해 보고 있으면 뜨지 않는다 — 보고 있는 것을
 * "새로 도착했다"고 알리면 배너가 소음이 된다.
 */
export function ReassessBanner({
  latest,
  selectedId,
  onOpen,
}: {
  latest: ReassessmentSummary | null;
  selectedId: string | null;
  onOpen: (id: string) => void;
}) {
  if (!latest || latest.reassessmentId === selectedId) return null;

  const delta =
    latest.currentScore !== null && latest.previousScore !== null
      ? Math.round(latest.currentScore - latest.previousScore)
      : null;

  return (
    <div className="reassess-banner" role="status">
      <i className={`dot ${latest.severity === "critical" ? "danger" : "caution"}`} />
      <span>
        새 재평가 · {latest.eventTitle}
        {latest.status === "abstained"
          ? " · 판단 보류"
          : delta !== null
            ? ` · 맥락 위험 ${delta > 0 ? "+" : ""}${delta}`
            : " · 첫 판정"}
      </span>
      <button
        type="button"
        className="btn-ghost btn-sm"
        onClick={() => onOpen(latest.reassessmentId)}
      >
        보러가기 <ArrowRight size={14} aria-hidden />
      </button>
    </div>
  );
}
