"use client";

import { Cite } from "../../components/EvidenceDrawer";
import type { DealReassessment } from "@/lib/tradegraph/types";

const NOVELTY_LABEL: Record<DealReassessment["novelty"]["status"], string> = {
  well_covered: "과거 사례로 충분히 덮임",
  partially_covered: "일부만 덮임",
  novel: "유사 사례 부족",
  out_of_ontology: "알려진 사건 유형 밖",
};

/**
 * ② 과거 비슷한 일.
 *
 * 유사사건이 예측 분포를 만들지 않는다는 사실을 카드 안에서 반복해 말한다.
 * 이 줄을 지우면 사용자는 "과거에 이랬으니 이번에도 이렇게 된다"로 읽는다.
 */
export function StageAnalogs({ record }: { record: DealReassessment }) {
  const { analogs, novelty, intervalEffect } = record;

  return (
    <article className="card stage-card">
      <div className="card-head">
        <h3>② 과거 비슷한 일</h3>
        <span className="foot-note">{NOVELTY_LABEL[novelty.status]}</span>
      </div>
      <div className="card-pad">
        <p className={`stage-callout${intervalEffect.abstained ? " hold" : ""}`}>
          {intervalEffect.note}
        </p>

        {analogs.length === 0 ? (
          <p className="signal-empty">
            유사한 과거사건을 찾지 못했습니다. 가장 가까운 유사도{" "}
            {Math.round(novelty.nearestSimilarity * 100)}%.
          </p>
        ) : (
          <ul className="analog-list">
            {analogs.map((analog) => (
              <li key={analog.eventId}>
                <div className="analog-head">
                  <strong>{analog.title}</strong>
                  <span className="pill neutral">
                    유사도 {Math.round(analog.totalSimilarity * 100)}%
                  </span>
                  {analog.retrievalTier === "partial_candidate" ? (
                    <span className="pill neutral">완화 검색</span>
                  ) : null}
                </div>
                <span className="analog-when">{analog.eventTime.slice(0, 10)}</span>
                {analog.differences.length > 0 ? (
                  <p className="analog-diff">다른 점: {analog.differences.join(" · ")}</p>
                ) : null}
                <Cite ids={analog.evidenceIds} label="근거" />
              </li>
            ))}
          </ul>
        )}

        {novelty.unseenEntities.length > 0 || novelty.unseenRelations.length > 0 ? (
          <p className="foot-note">
            그래프에 없던 것:{" "}
            {[...novelty.unseenEntities, ...novelty.unseenRelations].join(" · ")}
          </p>
        ) : null}
      </div>
    </article>
  );
}
