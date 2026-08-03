/**
 * 저장된 추천 실행을 읽거나, 없으면 계산해 저장하는 공통 진입점.
 * `app/api/recommendations/route.ts` 와 분석 화면(`app/analysis/[dealId]/page.tsx`)이 같이 쓴다 —
 * 두 곳이 각자 캐시 조회·FX 컨텍스트 조립을 따로 구현하면 어긋나기 쉽다.
 */
import { env } from "@/lib/env";
import { currencySpec, fxPair } from "@/lib/fx/currencies";
import type { DealTwin } from "@/lib/models/deal-twin";
import { getDailySeries, getSpot } from "@/lib/sources/fx";
import { recommendProducts, type RecommendOptions } from "./orchestrator";
import { catalogVersion, loadRun, saveRun, twinVersion } from "./store";
import type { RecommendationResult } from "./types";

/**
 * FX 시뮬레이션 입력. `getCurrencyChartData`(lib/fx/chart.ts)·`analyzeHedge`
 * (lib/hedge/analysis.ts) 와 같은 경로(getSpot·getDailySeries)로 로그수익률·현재가를
 * 구한다. 데이터를 구하지 못하면 undefined 를 돌려준다 — 그 경우 fx_hedge·fx_loan
 * 시뮬은 orchestrator 안에서 unavailable 로 남는다(design §6). 억지로 채우지 않는다.
 */
export async function buildFxSimContext(
  currency: string,
): Promise<RecommendOptions["simContext"] | undefined> {
  if (currency === "KRW") return undefined;
  const spec = currencySpec(currency);
  if (!spec) return undefined;

  const pair = fxPair(currency);
  const [spot, series] = await Promise.all([getSpot(pair), getDailySeries(pair)]);

  if (series.logReturns.length === 0 || spot.rate <= 0) return undefined;

  return { logReturns: series.logReturns, spot: spot.rate };
}

export interface GetRecommendationsOptions {
  preference?: RecommendOptions["preference"];
  /** true 면 저장된 실행이 있어도 다시 계산한다 */
  recompute?: boolean;
}

export interface RecommendationsEnvelope extends RecommendationResult {
  /** 저장된 실행을 그대로 돌려줬는가 — false 면 이번 호출에서 새로 계산했다 */
  cached: boolean;
}

/**
 * 에이전트 판정 계산 — FX 컨텍스트 조립 + recommendProducts.
 *
 * `getRecommendations` (캐시 미스 시)와 `lib/deal/recompute.ts` 5단계가 같이 쓴다.
 * 두 곳이 각자 buildFxSimContext 를 잊고 안 넘기면 fx 시뮬이 조용히 unavailable
 * 로 빠지므로, 이 함수 하나로 묶어 둔다.
 */
export async function computeRecommendations(
  twin: DealTwin,
  options: { preference?: RecommendOptions["preference"] } = {},
): Promise<RecommendationResult> {
  const simContext = await buildFxSimContext(twin.commercial.contractAmount.currency);
  return recommendProducts(twin, {
    preference: options.preference ?? "balanced",
    simContext,
  });
}

/**
 * 계산된 실행을 저장한다. `twinVersion(twin)` 을 키로 쓰므로, **저장이 최종
 * 확정된(=DB 에 실제로 반영될) twin 을 넘겨야 한다.** `saveDeal`(lib/deal/repository.ts)
 * 은 governance.updatedAt 을 저장 시점으로 다시 덮어쓰므로, 그 이전 시점의 twin 으로
 * 버전을 계산하면 화면이 나중에 계산하는 버전과 어긋나 캐시가 항상 miss 난다.
 * 반드시 `saveDeal` 이 돌려준 twin(또는 그와 동일한 값)으로 불러야 한다.
 */
export async function persistRecommendationRun(
  dealId: string,
  twin: DealTwin,
  result: RecommendationResult,
): Promise<void> {
  const version = twinVersion(twin);
  await saveRun(dealId, version, result, {
    modelVersion: env.openai.model,
    catalogVersion: await catalogVersion(),
  });
}

export async function getRecommendations(
  dealId: string,
  twin: DealTwin,
  options: GetRecommendationsOptions = {},
): Promise<RecommendationsEnvelope> {
  const version = twinVersion(twin);

  if (!options.recompute) {
    const cached = await loadRun(dealId, version);
    if (cached) return { ...cached, cached: true };
  }

  const result = await computeRecommendations(twin, options);
  await persistRecommendationRun(dealId, twin, result);

  return { ...result, cached: false };
}
