"use client";

import { SideDrawer } from "../../components/SideDrawer";
import { ReassessDetail } from "./ReassessDetail";
import { ReassessTimeline } from "./ReassessTimeline";
import type { ViewContext } from "../types";

/**
 * 사건 서사 패널 — "그 점수가 왜 바뀌었나"의 전부.
 *
 * 열림/닫힘 상태를 자기가 갖지 않는다. URL 의 ?ra= 가 정본이다(AnalysisApp).
 * 그래서 재평가 배너의 [보러가기]·공유 링크·새로고침이 전부 같은 화면을 연다.
 * 닫으면 select(null) 로 ?ra= 를 지운다.
 */
export function ReassessDrawer({
  reassessments,
  scoreTrack,
  selectedReassessmentId,
  selectReassessment,
  reassessDetail,
  reassessDetailLoading,
  reassessDetailError,
  reassessOpen,
}: Pick<
  ViewContext,
  | "reassessments"
  | "scoreTrack"
  | "selectedReassessmentId"
  | "reassessOpen"
  | "selectReassessment"
  | "reassessDetail"
  | "reassessDetailLoading"
  | "reassessDetailError"
>) {
  if (!reassessOpen) return null;

  const count = reassessments.kind === "read" ? `${reassessments.items.length}건` : undefined;

  return (
    <SideDrawer
      title="사건 서사"
      meta={count}
      width={880}
      onClose={() => selectReassessment(null)}
    >
      {/* 조회 실패를 빈 목록으로 뭉개지 않는다 */}
      {reassessments.kind === "failed" ? (
        <p className="signal-empty">
          재평가 이력을 불러오지 못했습니다. 이력이 없다는 뜻이 아닙니다. (
          {reassessments.reason})
        </p>
      ) : reassessments.kind === "loading" ? (
        <p className="signal-empty">재평가 이력을 불러오는 중입니다.</p>
      ) : (
        <ReassessTimeline
          items={reassessments.items}
          scoreTrack={scoreTrack}
          selectedId={selectedReassessmentId}
          onSelect={selectReassessment}
          persisted={reassessments.persisted}
        />
      )}

      <ReassessDetail
        record={reassessDetail}
        loading={reassessDetailLoading}
        error={reassessDetailError}
      />
    </SideDrawer>
  );
}
