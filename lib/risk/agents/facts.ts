/**
 * 규칙 엔진 결과 → 축별 사실 팩.
 *
 * 애널리스트에게 twin 을 통째로 주지 않는다. 자기 축 밖의 값을 인용하기 시작하면
 * "왜 92점인가"가 다시 추적 불가가 된다 — lib/analysis/rationale.ts 의 buildFacts 와
 * 같은 원리다.
 *
 * 규칙 점수(referenceScore)는 팩에 담되 **애널리스트 입력에는 넣지 않는다**.
 * 넣으면 그 숫자에 닻을 내려 독립 판정이 아니게 된다. 화면 병기용으로만 쓴다.
 */
import type { DealTwin, RiskAxisResult, RiskProfile } from "@/lib/models/deal-twin";
import type { AxisFact, AxisFactPack } from "./types";

function dealContextOf(twin: DealTwin): string {
  const id = twin.identity;
  const c = twin.commercial;
  const amount = c.contractAmount;
  return [
    id.direction === "export" ? "수출" : "수입",
    `${amount.currency} ${amount.amount.toLocaleString("en-US")}`,
    `상대국 ${id.counterpartyCountry ?? "미상"}`,
    `결제 ${c.paymentMethod ?? "미상"}`,
    c.latestShipmentDate ? `선적 ${c.latestShipmentDate}` : null,
    c.expectedPaymentDate ? `결제예정 ${c.expectedPaymentDate}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

function factsOf(axis: RiskAxisResult): AxisFact[] {
  const facts: AxisFact[] = axis.topFactors.map((f, i) => ({
    key: `${axis.axis}_f${i + 1}`,
    label: f.name,
    value: `기여도 ${(f.contribution * 100).toFixed(0)}% · ${
      f.direction === "increase" ? "위험 증가" : "위험 완화"
    }`,
    evidenceIds: f.evidenceIds,
  }));

  // 데이터 품질 노트도 사실이다 — 판정의 신뢰도를 낮추는 근거가 된다.
  // 다만 근거 ID 가 없으므로 축의 근거를 공유시킨다. 없으면 인용할 수 없다.
  const shared = [...new Set(axis.topFactors.flatMap((f) => f.evidenceIds))];
  axis.dataQualityNotes.forEach((note, i) => {
    if (shared.length === 0) return;
    facts.push({
      key: `${axis.axis}_note${i + 1}`,
      label: "데이터 품질",
      value: note,
      evidenceIds: shared,
    });
  });

  return facts;
}

export function buildFactPacks(profile: RiskProfile, twin: DealTwin): AxisFactPack[] {
  const dealContext = dealContextOf(twin);

  return profile.axes.map((axis) => {
    // 규칙 엔진이 데이터가 없어 보류한 축은 에이전트에게도 줄 사실이 없다.
    // 여기서 LLM 을 부르면 그건 근거 없는 창작이다.
    if (axis.abstained) {
      return {
        axis: axis.axis,
        dealContext,
        facts: [],
        referenceScore: null,
        unavailable: axis.abstainReason ?? "판정 근거가 없습니다.",
      };
    }

    const facts = factsOf(axis);
    return {
      axis: axis.axis,
      dealContext,
      facts,
      referenceScore: axis.score,
      unavailable: facts.length === 0 ? "인용 가능한 근거가 없습니다." : null,
    };
  });
}
