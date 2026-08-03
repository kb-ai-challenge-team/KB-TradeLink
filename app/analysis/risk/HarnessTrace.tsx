"use client";

import type { DealReassessment } from "@/lib/tradegraph/types";

const STAGE_LABEL: Record<string, string> = {
  source_watcher: "원문 수집 · 중복 확인",
  event_extractor: "사실과 해석 분리",
  entity_resolver: "등장 개체 대조",
  ontology_mapper: "사건 종류 분류",
  temporal_reconciler: "시간 정합성 검사",
  evidence_conflict_validator: "근거·중복·충돌 검증",
  graph_commit_gate: "그래프 반영 판정",
};

const CHECK_LABEL: Record<string, string> = {
  shaclEventShape: "사건 형식",
  evidence: "근거 결합",
  temporal: "시간 정합성",
  layerSeparation: "계층 분리",
  factInterpretationSeparation: "사실·해석 분리",
  duplicateFree: "중복 없음",
  conflictFree: "충돌 없음",
};

/** 처리 과정 전체. 기본은 접혀 있다 — 실무자는 3단으로 끝내고 감사는 펼친다. */
export function HarnessTrace({ record }: { record: DealReassessment }) {
  const { harness } = record;
  if (!harness) {
    return (
      <details className="card harness-trace">
        <summary>처리 과정 전체</summary>
        <p className="signal-empty">
          이 재평가에는 하네스 실행 기록이 연결되지 않았습니다. 단계가 없었다는 뜻이
          아니라 기록을 함께 저장하지 못했다는 뜻입니다.
        </p>
      </details>
    );
  }

  return (
    <details className="card harness-trace">
      <summary>처리 과정 전체</summary>
      <div className="card-pad">
        {/*
          harness.approvalStatus === "pending_review" 콜아웃은 여기 없다.
          commitProposal(repository.ts) 이 auto·approved 인 proposal만 커밋하고,
          DealReassessment 는 커밋에 성공한 뒤에만 만들어지므로 화면에 뜨는 레코드의
          approvalStatus 는 pending_review 일 수 없다. 도달 못 하는 분기를 남겨두면
          "친절하게" 되살아나기 쉬워 여기 이유를 적어둔다.
        */}

        <ol className="harness-steps">
          {harness.stages.map((stage) => (
            <li key={`${stage.agent}-${stage.at}`} className={`harness-step ${stage.status}`}>
              <strong>{STAGE_LABEL[stage.agent] ?? stage.agent}</strong>
              <span className="pill neutral">{stage.status}</span>
              <small>{stage.note}</small>
            </li>
          ))}
        </ol>

        {harness.validationChecks ? (
          <ul className="harness-checks">
            {Object.entries(harness.validationChecks).map(([key, passed]) => (
              <li key={key} data-passed={passed ? "yes" : "no"}>
                {CHECK_LABEL[key] ?? key} {passed ? "통과" : "실패"}
              </li>
            ))}
          </ul>
        ) : null}

        <dl className="def-list">
          <div>
            <dt>공변량 누수 검사</dt>
            <dd>
              {harness.leakageCheck.passed
                ? "통과 — 기준시점 이후 값이 입력에 섞이지 않았습니다."
                : harness.leakageCheck.violations.join(" · ")}
            </dd>
          </div>
          <div>
            <dt>사건 종류 분류</dt>
            <dd>
              {harness.ontology.status}
              {harness.ontology.concept ? ` · 신규 개념 ${harness.ontology.concept}` : ""}
            </dd>
          </div>
          <div>
            <dt>실행</dt>
            <dd>
              {harness.runId ?? "기록 없음"} · {harness.status ?? "상태 없음"}
              {harness.abstainReason ? ` · ${harness.abstainReason}` : ""}
            </dd>
          </div>
        </dl>
      </div>
    </details>
  );
}
