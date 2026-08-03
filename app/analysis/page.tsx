import { redirect } from "next/navigation";

import { listDeals } from "@/lib/deal/repository";

import { AnalysisLauncher } from "./AnalysisLauncher";

export const dynamic = "force-dynamic";

/**
 * AI분석 탭의 첫 화면.
 *
 * 예전에는 최근 거래로 곧장 redirect 했다. 그때는 등록이 곧 분석이었으므로
 * 워크벤치에 언제나 볼 것이 있었지만, 지금은 등록만 된 거래가 존재한다 —
 * 판정이 없는 거래로 던져 넣으면 빈 카드만 늘어선 워크벤치가 열린다.
 *
 * 그래서 여기서 **무엇을 분석할지 고르고 시작한다**. 분석은 사람이 누른 뒤에 돈다.
 */
export default async function AnalysisEntry({
  searchParams,
}: {
  /** `?deal=` — 등록 직후 배너에서 넘어오면 그 거래가 미리 선택된다 */
  searchParams: Promise<{ deal?: string }>;
}) {
  const [deals, params] = await Promise.all([listDeals(), searchParams]);

  // 거래가 하나도 없으면 고를 것이 없다 — 등록 화면이 할 일을 여기서 흉내내지 않는다
  if (deals.length === 0) redirect("/trades?new=1");

  const requested = params.deal?.trim();
  const preselected = deals.some((d) => d.dealId === requested) ? requested : undefined;

  return <AnalysisLauncher deals={deals} preselected={preselected} />;
}
