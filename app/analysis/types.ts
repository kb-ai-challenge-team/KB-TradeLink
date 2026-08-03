import type { DealTwin, FinanceCandidate } from "@/lib/models/deal-twin";
import type { FxChartData } from "@/lib/fx/chart";
import type { CountryProfile } from "@/lib/view/country-profile";
import type { DealView, RiskAxisView } from "@/lib/view/deal-view";
import type { TimelineEntry } from "@/lib/timeline/build";
import type { RiskSnapshotPoint } from "@/lib/risk/snapshots";
import type { DealReassessment, ReassessmentSummary } from "@/lib/tradegraph/types";
import type { ListState } from "./risk/useReassessments";

/** AI분석 탭의 서브탭. URL 의 ?view= 값과 1:1 이다. */
export type SubView = "summary" | "risk" | "hedge" | "finance" | "documents" | "signals";

export interface RiskDelta {
  previousAt: string | null;
  overall: number | null;
  byAxis: Record<string, number | null>;
}

/**
 * 뷰가 공유하는 값 전부.
 *
 * 파일을 쪼갤 때 가장 위험한 것은 "이 뷰가 무엇에 의존하는지" 를 잃는 것이다.
 * 여기에 없는 값을 뷰가 쓰기 시작하면 그 순간 경계가 무너진 것이다.
 */
export interface ViewContext {
  twin: DealTwin;
  deal: DealView;
  country: CountryProfile | null;
  candidates: FinanceCandidate[];
  fx: FxChartData;
  riskDelta: RiskDelta | null;

  axes: RiskAxisView[];
  abstainedAxes: RiskAxisView[];
  countryAxis: RiskAxisView | null;
  dataConfidence: number | null;
  overallScore: number | null;
  overallWord: string;
  overallTone: string;
  hardBlocks: NonNullable<DealTwin["risk"]>["hardBlocks"];
  locked: boolean;
  topContributors: string[];

  discrepancies: NonNullable<DealTwin["discrepancies"]>;
  issueCount: number | null;
  severityCount: (level: string) => number;
  topIssue: NonNullable<DealTwin["discrepancies"]>[number] | null;

  /** 이 거래의 다가오는 기한 (거래 요약 카드용) */
  timeline: TimelineEntry[];

  /** 재평가 이력. 훅은 AnalysisApp 이 한 번만 부르고 결과를 여기로 내려보낸다. */
  reassessments: ListState;
  scoreTrack: RiskSnapshotPoint[];
  selectedReassessmentId: string | null;
  /**
   * 사건 서사 패널이 열려 있는가 = URL 에 ?ra= 가 있는가.
   *
   * selectedReassessmentId 로는 이걸 알 수 없다 — 그 값은 URL 이 가리키는 id 가
   * 목록에 없으면 최신 재평가로 떨어지므로(useReassessments) 이력이 하나라도
   * 있으면 언제나 non-null 이다. 그것을 "열림"으로 읽으면 패널이 늘 열려 있다.
   */
  reassessOpen: boolean;
  selectReassessment: (id: string | null) => void;
  reassessDetail: DealReassessment | null;
  reassessDetailLoading: boolean;
  reassessDetailError: string;
  latestReassessment: ReassessmentSummary | null;

  navigate: (view: SubView) => void;
  showToast: (message: string) => void;
  openConsult: () => void;
  // 근거 드로어는 넘기지 않는다 — 필요한 뷰는 EvidenceProvider 아래에서
  // useEvidence() 를 직접 부른다 (RiskView·FinanceView 주석 참조).
}
