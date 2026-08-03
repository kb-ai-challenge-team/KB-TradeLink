import { notFound } from "next/navigation";

import { getDeal } from "@/lib/deal/repository";
import { listRiskSnapshots, riskDelta } from "@/lib/risk/snapshots";
import { getEvidenceList } from "@/lib/evidence/registry";
import { getFxChartData } from "@/lib/fx/chart";
import { buildDealFacts, evaluateCandidates } from "@/lib/rules/eligibility";
import { listDealReassessments } from "@/lib/tradegraph/repository";
import { loadCountryProfile } from "@/lib/view/country-profile";

import AnalysisApp from "../AnalysisApp";

// 환율·근거·후보는 요청 시점의 twin 으로 계산한다 (빌드 타임에 고정되면 안 된다)
export const dynamic = "force-dynamic";

/**
 * 거래 워크스페이스.
 *
 * URL 에 거래가 존재한다는 것이 핵심이다. 이전에는 `/` 하나뿐이었고 거래는
 * 클라이언트 state 였으므로, 새로고침하면 입력이 사라지고 어떤 거래를 보고 있는지
 * 공유할 수도 없었다.
 */
export default async function DealWorkspace({
  params,
}: {
  params: Promise<{ dealId: string }>;
}) {
  const { dealId } = await params;
  const record = await getDeal(dealId);
  if (!record) notFound();

  const twin = record.twin;
  const hasHardBlock = (twin.risk?.hardBlocks.length ?? 0) > 0;
  // 직전 재계산 대비 위험 변화. 이력이 1건뿐이면 previousAt 이 null 이고
  // 배지는 렌더되지 않는다 (0 을 찍지 않는다).
  const delta = twin.risk
    ? await riskDelta(dealId, twin.risk).catch(() => null)
    : null;

  const [fx, evidence, candidates, country, reassessments, scoreTrack] = await Promise.all([
    // 차트는 계약통화를 따라간다 — 엔화 거래에 달러 곡선을 띄우면
    // 사용자는 그게 자기 거래 통화라고 읽는다
    getFxChartData(twin.commercial?.contractAmount?.currency),
    getEvidenceList(twin),
    // 하드블록이면 후보를 만들지 않는다 — 서버에서 아예 계산하지 않는다
    hasHardBlock
      ? Promise.resolve({ eligible: [] })
      : evaluateCandidates(buildDealFacts(twin), "balanced", twin.risk),
    loadCountryProfile(twin),
    // 실패를 빈 목록으로 뭉개지 않는다 — null 이면 클라이언트가 다시 읽고
    // 그래도 실패하면 "못 읽었다"고 말한다.
    listDealReassessments(dealId, 50).catch(() => null),
    listRiskSnapshots(dealId, 30).catch(() => []),
  ]);

  return (
    <AnalysisApp
      riskDelta={delta}
      fx={fx}
      evidence={evidence}
      candidates={candidates.eligible}
      twin={twin}
      country={country}
      initialReassessments={reassessments}
      scoreTrack={scoreTrack}
    />
  );
}
