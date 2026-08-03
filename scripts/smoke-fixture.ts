/**
 * 스모크·실험 공용 픽스처.
 *
 * ★ 점수와 요인은 lib/risk/engine.ts 의 산식·data/risk/weights.yaml 의 상수와 맞춘다.
 *   손으로 그럴듯한 숫자를 적으면 편차 측정의 기준선 자체가 허구가 된다 —
 *   실제로 document(medium 1건=10점)를 30, liquidity(78/120=65점)를 41 로 적어
 *   두 축의 편향을 20점 넘게 잘못 쟀다.
 *
 * 규칙 엔진이 7축 전부 판정한 상태를 손으로 만든 것이다. 근거 ID 는
 * lib/risk/engine.ts 가 실제로 발급하는 값과 같다 — 사실 팩 생성과 근거 대조가
 * 프로덕션과 같은 경로를 타야 실험 결과가 의미를 갖는다.
 */
import type { DealTwin, RiskProfile } from "../lib/models/deal-twin";

export const TWIN = {
  identity: {
    dealId: "SMOKE-1",
    direction: "export",
    counterpartyCountry: "VN",
  },
  commercial: {
    contractAmount: { amount: 500000, currency: "USD" },
    paymentMethod: "OA",
    latestShipmentDate: "2026-08-15",
    expectedPaymentDate: "2026-11-01",
  },
} as unknown as DealTwin;

/** 규칙 엔진이 7축 전부 판정한 상태 — 근거 ID 는 engine.ts 가 실제로 쓰는 값이다 */
export const REFERENCE = {
  axes: [
    {
      axis: "fx",
      score: 62.4,
      level: "medium",
      abstained: false,
      abstainReason: null,
      confidence: 0.9,
      dataQualityNotes: ["자연헤지 상계 전 계약금액 기준입니다."],
      provenance: [],
      topFactors: [
        { name: "만기(92일) 환율 변동성 4.2%", contribution: 0.7, direction: "increase", evidenceIds: ["FX-VOL"] },
        { name: "순노출 비중 100%", contribution: 1, direction: "increase", evidenceIds: ["EXPOSURE-NET"] },
      ],
    },
    {
      axis: "country",
      score: 48,
      level: "medium",
      abstained: false,
      abstainReason: null,
      confidence: 0.85,
      dataQualityNotes: [],
      provenance: [],
      topFactors: [
        { name: "K-SURE 국가신용등급 D급 (7단계 중 4)", contribution: 0.55, direction: "increase", evidenceIds: ["KSURE-GRADE"] },
      ],
    },
    {
      axis: "counterparty",
      score: 55,
      level: "medium",
      abstained: false,
      abstainReason: null,
      confidence: 0.7,
      dataQualityNotes: ["신규 거래처로 내부 거래 이력이 없습니다."],
      provenance: [],
      topFactors: [
        { name: "신용위험지수 상위 30% 구간", contribution: 0.6, direction: "increase", evidenceIds: ["KSURE-RISK-INDEX"] },
        { name: "신규 거래처", contribution: 0.3, direction: "increase", evidenceIds: ["DEAL-INTAKE"] },
      ],
    },
    {
      axis: "settlement",
      score: 72,
      level: "high",
      abstained: false,
      abstainReason: null,
      confidence: 0.95,
      dataQualityNotes: [],
      provenance: [],
      topFactors: [
        { name: "결제방식 OA(사후송금) — 은행 지급확약 없음", contribution: 0.8, direction: "increase", evidenceIds: ["RULE-SETTLEMENT"] },
        { name: "테너 78일", contribution: 0.4, direction: "increase", evidenceIds: ["DEAL-INTAKE"] },
      ],
    },
    {
      axis: "document",
      score: 10,
      level: "low",
      abstained: false,
      abstainReason: null,
      confidence: 0.8,
      dataQualityNotes: [],
      provenance: [],
      topFactors: [
        { name: "MEDIUM 불일치 1건", contribution: 0.1, direction: "increase", evidenceIds: ["DOC-RULES"] },
      ],
    },
    {
      axis: "liquidity",
      score: 65,
      level: "high",
      abstained: false,
      abstainReason: null,
      confidence: 1,
      dataQualityNotes: ["기준: 120일 공백을 100점으로 환산합니다."],
      provenance: [],
      topFactors: [
        { name: "선적 후 결제까지 78일 자금 공백", contribution: 0.65, direction: "increase", evidenceIds: ["DEAL-INTAKE"] },
      ],
    },
    {
      axis: "compliance",
      score: 22,
      level: "low",
      abstained: false,
      abstainReason: null,
      confidence: 0.9,
      dataQualityNotes: [],
      provenance: [],
      topFactors: [
        { name: "OFAC 제재명단 정확 일치 없음", contribution: 0, direction: "decrease", evidenceIds: ["OFAC-SCREEN"] },
        { name: "고위험 등급 국가 아님", contribution: 0.2, direction: "increase", evidenceIds: ["KSURE-GRADE"] },
      ],
    },
  ],
  overallScore: 47.3,
  overallLevel: "medium",
  assessedAxes: 7,
  abstainedAxes: 0,
  hardBlocks: [],
  computedAt: new Date().toISOString(),
} as unknown as RiskProfile;
