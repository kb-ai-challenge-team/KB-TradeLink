"use client";

import {
  AlertTriangle,
  Check,
  ChevronRight,
  Minus,
  Plus,
  ShieldAlert,
  Sparkles,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";

import { AgentProgress, useAgentRun } from "../components/AgentProgress";
import type { DealListRow } from "@/lib/deal/repository";
import { STATE_LABEL } from "@/lib/deal/state-labels";
import { amountLabel } from "@/lib/view/deal-view";

/**
 * 각 분석 단계가 실제로 무엇을 보는지.
 *
 * `RECOMPUTE_STEPS` 의 한 줄 설명보다 길게 쓴다 — 분석은 수십 초가 걸리고, 그동안
 * 화면에 읽을 것이 진행바뿐이면 기다림이 그대로 공백이 된다.
 *
 * 다만 **여기 적힌 것은 전부 그 단계가 실제로 하는 일이다** (lib/deal/recompute.ts).
 * 기다림을 채우려고 하지 않는 일을 적으면, 그건 진행바를 가짜로 만드는 것과 같다.
 */
const STEP_BRIEF: Record<string, { headline: string; sources: string[] }> = {
  freshness: {
    headline:
      "판정에 쓸 참조 데이터가 지금도 최신 판본인지 상류에 직접 물어봅니다. 뒤처진 사본으로 심사했다면 그 사실을 결과에 함께 남깁니다.",
    sources: [
      "OFAC 배포 서버 — 제재명단 발행일·수록 건수",
      "한국은행 ECOS — 최신 영업일 고시 환율",
      "적재된 국가등급·위험지수의 기준일 경과",
    ],
  },
  exposure: {
    headline: "결제일별로 들어오는 돈과 나가는 돈을 상계해 실제로 환위험에 노출된 금액을 남깁니다.",
    sources: ["거래 현금흐름", "같은 통화의 반대방향 지급(자연헤지 상계)"],
  },
  "risk:fx": {
    headline:
      "만기까지 환율이 얼마나 흔들렸는지와, 그 흔들림에 실제로 노출된 금액을 함께 읽습니다.",
    sources: ["환율 시계열 EWMA 변동성", "순노출 금액", "결제일까지 잔여일수"],
  },
  "risk:country": {
    headline: "상대국의 국가신용등급과 그 등급대의 이행 실적을 읽습니다.",
    sources: ["K-SURE 국가신용등급", "등급 분포상 위치"],
  },
  "risk:counterparty": {
    headline: "상대 기업과 소재국의 신용위험을 읽습니다. 지수가 없는 나라는 보류로 남습니다.",
    sources: ["K-SURE 신용위험지수", "제재명단 퍼지 매칭", "신규 거래처 여부"],
  },
  "risk:settlement": {
    headline: "결제방식이 대금 회수를 얼마나 보장하는지와 만기 길이를 읽습니다.",
    sources: ["결제방식(L/C·OA·D/P·D/A)", "테너 일수"],
  },
  "risk:document": {
    headline: "교차검증에서 남은 불일치가 지급 거절로 이어질 가능성을 읽습니다.",
    sources: ["서류 교차검증 12종 결과", "불일치 심각도"],
  },
  "risk:liquidity": {
    headline: "돈이 나가는 시점과 들어오는 시점의 간극이 운전자금에 주는 압박을 읽습니다.",
    sources: ["현금흐름 유입·유출 일정", "간극 일수"],
  },
  "risk:compliance": {
    headline:
      "제재명단 대조 결과의 무게를 해설합니다. 제재 해당 여부 자체는 규칙이 이미 판정했고 모델이 바꾸지 못합니다.",
    sources: ["OFAC SDN 명단 대조", "고위험 등급 여부", "명단 기준일"],
  },
  "risk:lead": {
    headline:
      "7개 판정을 모아 종합점을 냅니다. 축 하나만 봐서는 보이지 않는 상호작용을 여기서 말합니다.",
    sources: ["축별 판정문 7건", "하드블록 여부"],
  },
  hedge: {
    headline:
      "환율의 방향을 맞히지 않습니다. 과거 수익률을 재표집해 만기 시점 분포를 만들고, 헤지 비율별 최악 구간(CVaR)을 비교합니다.",
    sources: ["일별 환율 시계열", "이동블록 부트스트랩 시뮬레이션", "선물환·옵션 비용 가정"],
  },
  candidates: {
    headline:
      "상품 규칙을 하나씩 적용해 적격 여부를 가립니다. 배제된 상품도 사유와 함께 남깁니다 — '왜 안 되는가'가 추천만큼 중요합니다.",
    sources: ["무역금융·보증·보험 상품 규칙", "위험 판정 결과", "거래 조건(금액·통화·결제방식)"],
  },
  timeline: {
    headline: "거래·보험·금융의 기한을 하나의 일정으로 합치고 남은 일수 순으로 정렬합니다.",
    sources: ["선적·결제 예정일", "신용장 유효기일", "상품별 신청 마감"],
  },
};

/** 하드블록이 걸리면 헤지·후보는 건너뛴다. 그 사실을 화면이 미리 말해 준다. */
const HALT_NOTE = "하드블록이 잡히면 헤지·금융 추천은 실행되지 않고 거래가 중지 상태로 남습니다.";

export function AnalysisLauncher({
  deals,
  preselected,
}: {
  deals: DealListRow[];
  preselected?: string;
}) {
  const router = useRouter();
  const run = useAgentRun();
  const runStart = run.start;

  const [selected, setSelected] = useState(preselected ?? deals[0]?.dealId ?? "");
  /** 분석이 끝난 뒤의 결과 요약 — 워크벤치로 넘어가기 직전에 잠깐 보여준다 */
  const [finished, setFinished] = useState<{ dealId: string; state: string } | null>(null);

  const deal = deals.find((d) => d.dealId === selected) ?? null;
  const running = run.running;

  const start = useCallback(
    async (dealId: string) => {
      setFinished(null);
      try {
        // 계산 경로는 재계산 API 와 완전히 같다. stream=1 은 단계 전이만 더 흘려보낸다.
        const data = await runStart<{ dealId: string; state: string }>(
          `/api/deals/${encodeURIComponent(dealId)}?stream=1`,
          {},
        );
        setFinished({ dealId: data.dealId, state: data.state });
      } catch {
        // 오류 문구는 run.error 가 들고 있다 — 여기서 다시 만들지 않는다
      }
    },
    [runStart],
  );

  /*
   * 분석이 끝나면 워크벤치로 넘긴다.
   *
   * 결과를 1.2초 보여주고 이동한다 — 곧바로 화면을 갈면 방금 무엇이 끝났는지
   * 읽을 틈이 없고, 버튼만 두면 기다린 사람이 한 번 더 클릭해야 한다.
   */
  useEffect(() => {
    if (!finished) return;
    const id = window.setTimeout(() => {
      router.push(`/analysis/${finished.dealId}`);
    }, 1_200);
    return () => window.clearTimeout(id);
  }, [finished, router]);

  if (running || finished || run.error) {
    return (
      <AnalysisRunning
        deal={deal}
        run={run}
        finished={finished}
        onRetry={() => deal && void start(deal.dealId)}
        onBack={() => run.reset()}
      />
    );
  }

  return (
    <div className="stack launcher">
      <header className="launcher-head">
        <div>
          <h1>AI 분석</h1>
          <p>
            등록된 거래를 하나 골라 분석을 시작하세요. 국가신용등급·제재명단·환율 시계열을 실제로
            조회해 위험 7축을 판정하고, 환헤지 시나리오와 금융상품 적격성을 계산합니다.
          </p>
        </div>
        <Link className="btn-ghost" href="/trades?new=1">
          <Plus size={15} /> 새 거래 등록
        </Link>
      </header>

      <div className="launcher-list">
        {deals.map((d) => (
          <button
            key={d.dealId}
            type="button"
            className={`launcher-card${d.dealId === selected ? " selected" : ""}`}
            onClick={() => setSelected(d.dealId)}
            aria-pressed={d.dealId === selected}
            data-testid={`launcher-deal-${d.dealId}`}
          >
            <span className="launcher-card-main">
              <strong>{d.companyName || d.dealId}</strong>
              <span className="sub">
                {d.country || "국가 미입력"} · {d.direction === "export" ? "수출" : "수입"} ·{" "}
                {d.dealId}
              </span>
            </span>
            <span className="launcher-card-amount">{amountLabel(d.currency, d.amount)}</span>
            <span className="launcher-card-state">
              {d.hardBlockCount > 0 ? (
                <span className="pill danger">
                  <ShieldAlert size={12} /> {STATE_LABEL.HALTED}
                </span>
              ) : d.analyzedAt === null ? (
                <span className="pill pending">미분석</span>
              ) : (
                <span className="pill neutral">
                  마지막 분석 {d.analyzedAt.slice(0, 10)}
                </span>
              )}
            </span>
          </button>
        ))}
      </div>

      {deal ? (
        <div className="launcher-start">
          <div>
            <strong>{deal.companyName || deal.dealId}</strong>
            <span className="sub">
              {deal.analyzedAt === null
                ? "아직 분석하지 않은 거래입니다. 위험 7축·환헤지·금융 추천을 처음 계산합니다."
                : `${deal.analyzedAt.slice(0, 10)} 에 분석한 거래입니다. 지금 조건과 최신 시장 데이터로 다시 계산합니다.`}
            </span>
          </div>
          <button
            type="button"
            className="btn-primary btn-lg"
            onClick={() => void start(deal.dealId)}
            data-testid="start-analysis"
          >
            <Sparkles size={16} /> AI 분석 시작
          </button>
        </div>
      ) : null}
    </div>
  );
}

/**
 * 분석이 도는 동안의 화면.
 *
 * 진행률은 **완료된 단계 수 / 전체 단계 수**다 (AgentProgress 와 같은 규칙).
 * 시간 기반 추정으로 바를 채우지 않는다 — 그건 아직 하지 않은 일을 했다고 말하는 것이다.
 * 대신 지금 도는 단계가 무엇을 조회하는지 펼쳐 두어, 기다리는 동안 읽을 것을 만든다.
 */
function AnalysisRunning({
  deal,
  run,
  finished,
  onRetry,
  onBack,
}: {
  deal: DealListRow | null;
  run: ReturnType<typeof useAgentRun>;
  finished: { dealId: string; state: string } | null;
  onRetry: () => void;
  onBack: () => void;
}) {
  const { steps, running, error } = run;
  const active = steps.find((s) => s.status === "running") ?? null;
  const brief = active ? STEP_BRIEF[active.key] : null;
  const halted = finished?.state === "HALTED";

  return (
    <div className="stack launcher">
      <header className="launcher-head">
        <div>
          <h1>{running ? "AI 분석 진행 중" : error ? "분석이 중단되었습니다" : "분석 완료"}</h1>
          <p>
            {deal ? (
              <>
                {deal.companyName || deal.dealId} · {deal.country || "국가 미입력"} ·{" "}
                {amountLabel(deal.currency, deal.amount)} · {deal.dealId}
              </>
            ) : (
              "거래 정보를 불러오지 못했습니다."
            )}
          </p>
        </div>
      </header>

      <AgentProgress
        run={run}
        title="위험 7축·환헤지·금융 추천을 계산하는 중"
        description="각 단계는 실제 조회·계산이 끝난 시점에 완료로 바뀝니다."
      />

      {/* 지금 도는 단계가 실제로 보는 것 — 단계가 넘어가면 내용도 함께 바뀐다 */}
      {running && brief ? (
        <section className="card card-pad step-brief" aria-live="polite">
          <strong>{active?.label}</strong>
          <p>{brief.headline}</p>
          <ul>
            {brief.sources.map((source) => (
              <li key={source}>
                <ChevronRight size={12} /> {source}
              </li>
            ))}
          </ul>
          {active?.key.startsWith("risk:") ? <p className="foot-note">{HALT_NOTE}</p> : null}
        </section>
      ) : null}

      {finished ? (
        <section className={`card card-pad launcher-done${halted ? " halted" : ""}`}>
          <strong>
            {halted ? <AlertTriangle size={15} /> : <Check size={15} />}
            {halted
              ? "하드블록이 잡혀 거래가 중지 상태입니다"
              : "분석이 끝났습니다 — 결과를 여는 중"}
          </strong>
          <p>
            {halted
              ? "헤지·금융 추천은 실행되지 않았습니다. 리스크 진단에서 막힌 사유를 확인하세요."
              : "위험 판정·환헤지·금융 추천이 갱신되었습니다."}
          </p>
          <Link className="btn-primary btn-sm" href={`/analysis/${finished.dealId}`}>
            결과 열기
          </Link>
        </section>
      ) : null}

      {error ? (
        <div className="launcher-actions">
          <button type="button" className="btn-primary" onClick={onRetry} disabled={!deal}>
            다시 시도
          </button>
          <button type="button" className="btn-ghost" onClick={onBack}>
            <Minus size={14} /> 거래 다시 고르기
          </button>
        </div>
      ) : null}
    </div>
  );
}
