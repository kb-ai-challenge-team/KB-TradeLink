/**
 * 상품 추천 오케스트레이터.
 *
 * 흐름 (design/14 계열, lib/risk/agents/team.ts 를 상품 추천에 본뜬 것):
 *   ① 하드블록 검사 — 있으면 즉시 중단, 상품을 하나도 제시하지 않는다
 *      (lib/llm/tools.ts:319 의 listCandidates 와 같은 원칙)
 *   ② 리콜 — buildDealFacts → recallProducts
 *   ③ 카테고리별 스크리너 병렬 (Promise.allSettled)
 *   ④ 적격 후보에만 simulateForProduct
 *   ⑤ 리드가 순위 + 기여도를 매긴다
 *   ⑥ eligible / excluded / abstained 3진으로 나눠 반환
 *
 * 폴백 사슬 (아래로 갈수록 근거가 얕아진다):
 *   리드 실패(throw|null)     → netBenefit 내림차순, rankedBy = "net_benefit"
 *   시뮬도 전부 unavailable   → 리콜 점수 순, rankedBy = "recall_score"
 *   스크리너 카테고리 실패     → 그 카테고리 상품 전체를 abstain 으로 (배제가 아니다!)
 *   OpenAI 사용 불가          → 리콜 결과 전부 abstain, rankedBy = "none"
 *
 * ⚠️ 스크리너 실패를 배제로 떨어뜨리면 안 된다. 자격 있는 상품이 사유 없이 사라진다.
 */
import { openaiConfigured } from "@/lib/env";
import type { DealTwin } from "@/lib/models/deal-twin";
import { recallProducts, type RecalledProduct, type RecallResult } from "@/lib/rag/recall";
import { buildDealFacts, type DealFacts } from "@/lib/rules/eligibility";
import { buildScreeningPacks } from "@/lib/screening/pack";
import { openaiCaller, runScreener, type ModelCaller } from "@/lib/screening/screener";
import type { ScreenedProduct, ScreeningPack } from "@/lib/screening/types";
import { simulateForProduct } from "@/lib/sim/adapters";
import type { SimOutcome } from "@/lib/sim/types";
import { runLead } from "./lead";
import type {
  Contribution,
  LeadCandidate,
  LeadInput,
  LeadSimSummary,
  ProductRecommendation,
  RecommendationResult,
} from "./types";

const SCREENING_FAILED_REASON = "판정을 완료하지 못했습니다";
const NO_MODEL_REASON = "판정 모델을 사용할 수 없어 이 상품을 판정하지 못했습니다";

export interface RecommendOptions {
  preference?: "cost" | "speed" | "stability" | "balanced";
  call?: ModelCaller;
  k?: number;
  perCategory?: number;
  /** 테스트 주입용 — 기본값은 실제 recallProducts (DB 필요) */
  recall?: typeof recallProducts;
  /** FX 시뮬레이션 입력 주입용. 없으면 fx 계열은 unavailable 로 남는다 */
  simContext?: { logReturns?: number[]; spot?: number; horizonDays?: number };
}

function halted(hardBlockMessages: string[], query: string): RecommendationResult {
  return {
    eligible: [],
    excluded: [],
    abstained: [],
    crossNotes: [],
    rankedBy: "none",
    halted: true,
    hardBlocks: hardBlockMessages,
    query,
    computedAt: new Date().toISOString(),
  };
}

function emptyResult(query: string, rankedBy: RecommendationResult["rankedBy"] = "none"): Omit<
  RecommendationResult,
  "eligible" | "excluded" | "abstained"
> {
  return {
    crossNotes: [],
    rankedBy,
    halted: false,
    hardBlocks: [],
    query,
    computedAt: new Date().toISOString(),
  };
}

function baseRecommendation(product: RecalledProduct): ProductRecommendation {
  return {
    productId: product.productId,
    productName: product.productName,
    provider: product.provider,
    category: product.category,
    stage: product.stage,
    sourceUrl: product.sourceUrl,
    verdict: "abstain",
    rank: null,
    constraints: [],
    exclusionReason: null,
    abstainReason: null,
    contributions: [],
    recommendation: "",
    sim: null,
    isIllustrative: product.isIllustrative,
    finalAuthority: product.finalAuthority,
    notes: [],
  };
}

function abstainAll(products: RecalledProduct[], reason: string): ProductRecommendation[] {
  return products.map((p) => ({ ...baseRecommendation(p), abstainReason: reason }));
}

function fromScreened(product: RecalledProduct, screened: ScreenedProduct): ProductRecommendation {
  return {
    ...baseRecommendation(product),
    verdict: screened.verdict,
    constraints: screened.constraints,
    exclusionReason: screened.exclusionReason,
    abstainReason: screened.abstainReason,
    notes: screened.notes,
  };
}

/** 시뮬레이션 방식이 있는 카테고리만 시뮬레이션 대상이다 (lib/sim/adapters.ts 의 switch 와 같은 목록) */
const SIMULATED_CATEGORIES = new Set([
  "fx_hedge",
  "fx_loan",
  "insurance",
  "guarantee",
  "trade_finance",
  "policy_fund",
]);

function toLeadSimSummary(sim: SimOutcome | null): LeadSimSummary | null {
  if (!sim) return null;
  return {
    baselineCVaR: sim.baselineCVaR,
    withProductCVaR: sim.withProductCVaR,
    deltaCVaR: sim.deltaCVaR,
    costEstimate: sim.costEstimate,
    netBenefit: sim.netBenefit,
    unit: sim.unit,
    cvarBasis: sim.cvarBasis,
    unavailable: sim.unavailable,
    unavailableReason: sim.unavailableReason,
    assumptions: sim.assumptions,
  };
}

function screeningSummaryOf(rec: ProductRecommendation): string {
  if (rec.constraints.length === 0) return "충족 조건이 명시적으로 확인되지는 않았습니다.";
  return rec.constraints
    .map((c) => `${c.requirement}: ${c.dealValue} (${c.met ? "충족" : "미충족"})`)
    .join("; ");
}

function dealContextOf(facts: DealFacts): string {
  return (
    `${facts.direction === "export" ? "수출" : "수입"} 거래 · ${facts.currency} ` +
    `${facts.amount.toLocaleString("en-US")} · 만기 ${facts.tenorDays || "미확인"}일 · ` +
    `자금공백 ${facts.fundingGapDays || "미확인"}일`
  );
}

function netBenefitRank(recs: ProductRecommendation[]): ProductRecommendation[] {
  const sorted = [...recs].sort((a, b) => {
    const av = a.sim && !a.sim.unavailable ? (a.sim.netBenefit ?? -Infinity) : -Infinity;
    const bv = b.sim && !b.sim.unavailable ? (b.sim.netBenefit ?? -Infinity) : -Infinity;
    return bv - av;
  });
  return sorted.map((r, i) => ({ ...r, rank: i + 1 }));
}

function recallScoreRank(
  recs: ProductRecommendation[],
  scoreOf: Map<string, number>,
): ProductRecommendation[] {
  const sorted = [...recs].sort(
    (a, b) => (scoreOf.get(b.productId) ?? 0) - (scoreOf.get(a.productId) ?? 0),
  );
  return sorted.map((r, i) => ({ ...r, rank: i + 1 }));
}

export async function recommendProducts(
  twin: DealTwin,
  options: RecommendOptions = {},
): Promise<RecommendationResult> {
  const preference = options.preference ?? "balanced";
  const recallFn = options.recall ?? recallProducts;

  // ① 하드블록 — 있으면 즉시 중단. 에이전트가 이걸 바꿀 수 없다는 것을 타입으로 강제한다.
  const hardBlocks = twin.risk?.hardBlocks ?? [];
  if (hardBlocks.length > 0) {
    return halted(
      hardBlocks.map((b) => b.message),
      "",
    );
  }

  // ② 리콜
  const facts = buildDealFacts(twin);
  const recall: RecallResult = await recallFn(facts, {
    k: options.k ?? 20,
    perCategory: options.perCategory ?? 4,
  });
  const products = recall.products;

  if (products.length === 0) {
    return { eligible: [], excluded: [], abstained: [], ...emptyResult(recall.query) };
  }

  const byProductId = new Map(products.map((p) => [p.productId, p]));

  // OpenAI 를 쓸 수 없으면(키 없음 + 주입도 없음) 판정 자체를 시도하지 않는다.
  // 근거 없이 만들어낸 판정보다 "판정 못 함"이 낫다.
  const call = options.call ?? (openaiConfigured() ? openaiCaller : undefined);
  if (!call) {
    return {
      eligible: [],
      excluded: [],
      abstained: abstainAll(products, NO_MODEL_REASON),
      ...emptyResult(recall.query, "none"),
    };
  }

  // ③ 카테고리별 스크리너 병렬
  const packs: ScreeningPack[] = buildScreeningPacks(products, facts);
  const settled = await Promise.allSettled(packs.map((pack) => runScreener(pack, call)));

  const recs: ProductRecommendation[] = [];
  settled.forEach((result, i) => {
    const pack = packs[i];
    if (result.status === "fulfilled") {
      const screenedById = new Map(result.value.map((s) => [s.productId, s]));
      for (const item of pack.items) {
        const product = byProductId.get(item.productId);
        if (!product) continue;
        const screened = screenedById.get(item.productId);
        if (screened) {
          recs.push(fromScreened(product, screened));
        } else {
          // 모델이 이 상품에 대해 판정을 내지 않았다 — 근거 없음이지 배제가 아니다.
          recs.push({ ...baseRecommendation(product), abstainReason: "판정 근거가 부족합니다." });
        }
      }
    } else {
      // 이 카테고리만 통째로 보류한다. 배제(excluded)가 아니다 — 자격 있는 상품이
      // 사유 없이 사라지면 안 된다.
      for (const item of pack.items) {
        const product = byProductId.get(item.productId);
        if (!product) continue;
        recs.push({ ...baseRecommendation(product), abstainReason: SCREENING_FAILED_REASON });
      }
    }
  });

  // ④ 적격 후보에만 시뮬레이션
  const simCtx = {
    facts,
    logReturns: options.simContext?.logReturns,
    spot: options.simContext?.spot,
    horizonDays: options.simContext?.horizonDays ?? 90,
  };

  for (const rec of recs) {
    if (rec.verdict !== "eligible") continue;
    if (!SIMULATED_CATEGORIES.has(rec.category)) continue;
    rec.sim = simulateForProduct({ productId: rec.productId, category: rec.category }, simCtx);
  }

  const eligible = recs.filter((r) => r.verdict === "eligible");
  const excluded = recs.filter((r) => r.verdict === "excluded");
  const abstained = recs.filter((r) => r.verdict === "abstain");

  if (eligible.length === 0) {
    return {
      eligible,
      excluded,
      abstained,
      ...emptyResult(recall.query, "none"),
    };
  }

  // ⑤ 리드
  const leadCandidates: LeadCandidate[] = eligible.map((rec) => ({
    key: rec.productId,
    productId: rec.productId,
    productName: rec.productName,
    category: rec.category,
    stage: rec.stage,
    screeningSummary: screeningSummaryOf(rec),
    fitNotes: rec.notes,
    sim: toLeadSimSummary(rec.sim),
  }));

  const leadInputPayload: LeadInput = {
    dealContext: dealContextOf(facts),
    preference,
    candidates: leadCandidates,
  };

  let lead: Awaited<ReturnType<typeof runLead>> = null;
  try {
    lead = await runLead(leadInputPayload, call);
  } catch {
    lead = null;
  }

  let rankedEligible: ProductRecommendation[];
  let rankedBy: RecommendationResult["rankedBy"];
  let crossNotes: string[] = [];

  if (lead && lead.rankings.length > 0) {
    rankedBy = "lead";
    crossNotes = lead.crossNotes;
    const byKey = new Map(lead.rankings.map((r) => [r.key, r]));
    rankedEligible = eligible.map((rec) => {
      const ranking = byKey.get(rec.productId);
      if (!ranking) return rec;
      return {
        ...rec,
        rank: ranking.rank,
        contributions: ranking.contributions as Contribution[],
        recommendation: ranking.recommendation,
      };
    });
    // 순위가 붙은 것부터, 그다음 미판정(rank=null)
    rankedEligible.sort((a, b) => {
      if (a.rank === null && b.rank === null) return 0;
      if (a.rank === null) return 1;
      if (b.rank === null) return -1;
      return a.rank - b.rank;
    });
  } else {
    // 폴백 1 — 리드 실패: netBenefit 내림차순
    const hasUsableNetBenefit = eligible.some(
      (r) => r.sim && !r.sim.unavailable && r.sim.netBenefit !== null,
    );
    if (hasUsableNetBenefit) {
      rankedBy = "net_benefit";
      rankedEligible = netBenefitRank(eligible);
    } else {
      // 폴백 2 — 시뮬도 전부 unavailable: 리콜 점수 순
      rankedBy = "recall_score";
      const scoreOf = new Map(products.map((p) => [p.productId, p.score]));
      rankedEligible = recallScoreRank(eligible, scoreOf);
    }
  }

  return {
    eligible: rankedEligible,
    excluded,
    abstained,
    crossNotes,
    rankedBy,
    halted: false,
    hardBlocks: [],
    query: recall.query,
    computedAt: new Date().toISOString(),
  };
}
