/**
 * TradeGraph 근거를 기존 Evidence Drawer 어휘로 번역한다.
 *
 * 왜 필요한가. 시그널 카드의 `<Cite ids={signal.evidenceIds}>` 는 근거
 * 레지스트리에 **있는 id 만** 렌더한다(없으면 아무것도 안 그린다). 그런데
 * `/api/evidence` 는 환율·시뮬레이션·참조데이터만 조립하고 kg_evidence 는
 * 보지 않았다. 결과적으로 신호 카드의 "근거" 버튼이 조용히 사라졌다 —
 * 화면이 근거가 없다고 말하는 게 아니라, 근거가 있는데 못 찾는 상태였다.
 *
 * 새 드로어를 만들지 않는다. GraphEvidence 를 EvidenceEntry 로 옮기면
 * 기존 드로어·Cite·출처 배지가 그대로 동작한다.
 */
import type { EvidenceEntry } from "@/lib/evidence/types";
import type { DealTwin } from "@/lib/models/deal-twin";
import { graphState, getDealContext, listSignals } from "@/lib/tradegraph/repository";

/**
 * authorityTier 를 신뢰 라벨로. Base Graph 는 1 을 공식 1차 출처로 쓴다.
 * 숫자를 그대로 노출하면 사용자가 의미를 알 수 없다.
 */
function authorityLabel(tier: number): string {
  if (tier <= 1) return "공식 1차 출처";
  if (tier === 2) return "공식 2차·기관 보고";
  if (tier === 3) return "시장 관측·집계";
  return "참고";
}

/**
 * 이 거래와 연결된 TradeGraph 근거만 모은다.
 *
 * 전부 쏟아내지 않는다 — Base Graph 41건을 통째로 드로어에 넣으면
 * 이 거래와 무관한 근거가 목록을 덮는다. 거래 컨텍스트와 시그널이
 * 실제로 참조한 evidenceId 만 역추적한다.
 */
export async function tradeGraphEvidence(twin: DealTwin): Promise<EvidenceEntry[]> {
  const dealId = twin.identity.dealId;

  const wanted = new Set<string>();
  const context = await getDealContext(dealId).catch(() => null);
  for (const id of context?.assessment.evidenceIds ?? []) wanted.add(id);
  for (const id of twin.tradeGraph?.assessment.evidenceIds ?? []) wanted.add(id);
  for (const signal of await listSignals({ dealId }).catch(() => [])) {
    for (const id of signal.evidenceIds) wanted.add(id);
  }
  if (wanted.size === 0) return [];

  const state = await graphState();
  const entries: EvidenceEntry[] = [];
  for (const id of wanted) {
    const evidence = state.evidence.get(id);
    if (!evidence) continue;
    entries.push({
      id: evidence.evidenceId,
      kind: "corpus",
      source: evidence.publisher || evidence.sourceId,
      sourceId: evidence.sourceId,
      title: evidence.title,
      summary:
        evidence.summary ||
        evidence.shortExcerpt ||
        "TradeGraph 지식그래프에 연결된 근거입니다.",
      // 발표시각이 정본이다. 수집시각(accessedAt)과 섞지 않는다.
      asOf: evidence.publishedAt || evidence.accessedAt,
      quality: authorityLabel(evidence.authorityTier),
      // Base Graph v0.2 는 공식 출처를 근거로 큐레이션한 실데이터다.
      live: true,
      finalAuthority: "KB 외환 상담",
      note:
        `출처유형 ${evidence.sourceType} · ${authorityLabel(evidence.authorityTier)}` +
        (evidence.locator ? ` · ${evidence.locator}` : ""),
    } as EvidenceEntry);
  }

  // 기준시점 최신순. 드로어에서 오래된 근거가 위에 오면 안 된다.
  return entries.sort((left, right) => (right.asOf ?? "").localeCompare(left.asOf ?? ""));
}
