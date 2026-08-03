/**
 * 상품 추천 파이프라인 공통 타입.
 *
 * 적격성은 스크리너(lib/screening)가 원문 근거로 3진 판정하고, 순위는 리드
 * 심사역(lead.ts)이 시뮬레이션 수치(lib/sim)로 매긴다. 하드블록만 결정적으로
 * 남는다 — orchestrator.ts §① 참고.
 */
import type { ScreenedConstraint } from "@/lib/screening/types";
import type { SimOutcome } from "@/lib/sim/types";

/**
 * 리드가 기여를 설명할 때 쓸 수 있는 고정 어휘.
 *
 * 자유 문자열을 허용하면 화면이 렌더링할 축이 실행마다 바뀐다 — 화면은 이 6개를
 * 고정된 열로 그린다. 새 축이 필요하면 여기부터 늘린다.
 */
export const CONTRIBUTION_AXES = [
  "risk_reduction",
  "funding_gap",
  "cost",
  "speed",
  "document_readiness",
  "stage_fit",
] as const;
export type ContributionAxis = (typeof CONTRIBUTION_AXES)[number];

export interface Contribution {
  axis: ContributionAxis;
  /** 0~1 — 이 축이 종합 순위에 기여한 비중 */
  weight: number;
  why: string;
  /** 근거 key — 입력 후보 key(=productId) 를 그대로 인용한다 */
  citeKey: string;
}

export interface ProductRecommendation {
  productId: string;
  productName: string;
  provider: string;
  category: string;
  stage: string;
  sourceUrl: string | null;
  verdict: "eligible" | "excluded" | "abstain";
  /** eligible 만 순위를 갖는다. 리드가 근거를 못 찾은 eligible 상품은 null 로 남는다 */
  rank: number | null;
  constraints: ScreenedConstraint[];
  exclusionReason: string | null;
  abstainReason: string | null;
  contributions: Contribution[];
  recommendation: string;
  sim: SimOutcome | null;
  isIllustrative: boolean;
  finalAuthority: string;
  notes: string[];
}

export interface RecommendationResult {
  eligible: ProductRecommendation[];
  excluded: ProductRecommendation[];
  abstained: ProductRecommendation[];
  crossNotes: string[];
  /** 순위를 무엇이 정했는가 — 감사·화면 배너용 */
  rankedBy: "lead" | "net_benefit" | "recall_score" | "none";
  /** 하드블록으로 중단됐는가 — true 면 위 세 배열은 전부 빈 배열이다 */
  halted: boolean;
  hardBlocks: string[];
  query: string;
  computedAt: string;
}

// ---------------------------------------------------------------------------
// 리드 입력·출력
// ---------------------------------------------------------------------------

export interface LeadSimSummary {
  baselineCVaR: number | null;
  withProductCVaR: number | null;
  deltaCVaR: number | null;
  costEstimate: number | null;
  netBenefit: number | null;
  /** ⚠️ 카테고리마다 다르다 — 단위가 다르면 숫자로 직접 비교하지 않는다 */
  unit: string | null;
  /** deterministic_cap 은 분위수가 아니라 근사다. bootstrap 과 같은 정밀도로 다루지 않는다 */
  cvarBasis: "bootstrap" | "deterministic_cap" | null;
  unavailable: boolean;
  unavailableReason: string | null;
  assumptions: string[];
}

export interface LeadCandidate {
  /** 리드가 인용할 key. productId 를 그대로 쓴다 — 스크리닝 팩과 달리 여기서는
   *  이미 시스템이 정한 안정적 ID 이므로 별도 별칭(P1 등)을 부여하지 않는다. */
  key: string;
  productId: string;
  productName: string;
  category: string;
  stage: string;
  /** 스크리너 판정 근거 요약 — 충족된/충족되지 않은 제약 */
  screeningSummary: string;
  fitNotes: string[];
  /** null = 이 카테고리는 시뮬레이션 방식이 아예 없음(설계상 발생하지 않는다, 방어적으로만 허용) */
  sim: LeadSimSummary | null;
}

export interface LeadInput {
  dealContext: string;
  preference: "cost" | "speed" | "stability" | "balanced";
  candidates: LeadCandidate[];
}

export interface LeadRanking {
  key: string;
  rank: number;
  recommendation: string;
  contributions: Contribution[];
}

export interface LeadVerdict {
  /** 근거가 남은 후보만 담는다 — 근거 0개인 후보는 여기서 빠진다 */
  rankings: LeadRanking[];
  /** 축 하나만 봐서는 안 보이는 상호작용(예: A 를 쓰면 B 의 효익이 줄어든다) */
  crossNotes: string[];
}

/**
 * strict json_schema 는 additionalProperties:false 와 required 전체 나열을 요구한다.
 * lib/risk/agents/types.ts 의 AXIS_VERDICT_SCHEMA·LEAD_VERDICT_SCHEMA 와 같은 형식이다.
 */
export const LEAD_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["rankings", "crossNotes"],
  properties: {
    rankings: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["key", "rank", "recommendation", "contributions"],
        properties: {
          key: {
            type: "string",
            description: "입력 후보 목록의 key 를 그대로 쓴다",
          },
          rank: { type: "number", description: "1 이 가장 추천도가 높다" },
          recommendation: { type: "string", description: "이 상품을 왜 이 순위에 두는지 1~3문장" },
          contributions: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["axis", "weight", "why", "citeKey"],
              properties: {
                axis: { type: "string", enum: [...CONTRIBUTION_AXES] },
                weight: { type: "number", description: "0.0~1.0" },
                why: { type: "string" },
                citeKey: {
                  type: "string",
                  description:
                    "근거가 된 후보의 key. 입력 목록에 있는 key 를 그대로 쓴다. " +
                    "목록에 없는 key 를 쓰면 이 기여는 버려진다.",
                },
              },
            },
          },
        },
      },
    },
    crossNotes: {
      type: "array",
      items: { type: "string" },
      description: "축 하나·상품 하나만 봐서는 안 보이는 상호작용",
    },
  },
} as const;
