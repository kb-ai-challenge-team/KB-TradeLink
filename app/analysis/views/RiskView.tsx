"use client";

import { ShieldAlert, ShieldCheck } from "lucide-react";

import { AxisTable } from "../risk/AxisTable";
import { BasisChips } from "../risk/BasisChips";
import { ReassessDrawer } from "../risk/ReassessDrawer";
import { RiskSummaryBar } from "../risk/RiskSummaryBar";
import type { ViewContext } from "../types";

/**
 * 리스크 진단.
 *
 * 이 탭이 답하는 질문은 하나다: "내 거래 위험도가 지금 얼마이고, 최근에 왜 바뀌었나."
 * 이 파일은 조립만 한다 — 상태를 갖지 않는다.
 *
 * 화면은 네 줄이다. 판단에 필요한 것만 남기고 나머지는 눌렀을 때 오른쪽에서 연다.
 *   ① 하드 블록      — 막힌 게 있나 (있으면 다른 건 다 부차적이다)
 *   ② 요약 바        — 규칙 점수 · 맥락 위험 · 최근 재평가 [사건 서사 ▸]
 *   ③ 7축 기여도 표  — 무엇이 점수를 올렸나 (일곱 줄 전부, 전체 폭)
 *   ④ 판정 재료 칩   — 그 값을 믿을 만한가 [자세히 ▸]
 *
 * 한때 이 화면은 카드 열한 장을 세로로 쌓았고(3,300px), 그 다음엔 그것을 2단으로
 * 압축해 스크롤 다섯 개와 10.5px 글자를 만들었다. 둘 다 같은 실수였다 — 화면에
 * 있는 것들의 **무게가 같았다.** 지금은 무게를 나눈다: 판단은 화면에, 근거는 한 번
 * 클릭 뒤에. 접히는 것은 상세뿐이고 경고(참조 데이터 뒤처짐 등)는 접지 않는다.
 */
export function RiskView(ctx: ViewContext) {
  const {
    twin,
    hardBlocks,
    locked,
    overallScore,
    abstainedAxes,
    riskDelta,
    reassessments,
    selectReassessment,
    reassessDetail,
    latestReassessment,
  } = ctx;

  const assessment = reassessDetail?.assessment ?? null;

  /*
    "재평가 전 진단"의 기준은 **최신 재평가**다. 드로어에서 고른 재평가를 따라가게
    하려다 말았는데, 드로어를 닫으면 ?ra= 가 지워져 선택이 남지 않기 때문이다 —
    화면에 보이지도 않는 기준을 따라가는 것처럼 굴면 그게 더 나쁜 거짓말이다.
    이력이 없거나 못 읽었으면 reference 가 null 이고 토글 자체가 그려지지 않는다.
  */
  const reference = latestReassessment
    ? {
        id: latestReassessment.reassessmentId,
        title: latestReassessment.eventTitle,
        triggeredAt: latestReassessment.triggeredAt,
      }
    : null;

  return (
    <div className="risk-page">
      {locked ? (
        <section className="card hardblock blocked">
          <ShieldAlert size={18} />
          <strong>하드 블록 {hardBlocks.length}건</strong>
          <span>
            {hardBlocks.map((b) => `${b.message} (확인 주체 ${b.escalateTo})`).join(" · ")}
          </span>
        </section>
      ) : (
        <section className="card hardblock">
          <ShieldCheck size={18} />
          <strong>하드 블록 없음</strong>
          <span>
            제재·수출금지·KYC 미충족 항목이 발견되지 않았습니다.
            {twin.risk?.computedAt
              ? ` 기준시점 ${twin.risk.computedAt.slice(0, 16).replace("T", " ")}.`
              : ""}
          </span>
        </section>
      )}

      <RiskSummaryBar
        overallScore={overallScore}
        overallWord={ctx.overallWord}
        overallTone={ctx.overallTone}
        assessedAxes={twin.risk?.assessedAxes ?? null}
        abstainedAxes={abstainedAxes.length}
        riskDelta={riskDelta}
        latest={latestReassessment}
        historyCount={reassessments.kind === "read" ? reassessments.items.length : null}
        historyError={reassessments.kind === "failed" ? reassessments.reason : null}
        historyLoading={reassessments.kind === "loading"}
        contextVar={assessment?.risk.var}
        contextThresholdProbability={assessment?.risk.thresholdProbability}
        tailLabel={
          assessment
            ? assessment.risk.tail === "lower_receipt"
              ? "결제일 순수취 하단위험"
              : "결제일 순지급 상단위험"
            : null
        }
        /*
          이력을 못 읽었을 때도 문을 열어준다 — 그 안에서 "불러오지 못했습니다"를
          말한다. 버튼을 숨기면 실패가 "이력 없음"으로 보인다.
        */
        onOpenNarrative={() =>
          selectReassessment(latestReassessment?.reassessmentId ?? null)
        }
      />

      {/* key: 기준 재평가가 바뀌면 표를 새로 만든다 — "재평가 전" 모드와 그때
          읽어둔 스냅샷이 옛 기준에 붙어 남아 있으면 안 된다 */}
      <AxisTable
        key={reference?.id ?? "no-reassessment"}
        twin={twin}
        axes={ctx.axes}
        abstainedAxes={abstainedAxes}
        overallScore={overallScore}
        topContributors={ctx.topContributors}
        dealId={twin.identity.dealId}
        reference={reference}
      />

      <BasisChips
        twin={twin}
        deal={ctx.deal}
        country={ctx.country}
        countryAxis={ctx.countryAxis}
        fx={ctx.fx}
        abstainedAxes={abstainedAxes}
        dataConfidence={ctx.dataConfidence}
      />

      {/* 열림/닫힘은 URL(?ra=)이 정본이다 — 공유 링크와 배너 [보러가기]가 그대로 동작한다 */}
      <ReassessDrawer
        reassessments={reassessments}
        scoreTrack={ctx.scoreTrack}
        selectedReassessmentId={ctx.selectedReassessmentId}
        reassessOpen={ctx.reassessOpen}
        selectReassessment={selectReassessment}
        reassessDetail={reassessDetail}
        reassessDetailLoading={ctx.reassessDetailLoading}
        reassessDetailError={ctx.reassessDetailError}
      />
    </div>
  );
}
