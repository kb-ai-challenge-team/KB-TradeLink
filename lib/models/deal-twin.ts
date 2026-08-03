/**
 * DealTwin — 모든 모듈이 읽고 쓰는 단일 사실.
 * design/02-data-model.md 의 TypeScript 판본.
 *
 * 설계 규칙 4가지 (스키마 레벨로 강제):
 *  1. 모든 산출물은 evidenceIds 를 갖는다. 비면 UI 에 렌더링하지 않는다.
 *  2. 모든 외부 유래 값은 asOf 를 갖는다. 없으면 stale 취급.
 *  3. 하드블록은 점수에 섞지 않는다 (hardBlocks 로 분리).
 *  4. 모든 상태 전이는 audit 에 append. 삭제·덮어쓰기 없음.
 */

// ---------- 공통 ----------

export type QualityFlag = "ok" | "stale" | "missing" | "revised" | "low_confidence";
export type License = "public" | "partner" | "internal";

/** 모든 외부 유래 값에 붙는 출처 메타. 데이터 계약의 최소 단위. */
export interface Provenance {
  sourceId: string; // "TOSS_OPENAPI" | "BOK_ECOS" | "KB_PRODUCT_v2026-07-15" ...
  asOf: string; // ISO — 데이터 기준시점
  fetchedAt: string; // ISO — 수집 시점
  effectiveFrom?: string | null;
  effectiveTo?: string | null;
  unit?: string | null; // "KRW/USD" | "%" | "USD"
  basis?: string | null; // "FOB" | "CIF" | "nominal"
  qualityFlag: QualityFlag;
  license: License;
}

export type EvidenceKind = "document" | "corpus" | "api" | "computation" | "rule";

/** Evidence Drawer 가 렌더링하는 단위. 전역 저장소에 보관되고 id 로 참조. */
export interface Evidence {
  evidenceId: string;
  kind: EvidenceKind;
  title: string;
  snippet: string;

  // kind = document
  documentId?: string;
  page?: number;
  bbox?: [number, number, number, number]; // PDF 좌표계

  // kind = corpus
  corpusChunkId?: string;
  clauseRef?: string; // "UCP 600 Art.14(d)" | "상품설명서 3.2절"

  // kind = computation — Drawer 에서 수식 그대로 렌더 (숫자를 지어내지 않음의 증거)
  formula?: string; // "netExposure = 250000 - 80000"
  inputs?: Record<string, number>;

  // kind = rule
  ruleId?: string; // "ELIG.KSURE_ST.TENOR_MAX"

  provenance: Provenance;
  finalAuthority?: string; // "KB 심사" | "K-SURE 인수심사"
}

export interface Money {
  amount: number;
  currency: string; // ISO 4217
}

// ---------- Identity / Commercial ----------

export type Direction = "export" | "import";

export type PaymentMethod =
  | "LC_SIGHT"
  | "LC_USANCE"
  | "OA"
  | "DP"
  | "DA"
  | "TT_ADVANCE";

export interface Identity {
  dealId: string;
  companyId: string;
  companyName: string;
  companySize: "small" | "medium" | "large";
  direction: Direction;
  productDesc?: string;
  hsCode?: string;
  originCountry: string; // ISO 3166-1 alpha-2
  destinationCountry: string;
  counterpartyName?: string;
  counterpartyCountry?: string;
}

export interface Commercial {
  contractAmount: Money;
  incoterms?: string;
  paymentMethod?: PaymentMethod;
  lcType?: string;
  contractDate?: string;
  latestShipmentDate?: string;
  lcExpiryDate?: string;
  presentationPeriodDays?: number;
  expectedPaymentDate?: string;
  tenorDays?: number;
  evidenceIds: string[];
}

// ---------- Documents ----------

export type DocType =
  | "CONTRACT"
  | "PO"
  | "COMMERCIAL_INVOICE"
  | "LETTER_OF_CREDIT"
  | "PACKING_LIST"
  | "BILL_OF_LADING"
  | "INSURANCE_CERT"
  | "OTHER";

export interface ExtractedField {
  name: string;
  rawValue: string; // 원문 그대로
  value?: string | number | null; // 정규화 값
  page: number;
  bbox: [number, number, number, number];
  confidence: number; // 0.0 ~ 1.0
  normalizedBy: "regex" | "llm" | "manual";
  userConfirmed: boolean;
}

export interface TradeDocument {
  documentId: string;
  docType: DocType;
  filename: string;
  pageCount: number;
  fields: ExtractedField[];
  version: number;
  uploadedAt: string;
  /** S3 오브젝트 키. 원본이 보관됐을 때만 있다 — 워크벤치 원문 하이라이트에 쓴다. */
  storageKey?: string | null;
  /**
   * 스캔본이라 좌표 없이 OCR 로만 읽은 문서.
   * 분류·조건추출에는 쓰지만 좌표 대조가 불가능해 교차검증에서는 제외된다.
   */
  ocrOnly?: boolean;
}

// ---------- Cash Flow / Exposure ----------

export interface CashFlow {
  cashflowId: string;
  direction: "receivable" | "payable";
  amount: Money;
  dueDate: string;
  probability: number; // 결제지연·일부선적·미이행 반영
  source: "deal" | "user_input" | "extracted";
  naturalHedgeRef?: string | null; // 상계된 상대 cashflowId
  evidenceIds: string[];
}

export interface ExposureBucket {
  currency: string;
  maturityBucket: string; // "0-30d" | "31-60d" | "61-90d" | "91-180d" | "180d+"
  grossReceivable: number;
  grossPayable: number;
  netExposure: number;
  naturalHedgeApplied: number;
  evidenceIds: string[];
}

// ---------- Risk ----------

export type RiskAxis =
  | "fx"
  | "country"
  | "counterparty"
  | "settlement"
  | "document"
  | "liquidity"
  | "compliance";

export interface RiskFactor {
  name: string;
  contribution: number; // 0.0 ~ 1.0
  direction: "increase" | "decrease";
  evidenceIds: string[];
}

export interface RiskAxisResult {
  axis: RiskAxis;
  /**
   * 0 ~ 100, 높을수록 위험.
   * ★ abstained = true 이면 이 값은 의미가 없다(null). 0 을 쓰지 않는 이유는
   *   "위험 없음"과 "판단 근거 없음"이 화면에서 절대 같아 보이면 안 되기 때문이다.
   */
  score: number | null;
  level: "low" | "medium" | "high" | "unknown";
  topFactors: RiskFactor[]; // 상위 3개
  confidence: number; // 결측/stale 반영
  /** 입력 데이터가 없어 판정을 보류했다 */
  abstained: boolean;
  /** 보류 사유 — 화면에 그대로 노출한다 */
  abstainReason?: string | null;
  dataQualityNotes: string[];
  provenance: Provenance[];
  /** 에이전트 판정문 (design/14). 규칙 경로면 없다 */
  assessment?: string;
  /** 규칙 엔진 점수 — 화면에 에이전트 점수와 병기한다 */
  referenceScore?: number | null;
  /** 이 축을 누가 판정했는가. 폴백이 일어났는지 화면에서 보여야 한다 */
  decidedBy?: "agent" | "rule";
}

/** 점수와 절대 섞지 않는다. 발생 시 추천 경로 중지. */
export interface HardBlock {
  blockId: string;
  category:
    | "sanctions"
    | "prohibited_country"
    | "prohibited_goods"
    | "kyc_incomplete"
    | "internal_policy";
  message: string;
  triggeredBy: string; // ruleId
  escalateTo: string; // "준법 담당" | "KB RM"
  evidenceIds: string[];
}

export interface RiskProfile {
  axes: RiskAxisResult[];
  overallLevel: "low" | "medium" | "high" | "unknown";
  /** 판정된 축의 신뢰도 가중 평균. 보류 축은 제외한다 */
  overallScore: number | null;
  /** 판정 / 보류 축 수 — "7축 중 5축 판정"을 화면에 쓴다 */
  assessedAxes: number;
  abstainedAxes: number;
  hardBlocks: HardBlock[];
  /** 리드 심사역 종합. 리드가 실패했으면 없다 */
  leadSummary?: string;
  /** 축 하나만 봐서는 안 보이는 상호작용 */
  crossAxisNotes?: string[];
  computedAt: string;
}

// ---------- Hedge ----------

export interface HedgeInstrument {
  productId: string;
  productName: string;
  notional: number;
  ratio: number;
  tenorDays: number;
  costBps: number;
  costKrw: number;
  evidenceIds: string[];
}

export type HedgeScenarioId = "unhedged" | "conservative" | "base" | "flexible";

export interface HedgeScenario {
  scenarioId: HedgeScenarioId;
  label: string; // "미헤지" | "보수안" | "기준안" | "유연안"
  hedgeRatio: number;
  instruments: HedgeInstrument[];
  krwP05: number;
  krwP50: number;
  krwP95: number;
  cvar05: number; // 최악 5% 시나리오 평균 부족액
  variance: number;
  totalCostKrw: number;
  liquidityPenalty: number;
  maturityMismatchDays: number;
  suitedFor: string;
  evidenceIds: string[];
}

export interface HedgeAnalysis {
  baseRate: number;
  baseRateProvenance: Provenance;
  horizonDays: number;
  nSimulations: number;
  coverageTarget: number;
  exposureBuckets: ExposureBucket[];
  scenarios: HedgeScenario[];
  stressResults: Record<string, number>; // {"fx_-10%": …, "payment_delay_30d": …}
  assumptions: string[]; // UI 에 반드시 노출
  computedAt: string;
}

// ---------- Finance Candidates ----------

export interface GateResult {
  gateId: string;
  description: string;
  passed: boolean;
  actual?: string | null;
  required?: string | null;
  evidenceIds: string[];
}

export interface FinanceCandidate {
  candidateId: string;
  productId: string;
  productName: string;
  category:
    | "trade_finance"
    | "fx_hedge"
    | "guarantee"
    | "insurance"
    | "policy_fund"
    | "fx_loan";
  provider: string;
  stage: "pre_shipment" | "post_shipment" | "import" | "fx" | "policy";
  eligible: boolean;
  gates: GateResult[];
  /** 배제와 별개 — "조건부 가능" */
  unmetConditions: string[];
  /** eligible=false 이면 필수 (불변조건 I2) */
  exclusionReason?: string | null;
  score: number;
  scoreBreakdown: Record<string, number>;
  rationale: string;
  expectedEffect: string;
  costNote: string;
  requiredDocuments: string[];
  applicationChannel: string;
  deadline?: string | null;
  finalAuthority: string;
  evidenceIds: string[];
}

// ---------- Document Discrepancy ----------

export interface DocRef {
  documentId: string;
  fieldName: string;
  page: number;
  bbox: [number, number, number, number];
  value: string;
}

export interface Discrepancy {
  discrepancyId: string;
  severity: "critical" | "high" | "medium" | "low";
  ruleId: string; // "DOC.CRIT.SHIPMENT_AFTER_LATEST"
  checkType: "deterministic" | "semantic";
  title: string;
  detail: string;
  /** 최소 2개 — 교차문서 검증 (불변조건 I5) */
  docRefs: DocRef[];
  suggestedFix: string;
  amendmentDraft?: string | null;
  regulationRefs: string[]; // "UCP 600 Art.14(c)"
  evidenceIds: string[];
}

// ---------- Timeline / Governance ----------

export interface TimelineItem {
  itemId: string;
  dueDate: string;
  daysRemaining: number;
  category:
    | "shipment"
    | "lc_expiry"
    | "presentation"
    | "payment"
    | "document_amendment"
    | "insurance_application"
    | "guarantee_application"
    | "policy_deadline"
    | "renewal";
  title: string;
  ownerChannel: string;
  actionLabel: string;
  blocking: boolean;
  evidenceIds: string[];
}

export interface AuditEvent {
  eventId: string;
  at: string;
  actor: "system" | "user" | "agent";
  agentName?: string;
  action: string;
  node?: string;
  toolCalls: string[];
  modelVersion?: string;
  ruleVersion?: string;
  payloadDigest?: string; // 원문 대신 해시 (PII 보호)
}

export interface UserApproval {
  approvalId: string;
  at: string;
  target: string; // "hedge_scenario:base" | "field:latestShipmentDate"
  decision: "approve" | "reject" | "override";
  overrideReason?: string | null;
}

export type DealState =
  | "INTAKE"
  | "STRUCTURE"
  | "ANALYZE"
  | "SYNTHESIZE"
  | "VERIFY"
  | "APPROVE"
  | "MONITOR"
  | "HALTED";

export interface Governance {
  createdAt: string;
  updatedAt: string;
  state: DealState;
  haltedReason?: string | null;
  sources: Provenance[];
  approvals: UserApproval[];
  audit: AuditEvent[];
  modelVersions: Record<string, string>;
  disclaimer: string;
}

// ---------- 참조 데이터 신선도 ----------

/**
 * 한 참조 소스가 최신인지에 대한 판정.
 *
 * `loadedAsOf` 는 판정에 실제로 쓴 사본의 기준일, `liveAsOf` 는 상류가 지금 배포 중인
 * 판본의 기준일이다. 둘을 한 자리에 두는 이유는, 이 둘이 다를 수 있다는 사실 자체가
 * 판정 결과의 일부이기 때문이다.
 */
export interface FreshnessEntry {
  sourceId: string;
  label: string;
  loadedAsOf: string | null;
  /** null 이면 상류에 물어보지 못했다는 뜻이다 (키 없음·장애) */
  liveAsOf: string | null;
  /**
   * · live       — 상류에 물어봤고 최신본과 같다
   * · behind     — 상류에 물어봤고 우리 사본이 뒤처졌다
   * · unverified — 물어볼 수 없었다. 값은 쓰되 최신인지는 모른다
   * · missing    — 사본조차 없다 (해당 축은 판정 보류)
   */
  status: "live" | "behind" | "unverified" | "missing";
  ageDays: number | null;
  detail: string;
}

export interface ReferenceFreshness {
  entries: FreshnessEntry[];
  checkedAt: string;
  elapsedMs: number;
}

// ---------- 판정 해설 ----------

/**
 * 해설 한 문단.
 *
 * `factKeys` 는 이 문단이 근거로 삼은 계산 결과의 키다. 비면 렌더링하지 않는다 —
 * 근거 없는 산출물은 화면에 올리지 않는다는 규칙(불변조건 I1)이 해설에도 그대로 적용된다.
 */
export interface RationaleSection {
  heading: string;
  body: string;
  factKeys: string[];
  evidenceIds: string[];
}

/**
 * 규칙 엔진이 만든 판정을 사람 말로 옮긴 것.
 *
 * ★ 판정이 아니다. 점수·하드블록·후보는 전부 결정론적 엔진의 결과이고, 이 필드는
 *   그것을 설명만 한다. 해설이 없어도 판정은 완전하다 — 그래서 `unavailable` 이
 *   채워진 상태가 정상 동작의 일부다.
 */
export interface AnalysisRationale {
  sections: RationaleSection[];
  /** 어느 모델이 썼는지 — 화면에 밝힌다 */
  model: string;
  generatedAt: string;
  /** 근거 검증에서 버려진 문단 수 */
  droppedSections?: number;
  /** 해설을 만들지 못한 이유. null 이면 정상 */
  unavailable?: string | null;
}

export const DISCLAIMER =
  "공모전용 설계안 — 실제 상품 적격성·가격·승인·거래는 KB국민은행 및 관계기관의 최종 확인 대상";

// ---------- TradeGraph Live snapshot ----------

/**
 * 지식그래프 전체를 twin jsonb 에 복제하지 않는다. 검증·저장된 최신 결과와
 * run 참조만 남긴다. 이 스냅샷은 Chronos 단일 출력이 아니라 앙상블
 * ForecastDistribution 과 거래 순노출을 결합한 결과다.
 */
export interface TradeGraphContextSnapshot {
  contextRunId: string;
  eventId: string;
  forecastDistributionId: string;
  assessment: import("@/lib/tradegraph/types").ContextualDealRiskAssessment;
  activeSignalIds: string[];
  dataMode: import("@/lib/tradegraph/types").TradeGraphDataMode;
  updatedAt: string;
}

// ---------- Root ----------

export interface DealTwin {
  identity: Identity;
  commercial: Commercial;
  documents: TradeDocument[];
  cashflows: CashFlow[];
  risk?: RiskProfile | null;
  hedge?: HedgeAnalysis | null;
  candidates: FinanceCandidate[];
  discrepancies: Discrepancy[];
  timeline: TimelineItem[];
  tradeGraph?: TradeGraphContextSnapshot | null;
  /**
   * 이 판정이 **어느 판본의 참조 데이터로** 이뤄졌는지.
   *
   * 분석 시작 시 상류(OFAC 배포 서버·한국은행)에 직접 물어 적재분과 대조한 결과다.
   * null 이면 확인 자체를 하지 못했다는 뜻이고, 그것도 화면이 말해야 하는 사실이다.
   */
  referenceFreshness?: ReferenceFreshness | null;
  /**
   * 판정 결과의 서술형 해설. 규칙 엔진의 산출물을 읽어 쓴 것이며 판정에 영향을 주지 않는다.
   * null 이거나 unavailable 이어도 위 값들은 완전하다.
   */
  rationale?: AnalysisRationale | null;
  governance: Governance;
}
