"use client";

import type { FormEvent } from "react";
import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";

import { EvidenceProvider } from "../components/EvidenceDrawer";
import { Modal } from "../components/Modal";
import { ReassessBanner } from "../components/ReassessBanner";
import { AnalysisChat } from "./AnalysisChat";
import { DealPicker } from "./DealPicker";
import { useReassessments } from "./risk/useReassessments";
import { DocumentsView } from "./views/DocumentsView";
import { FinanceView } from "./views/FinanceView";
import { HedgeView } from "./views/HedgeView";
import { RiskView } from "./views/RiskView";
import { SignalsView } from "./views/SignalsView";
import { SummaryView } from "./views/SummaryView";
import type { RiskDelta, SubView, ViewContext } from "./types";
import type { EvidenceEntry } from "@/lib/evidence/types";
import type { DealTwin, FinanceCandidate } from "@/lib/models/deal-twin";
import type { FxChartData } from "@/lib/fx/chart";
import type { RiskSnapshotPoint } from "@/lib/risk/snapshots";
import type { ReassessmentSummary } from "@/lib/tradegraph/types";
import type { CountryProfile } from "@/lib/view/country-profile";
import { amountLabel, dealView, riskAxisView, type DealView } from "@/lib/view/deal-view";
import type { TimelineEntry } from "@/lib/timeline/build";

const SUBTABS: { id: SubView; label: string }[] = [
  { id: "summary", label: "거래 요약" },
  { id: "risk", label: "리스크 진단" },
  { id: "hedge", label: "환헤지 랩" },
  { id: "finance", label: "금융 추천" },
  { id: "documents", label: "서류 점검" },
  // 시장 신호는 거래 단위다. 6구획 카드의 근거 링크가 EvidenceProvider 를 타므로
  // 전역 `/market` 이 아니라 거래가 이미 선택된 여기에 있어야 뜻이 통한다.
  // `/market` 은 전 거래 다이제스트, 여기는 이 거래에 걸린 신호 — 서로를 대체하지 않는다.
  { id: "signals", label: "시장 신호" },
];

const SUBVIEW_IDS = new Set<string>(SUBTABS.map((t) => t.id));

/**
 * 상담 희망일 기본값 — 이틀 뒤, 주말이면 다음 월요일.
 *
 * 상수 날짜를 두면 그날이 지나는 순간 폼이 과거를 기본값으로 제안한다.
 * 모달은 사용자가 열 때만 렌더되므로(클라이언트) 서버 렌더와 어긋날 일이 없다.
 */
function defaultConsultDate(): string {
  const d = new Date();
  d.setDate(d.getDate() + 2);
  if (d.getDay() === 6) d.setDate(d.getDate() + 2); // 토 → 월
  if (d.getDay() === 0) d.setDate(d.getDate() + 1); // 일 → 월
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export default function AnalysisApp({
  fx,
  evidence,
  candidates,
  twin,
  country,
  riskDelta,
  initialReassessments,
  scoreTrack,
}: {
  fx: FxChartData;
  evidence: EvidenceEntry[];
  candidates: FinanceCandidate[];
  /** 이 화면이 그리는 단 하나의 사실. 서버에서 DB 로부터 읽어 넘긴다. */
  twin: DealTwin;
  /** 적재된 국가 참조 데이터. 없으면 카드가 "미수록"으로 표시된다 */
  country: CountryProfile | null;
  /** 직전 재계산 대비 위험 변화. null 이면 비교할 이력이 없다는 뜻이다 */
  riskDelta?: RiskDelta | null;
  /** 서버에서 읽은 초기 재평가 목록. null 이면 읽지 못했다는 뜻이다. */
  initialReassessments: ReassessmentSummary[] | null;
  /** 규칙 7축 점수 궤적 */
  scoreTrack: RiskSnapshotPoint[];
}) {
  return (
    <EvidenceProvider initial={evidence}>
      <Analysis
        fx={fx}
        candidates={candidates}
        twin={twin}
        country={country}
        riskDelta={riskDelta}
        initialReassessments={initialReassessments}
        scoreTrack={scoreTrack}
      />
    </EvidenceProvider>
  );
}

function Analysis({
  fx,
  candidates,
  twin,
  country,
  riskDelta,
  initialReassessments,
  scoreTrack,
}: {
  fx: FxChartData;
  candidates: FinanceCandidate[];
  twin: DealTwin;
  country: CountryProfile | null;
  riskDelta?: RiskDelta | null;
  initialReassessments: ReassessmentSummary[] | null;
  scoreTrack: RiskSnapshotPoint[];
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [consultOpen, setConsultOpen] = useState(false);
  const [toast, setToast] = useState("");
  const [timeline, setTimeline] = useState<TimelineEntry[]>([]);

  // 서브탭은 URL 이 정본이다 — 새로고침·뒤로가기가 화면을 잃지 않는다
  const viewParam = searchParams.get("view");
  const activeView: SubView =
    viewParam && SUBVIEW_IDS.has(viewParam) ? (viewParam as SubView) : "summary";

  // 선택한 재평가도 URL 이 정본이다. 배너 [보러가기]와 공유 링크가 그대로 동작한다.
  const raParam = searchParams.get("ra");
  const reassess = useReassessments(twin.identity.dealId, initialReassessments, {
    selectedId: raParam,
    onSelect: (id) => {
      const query = new URLSearchParams(searchParams.toString());
      query.set("view", "risk");
      if (id) query.set("ra", id);
      else query.delete("ra");
      router.push(`/analysis/${twin.identity.dealId}?${query.toString()}`, { scroll: false });
    },
  });

  // 기한은 서버에서 파생한다. 문서 점검이 twin 을 갱신하면 updatedAt 이 바뀌고
  // (DocumentGuard → router.refresh) 이 훅이 다시 돌아 그 문서의 날짜로 재계산된다.
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const response = await fetch(
          `/api/timeline?dealId=${encodeURIComponent(twin.identity.dealId)}`,
        );
        if (!response.ok) return;
        const data = (await response.json()) as {
          items: TimelineEntry[];
          omitted: { reason: string }[];
        };
        if (cancelled) return;
        setTimeline(data.items);
      } catch {
        // 기한을 못 가져오면 빈 목록 — 지어낸 날짜를 보여주지 않는다
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [twin.identity.dealId, twin.governance.updatedAt]);

  /**
   * 서브탭 배지는 화면과 같은 숫자여야 한다.
   * 문서를 아직 점검하지 않았으면 숫자를 지어내지 않고 배지를 띄우지 않는다.
   */
  const discrepancies = twin.discrepancies ?? [];
  const severityCount = (level: string) =>
    discrepancies.filter((d) => d.severity === level).length;
  const issueCount = (twin.documents ?? []).length > 0 ? discrepancies.length : null;
  const topIssue =
    discrepancies.find((d) => d.severity === "critical") ?? discrepancies[0] ?? null;

  // 화면의 거래 값은 전부 twin 파생이다. 자연헤지는 twin.cashflows 의 반대방향 흐름에서 온다.
  const deal: DealView = dealView(twin);

  const axes = (twin.risk?.axes ?? []).map(riskAxisView);
  const abstainedAxes = axes.filter((a) => a.abstained);
  const countryAxis = axes.find((a) => a.key === "country") ?? null;
  /** 판정된 축의 신뢰도 평균. 보류 축은 분모에서 뺀다 */
  const dataConfidence = (() => {
    const assessed = axes.filter((a) => !a.abstained);
    if (assessed.length === 0) return null;
    return Math.round(
      (assessed.reduce((sum, a) => sum + a.confidence, 0) / assessed.length) * 100,
    );
  })();
  const overallScore = twin.risk?.overallScore ?? null;
  const overallWord =
    overallScore === null
      ? "판정 보류"
      : overallScore >= 65
        ? "높음"
        : overallScore >= 45
          ? "주의"
          : "낮음";
  const overallTone =
    overallScore === null ? "" : overallScore >= 65 ? "danger" : overallScore >= 45 ? "caution" : "ok";

  // 하드블록은 점수에 섞지 않는다. 있으면 상품 추천을 물리적으로 잠근다 (spec §3-2).
  const hardBlocks = twin.risk?.hardBlocks ?? [];
  const locked = hardBlocks.length > 0;

  // 점수를 가장 많이 올린 요인 상위 3개 — 총점만 보여주는 게이지는 근거가 없다
  const topContributors = (twin.risk?.axes ?? [])
    .filter((a) => !a.abstained)
    .flatMap((a) => a.topFactors.filter((f) => f.direction === "increase"))
    .sort((x, y) => y.contribution - x.contribution)
    .slice(0, 3)
    .map((f) => f.name);

  function navigate(view: SubView) {
    router.push(`/analysis/${twin.identity.dealId}?view=${view}`, { scroll: false });
    // 스크롤 컨테이너는 문서 자체다 — main#main-content 는 overflow 를 갖지 않아
    // 거기에 scrollTo 를 걸면 아무 일도 일어나지 않는다
    window.setTimeout(() => window.scrollTo({ top: 0, behavior: "smooth" }), 0);
  }

  function showToast(message: string) {
    setToast(message);
    window.setTimeout(() => setToast(""), 3200);
  }

  function requestConsult(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setConsultOpen(false);
    showToast("상담 요청이 데모 접수되었습니다. 실제 전송은 KB 상담 API 연동 후 활성화됩니다.");
  }

  const ctx: ViewContext = {
    twin,
    deal,
    country,
    candidates,
    fx,
    riskDelta: riskDelta ?? null,

    axes,
    abstainedAxes,
    countryAxis,
    dataConfidence,
    overallScore,
    overallWord,
    overallTone,
    hardBlocks,
    locked,
    topContributors,

    discrepancies,
    issueCount,
    severityCount,
    topIssue,

    timeline,

    reassessments: reassess.list,
    scoreTrack,
    selectedReassessmentId: reassess.selectedId,
    reassessOpen: raParam !== null,
    selectReassessment: reassess.select,
    reassessDetail: reassess.detail,
    reassessDetailLoading: reassess.detailLoading,
    reassessDetailError: reassess.detailError,
    latestReassessment:
      reassess.list.kind === "read" ? reassess.list.items[0] ?? null : null,

    navigate,
    showToast,
    openConsult: () => setConsultOpen(true),
  };

  return (
    <div className="stack">
      <ReassessBanner
        latest={reassess.list.kind === "read" ? reassess.list.items[0] ?? null : null}
        /*
          리스크 탭에서는 배너를 띄우지 않는다. 그 탭의 요약 바 세 번째 칸이
          같은 재평가를 같은 문장으로 상시 표시하고 [사건 서사 자세히] 버튼까지
          갖고 있다 — 배너를 겹쳐 띄우면 같은 말을 두 번 하면서 정작 7축 표를
          화면 밖으로 밀어낸다.
        */
        selectedId={activeView === "risk" ? reassess.selectedId : null}
        onOpen={(id) => reassess.select(id)}
      />

      <div className="analysis-head">
        <DealPicker current={twin} />
        <span className="deal-meta">
          {deal.id} · {amountLabel(deal.currency, deal.amount)} · {deal.paymentMethod} · 결제{" "}
          {deal.paymentDate.replaceAll(".", "-")}
        </span>
      </div>

      <div className="subtabs" role="tablist" aria-label="분석 화면">
        {SUBTABS.map((tab) => (
          <button
            key={tab.id}
            role="tab"
            aria-selected={activeView === tab.id}
            className={activeView === tab.id ? "active" : ""}
            onClick={() => navigate(tab.id)}
            data-testid={`subtab-${tab.id}`}
          >
            <span>{tab.label}</span>
            {/* 배지 숫자는 화면의 실제 건수와 같다 */}
            {tab.id === "documents" && issueCount ? (
              <em className="count">{issueCount}</em>
            ) : null}
          </button>
        ))}
      </div>

      {/* 본문은 이제 한 열을 다 쓴다. 챗은 우하단 버튼으로 열리는 fixed 오버레이라
          여기 흐름에 끼지 않는다 — 열고 닫아도 본문 폭이 흔들리지 않는다. */}
      {activeView === "summary" ? <SummaryView {...ctx} /> : null}
      {activeView === "risk" ? <RiskView {...ctx} /> : null}
      {activeView === "hedge" ? <HedgeView {...ctx} /> : null}
      {activeView === "finance" ? <FinanceView {...ctx} /> : null}
      {activeView === "documents" ? <DocumentsView {...ctx} /> : null}
      {activeView === "signals" ? <SignalsView {...ctx} /> : null}

      <AnalysisChat twin={twin} overallScore={overallScore} />

      {consultOpen ? (
        <Modal
          title="KB 외환·무역금융 상담 예약"
          description="거래 요약과 분석 근거가 담당자에게 함께 전달됩니다."
          onClose={() => setConsultOpen(false)}
          width="narrow"
        >
          <form onSubmit={requestConsult}>
            <div className="modal-body">
              <div className="consult-summary">
                <span className="avatar">김</span>
                <div>
                  <strong>김하늘 · 케이뷰티랩</strong>
                  <span>
                    {deal.id} · {amountLabel(deal.currency, deal.amount)} · {deal.paymentMethod}
                  </span>
                </div>
              </div>

              <label className="field" style={{ marginTop: 18 }}>
                <span>상담 주제</span>
                <select defaultValue="환헤지·수출금융 통합상담">
                  <option>환헤지·수출금융 통합상담</option>
                  <option>L/C 서류 전문상담</option>
                  <option>수출보험·보증 상담</option>
                </select>
              </label>

              <div className="form-grid">
                <label className="field">
                  <span>희망 날짜</span>
                  {/* 고정 날짜는 반드시 지난 날짜가 된다. 여는 시점에 계산한다. */}
                  <input type="date" defaultValue={defaultConsultDate()} required />
                </label>
                <label className="field">
                  <span>희망 시간</span>
                  <select defaultValue="10:30">
                    <option>09:30</option>
                    <option>10:30</option>
                    <option>14:00</option>
                    <option>16:00</option>
                  </select>
                </label>
              </div>

              <label className="consent-check">
                <input type="checkbox" defaultChecked required />
                <span>
                  거래 요약·분석 근거·준비서류를 상담 담당자에게 전달하는 데 동의합니다.
                </span>
              </label>
              {/* 되돌릴 수 없는 행동에는 의도적인 마찰을 남긴다 */}
              <p className="friction-note">
                <i className="dot caution" />
                전송 후에는 취소할 수 없습니다. 전달 항목을 확인하세요.
              </p>
            </div>

            <div className="modal-actions">
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setConsultOpen(false)}
              >
                취소
              </button>
              <button type="submit" className="btn-primary">
                상담 요청 보내기
              </button>
            </div>
          </form>
        </Modal>
      ) : null}

      {toast ? (
        <div className="toast" role="status">
          {toast}
        </div>
      ) : null}
    </div>
  );
}
