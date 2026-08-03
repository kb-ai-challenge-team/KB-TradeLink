"use client";

import { Cite } from "../../components/EvidenceDrawer";
import type { DealReassessment } from "@/lib/tradegraph/types";

/** ① 무슨 일이 있었나 — 사실과 해석을 한 문단에 섞지 않는다. */
export function StageEvent({ record }: { record: DealReassessment }) {
  const { event } = record;
  return (
    <article className="card stage-card">
      <div className="card-head">
        <h3>① 무슨 일이 있었나</h3>
        <span className="foot-note">
          {event.publisher} · {event.releasedAt.slice(0, 16).replace("T", " ")}
        </span>
      </div>
      <div className="card-pad">
        <h4 className="stage-title">{event.title}</h4>

        <div className="stage-slot">
          <span className="stage-slot-label">확인된 사실</span>
          {event.facts.length === 0 ? (
            <p className="muted">구조화된 사실 필드가 없습니다.</p>
          ) : (
            <ul className="stage-facts">
              {event.facts.map((fact, index) => (
                <li key={index}>
                  {[fact.name ?? fact.indicatorId, fact.actual ?? fact.value, fact.unit]
                    .filter((part) => part !== undefined && part !== null && part !== "")
                    .join(" ")}
                  {fact.consensus !== undefined ? ` (시장 예상 ${fact.consensus})` : ""}
                </li>
              ))}
            </ul>
          )}
        </div>

        {/*
          해석 항목은 구조화된 것과 문장뿐인 것이 섞여 있다 (DomainEvent 타입이
          Array<string | ConditionalInterpretation> 인 이유). 문장뿐인 항목에
          없는 조건·신뢰도를 지어내지 않고 "조건 미기재"라고 쓴다.
        */}
        <div className="stage-slot">
          <span className="stage-slot-label">해석 (조건부)</span>
          {event.interpretations.length === 0 ? (
            <p className="muted">조건부 해석이 기록되지 않았습니다.</p>
          ) : (
            <ul className="stage-facts">
              {event.interpretations.map((item) => {
                const statement = typeof item === "string" ? item : item.statement;
                return (
                  <li key={statement}>
                    {statement}
                    {typeof item === "string" ? (
                      <small>조건 미기재 · 원문에 성립 조건과 신뢰도가 없습니다</small>
                    ) : (
                      <small>
                        성립 조건: {item.conditions.join(" · ") || "명시되지 않음"} · 신뢰도{" "}
                        {Math.round(item.confidence * 100)}%
                      </small>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <footer className="stage-foot">
          <Cite ids={event.evidenceIds} label="근거" />
          <span className="foot-note">
            검토 상태 {event.reviewStatus} · 신뢰도 {Math.round(event.confidence * 100)}%
          </span>
        </footer>
      </div>
    </article>
  );
}
