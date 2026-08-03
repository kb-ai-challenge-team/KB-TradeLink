import { createHash } from "node:crypto";

import type {
  DemoScenarioSummary,
  IncomingEventCandidate,
  SourceArtifact,
} from "@/lib/tradegraph/types";

export const demoScenarios: DemoScenarioSummary[] = [
  {
    id: "employment",
    label: "A · 미국 고용·임금 서프라이즈",
    description: "사실·해석을 분리하고 금리·risk-off 맥락의 부분 유사성을 찾습니다.",
    expectedStatus: "conditional",
  },
  {
    id: "tariff",
    label: "B · 신규 관세 발표",
    description: "발표시각과 장래 시행일을 분리하고 즉시 법적 효력으로 처리하지 않습니다.",
    expectedStatus: "conditional",
  },
  {
    id: "logistics",
    label: "C · 해상 물류경로 차질",
    description: "물류·공급망·유가·risk-off의 부분 유사사건을 각각 탐색합니다.",
    expectedStatus: "conditional",
  },
  {
    id: "novel",
    label: "D · 온톨로지 밖 복합사건",
    description: "schema extension proposal을 만들고 자동 커밋과 방향성 판단을 보류합니다.",
    expectedStatus: "abstained",
  },
];

const candidates: Record<DemoScenarioSummary["id"], IncomingEventCandidate> = {
  employment: {
    eventType: "EconomicDataRelease",
    title: "미국 비농업고용·시간당 임금 예상 상회",
    description:
      "공식 고용 발표에서 비농업고용과 시간당 임금이 사전 컨센서스를 웃돌았습니다. 정책 기대와 원·달러 반응은 시장 확인에 따라 달라질 수 있습니다.",
    eventTime: "2026-07-31T08:30:00-04:00",
    releasedAt: "2026-07-31T08:30:00-04:00",
    countries: ["US", "KR"],
    currencies: ["USD", "KRW"],
    indicators: ["ENT-IND-NFP", "ENT-IND-AHE", "ENT-IND-UNEMP"],
    policyDomains: ["monetary_policy_expectations"],
    tradeDomains: ["fx_settlement"],
    riskTypes: ["FXRisk", "LiquidityRisk"],
    facts: [
      {
        indicatorId: "ENT-IND-NFP",
        actual: 228_000,
        consensus: 175_000,
        unit: "persons",
      },
      {
        indicatorId: "ENT-IND-AHE",
        actual: 0.4,
        consensus: 0.3,
        unit: "percent_mom",
      },
    ],
    interpretations: [
      {
        statement:
          "예상보다 강한 고용·임금은 다른 조건이 같을 때 매파적 정책 기대에 기여할 수 있습니다.",
        conditions: ["시장금리 반응 확인", "발표 전 가격 반영 정도", "동시 발표 수정치"],
        confidence: 0.74,
      },
    ],
    evidenceIds: ["EVD-DEMO-EMPLOYMENT-2026-07-31"],
    sourceReliability: 0.98,
    extractionConfidence: 0.94,
    participants: ["ENT-ACT-BLS"],
    properties: {
      marketConfirmation: 0.67,
      marketConfirmationObservedAt: "2026-07-31T08:30:00-04:00",
      employmentSurpriseZ: 1.3,
      wageSurpriseZ: 0.8,
      regime: ["inflation_pressure", "hawkish"],
      fixtureNotice: "수치와 시장반응은 파이프라인 검증용 fixture입니다.",
    },
  },
  tariff: {
    eventType: "TariffPolicy",
    title: "미국, 특정 중간재 추가관세 시행계획 발표",
    description:
      "관세 시행계획이 발표됐지만 법적 효력은 향후 고시된 시행일에 시작됩니다. 대상 품목과 예외는 후속 문서 확인이 필요합니다.",
    eventTime: "2026-07-31T08:00:00-04:00",
    releasedAt: "2026-07-31T08:00:00-04:00",
    validFrom: "2026-10-01T00:00:00-04:00",
    countries: ["US", "CN", "KR"],
    currencies: ["USD", "KRW", "CNY"],
    indicators: [],
    policyDomains: ["tariff", "trade_policy"],
    tradeDomains: ["intermediate_goods", "origin", "customs"],
    riskTypes: ["CountryRisk", "CustomsRisk", "FXRisk"],
    facts: [
      { name: "announced_tariff_rate", value: 15, unit: "percent" },
      { name: "legal_effect", value: "not_yet_effective" },
    ],
    interpretations: [
      {
        statement: "공급망 비용과 정책 불확실성을 높일 가능성이 있습니다.",
        conditions: ["최종 품목표", "예외 승인", "실제 시행 여부"],
        confidence: 0.71,
      },
    ],
    evidenceIds: ["EVD-DEMO-TARIFF-2026-07-31"],
    sourceReliability: 0.97,
    extractionConfidence: 0.93,
    participants: ["ENT-ACT-USTR"],
    properties: {
      temporalSemantics: "ANNOUNCES",
      effectiveEventType: "TradePolicyEffective",
      legalEffectStatus: "announced_not_effective",
      fixtureNotice: "가상의 공식 발표 fixture입니다.",
    },
  },
  logistics: {
    eventType: "LogisticsDisruption",
    title: "주요 해상운송 회랑 통항 제한 확대",
    description:
      "안전 공지 이후 일부 선사가 우회 운항을 확대했습니다. 운임·유가·위험회피 반응은 별도 시장 확인이 필요합니다.",
    eventTime: "2026-07-30T03:00:00Z",
    releasedAt: "2026-07-30T06:00:00Z",
    countries: ["KR", "US"],
    currencies: ["USD", "KRW"],
    indicators: ["ENT-MKT-BRENT", "ENT-MKT-VIX"],
    policyDomains: ["maritime_security"],
    tradeDomains: ["shipping_route", "supply_chain"],
    riskTypes: ["LogisticsRisk", "SupplyChainRisk", "FXRisk"],
    facts: [
      { name: "route_status", value: "restricted" },
      { name: "rerouting", value: true },
    ],
    interpretations: [
      {
        statement: "운송기간과 비용 변동성이 확대될 수 있습니다.",
        conditions: ["제한 지속기간", "대체항로 가용성", "보험료와 유가 확인"],
        confidence: 0.78,
      },
    ],
    evidenceIds: ["EVD-DEMO-LOGISTICS-2026-07-30"],
    sourceReliability: 0.95,
    extractionConfidence: 0.92,
    properties: {
      marketConfirmation: 0.42,
      marketConfirmationObservedAt: "2026-07-30T06:00:00Z",
      regime: ["supply_chain", "risk_off"],
      fixtureNotice: "가상의 해상안전 공식 공지 fixture입니다.",
    },
  },
  novel: {
    eventType: "QuantumPortSettlementMandate",
    title: "양자 인증·탄소토큰 연동 항만결제 의무화 예고",
    description:
      "복수 관할권이 양자 인증 계좌와 탄소 토큰을 동시에 요구하는 새로운 항만결제 체계를 예고했습니다.",
    eventTime: "2026-07-31T00:00:00Z",
    releasedAt: "2026-07-31T00:00:00Z",
    validFrom: "2027-01-01T00:00:00Z",
    countries: ["XZ"],
    currencies: ["QTK"],
    indicators: [],
    policyDomains: ["quantum_identity", "tokenized_carbon_settlement"],
    tradeDomains: ["autonomous_port", "digital_settlement"],
    riskTypes: ["UnknownCompositeRisk"],
    facts: [
      { name: "announcement_status", value: "consultation_draft" },
      { name: "legal_effect", value: "not_effective" },
    ],
    interpretations: [
      {
        statement: "기존 위험 분류만으로 거래 영향을 신뢰성 있게 표현할 수 없습니다.",
        conditions: ["정식 법령 확인", "통화·결제 정의 확인", "새 온톨로지 검토"],
        confidence: 0.28,
      },
    ],
    evidenceIds: ["EVD-DEMO-NOVEL-2026-07-31"],
    sourceReliability: 0.9,
    extractionConfidence: 0.86,
    participants: ["미등록 다자 항만위원회"],
    properties: {
      requiresOntologyExtension: true,
      fixtureNotice: "판단 보류 경로를 검증하는 합성 fixture입니다.",
    },
  },
};

export function createDemoArtifact(scenario: DemoScenarioSummary["id"]): SourceArtifact {
  const candidate = structuredClone(candidates[scenario]);
  const artifactId = `ART-DEMO-${scenario.toUpperCase()}-20260731`;
  const content = JSON.stringify(candidate);
  return {
    artifactId,
    sourceUrl: `fixture://tradegraph/${scenario}`,
    publisher: scenario === "employment" ? "Demo Bureau of Labor Statistics" : "TradeGraph Demo",
    sourceType: "internal_demo",
    publishedAt: candidate.releasedAt,
    collectedAt: "2026-07-31T23:59:00+09:00",
    content,
    contentHash: createHash("sha256").update(content).digest("hex"),
    sourceReliability: candidate.sourceReliability,
    evidenceId: candidate.evidenceIds[0],
    structuredEvent: candidate,
  };
}

export function isDemoScenario(value: string): value is DemoScenarioSummary["id"] {
  return demoScenarios.some((scenario) => scenario.id === value);
}
