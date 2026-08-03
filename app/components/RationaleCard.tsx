import { Sparkles } from "lucide-react";

import type { AnalysisRationale } from "@/lib/models/deal-twin";

/**
 * 판정 해설.
 *
 * **여기 있는 문장은 판정이 아니다.** 점수·하드블록·후보는 위쪽 카드들이 이미
 * 결정론적으로 계산한 것이고, 이 카드는 그것을 사람 말로 옮긴 것뿐이다.
 * 그 구분이 흐려지면 사용자는 LLM 이 위험을 판정했다고 읽는다 — 그래서
 * 모델명과 "판정이 아니라 설명"이라는 사실을 카드에 박아 둔다.
 *
 * 근거 없는 문단은 애초에 여기까지 오지 않는다 (lib/analysis/rationale.ts 가
 * 사실 목록에 없는 숫자를 쓴 문단을 버린다). 그래도 몇 개가 버려졌는지는 밝힌다 —
 * 조용히 지우면 화면은 언제나 완벽한 해설만 보여주는 것처럼 보인다.
 */
export function RationaleCard({ rationale }: { rationale?: AnalysisRationale | null }) {
  if (!rationale) {
    return null; // 아직 분석하지 않은 거래 — 빈 카드를 만들지 않는다
  }

  if (rationale.unavailable || rationale.sections.length === 0) {
    return (
      <section className="card card-pad rationale">
        <div className="rationale-head">
          <strong>
            <Sparkles size={14} /> 판정 해설
          </strong>
        </div>
        <p className="rationale-off">{rationale.unavailable ?? "생성된 해설이 없습니다."}</p>
      </section>
    );
  }

  return (
    <section className="card card-pad rationale">
      <div className="rationale-head">
        <strong>
          <Sparkles size={14} /> 판정 해설
        </strong>
        {/* 누가 썼는지 밝힌다. 규칙 엔진의 판정과 같은 무게로 읽히면 안 된다. */}
        <span className="rationale-by">
          {rationale.model} 이 위 판정 결과를 읽고 작성 · 판정 자체는 규칙 엔진이 계산
        </span>
      </div>

      <div className="rationale-body">
        {rationale.sections.map((section) => (
          <div key={section.heading} className="rationale-section">
            <strong>{section.heading}</strong>
            <p>{section.body}</p>
          </div>
        ))}
      </div>

      {rationale.droppedSections ? (
        <p className="rationale-dropped">
          근거 검증을 통과하지 못한 문단 {rationale.droppedSections}개는 표시하지 않았습니다 —
          계산 결과에 없는 수치를 인용한 문단입니다.
        </p>
      ) : null}
    </section>
  );
}
