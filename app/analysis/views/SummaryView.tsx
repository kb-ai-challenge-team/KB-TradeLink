"use client";

import { ChevronRight } from "lucide-react";
import { useRouter } from "next/navigation";

import { Cite } from "../../components/EvidenceDrawer";
import { DeltaBadge } from "../../components/DeltaBadge";
import { FxChart, FxQuote, FxSource } from "../../components/FxChart";
import { MarketStatus } from "../../components/MarketStatus";
import { RationaleCard } from "../../components/RationaleCard";
import { scoreTone, usd } from "../format";
import type { ViewContext } from "../types";

/**
 * 자금 공백 = 선적일 → 결제예정일 사이의 일수.
 *
 * 두 날짜 모두 twin 에서 온다(dealView). 하나라도 없으면 계산하지 않는다 —
 * 이전 화면은 여기에 "40일"이라는 상수를 찍었고, 어느 거래를 열어도 40일이었다.
 * 결제일이 선적일보다 앞서면(입력 오류·사전송금) 공백이라는 개념이 성립하지
 * 않으므로 그때도 계산하지 않는다.
 */
function fundingGap(shipDate: string, paymentDate: string): number | null {
  const toTime = (value: string) => Date.parse(`${value.replaceAll(".", "-")}T00:00:00Z`);
  const ship = toTime(shipDate);
  const pay = toTime(paymentDate);
  if (!Number.isFinite(ship) || !Number.isFinite(pay)) return null;
  const days = Math.round((pay - ship) / 86_400_000);
  return days >= 0 ? days : null;
}

/** 거래 요약 — AI분석 탭의 첫 서브탭 */
export function SummaryView(ctx: ViewContext) {
  const {
    twin,
    deal,
    fx,
    riskDelta,
    axes,
    hardBlocks,
    locked,
    overallScore,
    overallWord,
    overallTone,
    issueCount,
    severityCount,
    topIssue,
    timeline,
    navigate,
    showToast,
  } = ctx;
  const router = useRouter();

  const { grossExposure, netExposure } = deal.exposure;
  const exposureShare = Math.round(deal.exposure.ratio * 100);
  const fundingGapDays = fundingGap(deal.shipDate, deal.paymentDate);

  return (
    <div className="stack">
      {/* 첫 화면은 질문 하나에 답한다: 얼마가 노출됐고, 무엇부터 하나 */}
      <section className="lead-row" aria-label="거래 핵심">
        <div>
          <span className="lead-label">자연헤지 후 순노출</span>
          <strong className="lead-figure">
            {usd(netExposure)}
            <Cite ids={["FX-SPOT"]} label="순노출 산출 근거 보기">
              <span />
            </Cite>
          </strong>
          <p className="lead-sub">
            총 계약금액 {usd(grossExposure)} 중 {exposureShare}% · {deal.currency} ·{" "}
            {deal.paymentMethod}
          </p>
        </div>
        <div className="lead-risk">
          <span className="lead-risk-label">종합 위험</span>
          <span className="lead-risk-score">
            {overallScore === null ? "—" : Math.round(overallScore)}
          </span>
          <span className={`lead-risk-word ${overallTone}`}>{overallWord}</span>
          <div
            className="meter"
            role="img"
            aria-label={`종합 위험 ${overallScore === null ? "판정 보류" : Math.round(overallScore)} · ${overallWord}`}
          >
            <i className={overallTone} style={{ width: `${overallScore ?? 0}%` }} />
          </div>
        </div>
      </section>

      {/* 권고 배너는 하나만. 여러 개를 쌓으면 우선순위가 사라진다 */}
      {topIssue ? (
        <section className="card next-card">
          <div>
            <span className="lead-label">가장 먼저 할 일</span>
            <h2>{topIssue.title}</h2>
            <p>{topIssue.suggestedFix}</p>
          </div>
          <div className="actions">
            <button className="btn-primary" onClick={() => navigate("documents")}>
              서류 점검 열기
            </button>
            <button className="btn-ghost" onClick={() => showToast("다음 접속 시 다시 안내합니다.")}>
              나중에
            </button>
          </div>
        </section>
      ) : deal.missing.length > 0 ? (
        <section className="card next-card">
          <div>
            <span className="lead-label">가장 먼저 할 일</span>
            <h2>{deal.missing.join(" · ")} 정보가 비어 있습니다</h2>
            <p>문서를 올리면 이 항목이 채워지고 보류된 위험 축이 판정으로 바뀝니다.</p>
          </div>
          <div className="actions">
            <button className="btn-primary" onClick={() => navigate("documents")}>
              서류 올리기
            </button>
          </div>
        </section>
      ) : null}

      {/*
        "90일 원화 수취 범위 2.25억~2.39억" 카드는 지웠다.
        어느 거래를 열어도 같은 두 숫자가 나오는 상수였고, ctx 로는 정직하게 만들 수
        없다: fx 는 USD/KRW 한 쌍인데 거래 통화는 그 통화가 아닐 수 있고, 예측 구간의
        지평(fx.horizonDays)은 이 거래의 결제예정일과 아무 관계가 없다. 순노출에 환율
        분위수를 곱해 만들면 그건 파생이 아니라 새 계산을 지어낸 것이다. 이 값의 정직한
        판은 환헤지 랩에 이미 있다 — 거기서는 이 거래의 결제일로 시뮬레이션을 돌린다.
      */}
      <section className="stat-row" aria-label="보조 지표">
        <article className="card">
          <span className="stat-label">예상 자금 공백</span>
          <strong className="stat-value">
            {fundingGapDays === null ? "—" : `${fundingGapDays}일`}
          </strong>
          <small className="stat-note">
            {fundingGapDays === null
              ? "선적예정일과 결제예정일이 모두 있어야 계산합니다"
              : `선적 ${deal.shipDate} → 결제 ${deal.paymentDate}`}
          </small>
        </article>
        <article className="card">
          <span className="stat-label">서류 점검 이슈</span>
          <strong className="stat-value">{issueCount === null ? "—" : `${issueCount}건`}</strong>
          <small className="stat-note">
            {issueCount === null
              ? "서류 점검을 실행하면 표시됩니다"
              : `Critical ${severityCount("critical")} · High ${severityCount("high")} · Medium ${severityCount("medium")}`}
          </small>
        </article>
      </section>

      {/*
        해설은 숫자 카드 **뒤에** 온다. 앞에 두면 사람이 판정보다 해설을 먼저 읽고,
        그 순간 이 화면은 규칙이 아니라 모델이 판정한 화면이 된다.
      */}
      <RationaleCard rationale={twin.rationale} />

      <section className="split-2">
        <article className="card">
          <div className="card-head">
            <h3>거래 리스크</h3>
            <button className="btn-ghost btn-sm" onClick={() => navigate("risk")}>
              전체 진단 <ChevronRight size={14} />
            </button>
          </div>
          <div className="risk-table">
            {axes.map((risk) => (
              <div className="risk-row" key={risk.key}>
                <span>
                  {risk.name}
                  {/* 값이 없거나 어느 한쪽이 보류였으면 배지 자체가 렌더되지 않는다 */}
                  <DeltaBadge
                    delta={riskDelta?.byAxis?.[risk.key] ?? null}
                    previousAt={riskDelta?.previousAt}
                  />
                </span>
                <div className="track">
                  <i className={scoreTone(risk.score)} style={{ width: `${risk.score ?? 0}%` }} />
                </div>
                {/* 보류 축에 0 을 쓰면 '위험 없음'으로 읽힌다 */}
                <span className="risk-value">{risk.abstained ? "—" : risk.score}</span>
              </div>
            ))}
            {axes.length === 0 ? (
              <p className="foot-note" style={{ padding: "16px 0" }}>
                아직 위험 분석이 실행되지 않았습니다.
              </p>
            ) : null}
          </div>
          {/*
            이 줄은 예전에 조건 없이 "하드 블록 없음"이라고 말했다. 하드블록이 잡힌
            거래에서도 그렇게 말했고, 같은 화면의 리스크 진단은 "하드 블록 2건",
            금융 추천은 잠긴 상품 목록을 보여줬다. 첫 서브탭이 안전을 단정하면
            나머지 탭을 열지 않은 사람에게는 그게 결론이 된다.
            판정 자체가 없을 때(위험 분석 미실행) "없음"이라고 말하지 않는 것도 같은 이유다.
          */}
          <p className="card-foot">
            {locked ? (
              <>
                <span className="pill danger">하드 블록 {hardBlocks.length}건</span> 제재·수출금지·KYC
                항목이 잡혀 금융 상품 추천이 잠겨 있습니다. 리스크 진단에서 확인 주체를
                확인하세요.
              </>
            ) : twin.risk ? (
              <>
                <span className="pill ok">하드 블록 없음</span> 제재·수출금지·KYC 미충족 항목이
                발견되지 않았습니다
                {twin.risk.computedAt ? ` (기준시점 ${twin.risk.computedAt.slice(0, 10)})` : ""}.
              </>
            ) : (
              <>
                <span className="pill caution">판정 보류</span> 위험 분석이 아직 실행되지 않아 하드
                블록 여부를 판정하지 않았습니다.
              </>
            )}
          </p>
        </article>

        <article className="card">
          <div className="card-head">
            <h3>USD/KRW {fx.horizonDays}일 범위</h3>
          </div>
          <FxQuote data={fx} />
          <FxChart data={fx} />
          <FxSource data={fx} />
          <MarketStatus />
        </article>
      </section>

      <section className="card">
        <div className="card-head">
          <h3>다가오는 일정</h3>
          <button className="btn-ghost btn-sm" onClick={() => router.push("/schedule")}>
            전체 일정 <ChevronRight size={14} />
          </button>
        </div>
        <div className="sched-list">
          {timeline.slice(0, 3).map((event) => (
            <div className="sched-row" key={event.itemId}>
              <div className={`sched-date ${event.daysRemaining <= 3 ? "near" : ""}`}>
                <strong>{event.dateLabel}</strong>
                <span>{event.dDayLabel}</span>
              </div>
              <div className="sched-body">
                <strong>{event.title}</strong>
                <p>{event.detail}</p>
              </div>
              <span className="owner-chip">{event.ownerChannel}</span>
            </div>
          ))}
          {timeline.length === 0 ? (
            <p className="sched-row foot-note">문서에서 확인된 기한이 아직 없습니다.</p>
          ) : null}
        </div>
      </section>
    </div>
  );
}
