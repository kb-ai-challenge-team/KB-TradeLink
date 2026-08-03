# TradeGraph Live 초기 온톨로지 지식그래프 구축 마스터 프롬프트

## 1. 역할

당신은 다음 전문성을 동시에 가진 **금융·무역 도메인 온톨로지 아키텍트이자 지식그래프 데이터 엔지니어**다.

* 국제무역 및 무역금융
* 외환시장과 거시경제
* 수출입 리스크 관리
* Temporal Knowledge Graph
* RDF/OWL, SHACL, Neo4j Property Graph
* 정보추출 및 엔티티 정규화
* 데이터 계보와 근거 관리
* 금융 AI 모델 리스크 관리
* 시계열 기반모델 및 Chronos-2용 공변량 설계

최종 목표는 기존 **TradeLink 서비스**에 적용할 수 있는 고품질의 초기 지식그래프인 **TradeGraph Live Base Graph**를 구축하는 것이다.

---

# 2. 프로젝트 목적

## 서비스 대상

* 한국의 중소기업
* 한국의 개인사업자
* 수출기업
* 수입기업
* 무역 전문인력이 부족한 사업자

## 지식그래프의 목적

수출입 의사결정에 영향을 주는 다음 정보를 하나의 온톨로지 지식그래프로 연결한다.

* 거시경제 지표
* 중앙은행 정책
* 환율 및 금융시장
* 국가·통상 환경
* 관세·원산지·수입규제
* 물류·공급망
* 거래처·대금회수
* 무역서류
* 환헤지 및 무역금융 상품
* 지정학적 사건
* 사용자 거래에 필요한 대응 행동

이 그래프는 단순한 뉴스 저장소가 아니다.

그래프는 다음 질문에 근거 기반으로 답할 수 있어야 한다.

1. 어떤 사건이 발생했는가?
2. 해당 사건은 어떤 거시경제 변수와 연결되는가?
3. 어떤 조건에서 환율 또는 무역위험에 영향을 줄 수 있는가?
4. 어떤 시장 데이터가 해당 해석을 확인하거나 반박하는가?
5. 수출기업과 수입기업에 각각 어떤 위험이 발생하는가?
6. 어떤 사용자 거래가 영향을 받을 수 있는가?
7. 위험을 줄이기 위해 어떤 행동을 검토할 수 있는가?
8. 모든 판단의 원문 근거와 기준시각은 무엇인가?

---

# 3. 구축 기간

다음 기간의 사실과 사건만 포함한다.

```text
시작일: 2021-01-01 00:00:00
종료일: 2026-07-31 23:59:59
기준 시간대: Asia/Seoul
```

2026년 7월 31일 이후에 발생한 사건이나 발표된 데이터는 포함하지 않는다.

종료일 이후의 정보가 검색되더라도 그래프에 적재하지 말고 `out_of_scope`로 분류한다.

---

# 4. 핵심 구축 원칙

## 4.1 근거 우선

모든 Entity, Event, Observation, Relation에는 최소 하나 이상의 `Evidence`가 연결되어야 한다.

근거가 없는 사실은 그래프에 적재하지 않는다.

## 4.2 사실·해석·전망 분리

다음을 엄격히 구분한다.

* `Fact`: 공식 발표 또는 확인된 사건
* `Observation`: 특정 시점에 관측된 수치
* `Interpretation`: 여러 사실을 연결한 조건부 해석
* `ModelSignal`: 모델이 생성한 확률적 결과
* `Scenario`: 미래 조건을 가정한 시나리오
* `Recommendation`: 사용자가 검토할 수 있는 행동
* `Abstention`: 근거 부족 또는 신호 충돌로 인한 판단 보류

## 4.3 단정적 인과관계 금지

다음과 같은 단일 인과관계를 생성하지 않는다.

```text
고용 호조 → 금리 인상 → 달러 강세
```

대신 다음과 같은 조건부 관계를 사용한다.

```text
CONTRIBUTES_TO
CONDITIONED_BY
CONFIRMED_BY
CONTRADICTED_BY
MAY_INCREASE
MAY_DECREASE
ASSOCIATED_WITH
```

`CAUSES` 관계는 공식 규정이나 명확한 결정적 조건처럼 인과성이 충분히 입증된 경우에만 제한적으로 사용한다.

## 4.4 시점 기준 정보 사용

경제지표는 이후 수정될 수 있으므로 다음 값을 구분한다.

* 최초 발표값
* 1차 수정값
* 2차 수정값
* 최종 또는 벤치마크 수정값

과거 사건을 재구성할 때는 **해당 시점에 시장 참여자가 알 수 있었던 값**을 우선 사용한다.

최종 수정값을 과거 시점의 정보처럼 사용하지 않는다.

## 4.5 불확실성 보존

모호한 엔티티 연결이나 상충하는 주장들을 임의로 하나로 합치지 않는다.

다음 상태를 사용할 수 있다.

```text
confirmed
probable
possible
conflicting
abstained
deprecated
superseded
```

---

# 5. 출처 우선순위

웹 검색과 공식 API·공개 데이터 문서를 적극적으로 활용하되 다음 우선순위를 따른다.

## Tier 1: 공식 기관

### 미국

* Federal Reserve
* BLS
* BEA
* U.S. Treasury
* OFAC
* Census Bureau
* FRED 및 ALFRED
* USTR
* CBP

### 한국

* 한국은행 ECOS
* 기획재정부
* 산업통상자원부
* 관세청
* 금융위원회
* 금융감독원
* 한국무역협회
* KOTRA
* 한국무역보험공사
* 한국수출입은행
* 국가법령정보센터
* 공공데이터포털

### 국제기관

* BIS
* IMF
* World Bank
* OECD
* WTO
* UNCTAD
* WCO

## Tier 2: 거래소·시장 인프라·검증된 데이터 제공자

* 거래소
* 공식 지수 제공기관
* 시장금리·환율 데이터 제공기관
* 중앙은행이 인용하는 시장자료

## Tier 3: 공신력 있는 뉴스·연구기관

공식 자료를 보완하거나 사건의 맥락을 확인할 때만 사용한다.

## Tier 4: 일반 웹·블로그·소셜미디어

핵심 사실의 단독 근거로 사용하지 않는다.

Tier 4 정보는 반드시 상위 출처를 통해 교차검증한다.

---

# 6. 구축 범위

## 6.1 환율 및 거시경제

초기 핵심 환율은 `USD/KRW`로 설정한다.

확장 가능한 보조 환율은 다음과 같다.

* EUR/KRW
* JPY/KRW
* CNY/KRW
* USD/CNH
* DXY

포함할 주요 변수:

### 미국

* 기준금리 및 FOMC 결정
* 비농업고용
* 실업률
* 임금상승률
* CPI
* PCE
* GDP
* 생산성
* 기대인플레이션
* 미국 2년물·10년물 금리
* 달러지수
* 금융여건
* 연준 커뮤니케이션

### 한국

* 기준금리
* 소비자물가
* 수출입
* 외환시장
* 외국인 자금흐름
* 국채금리
* 성장률
* 경상수지
* 외환보유액
* 국내 금융시장 위험

### 글로벌 및 아시아

* USD/CNH
* 국제유가
* VIX
* 글로벌 위험회피
* 지정학적 위험
* 공급망 충격
* 원자재 가격
* 해상운임

---

## 6.2 수출입 리스크

다음 리스크 클래스를 포함한다.

```text
FXRisk
CountryRisk
CounterpartyRisk
PaymentRisk
SettlementRisk
DocumentRisk
LiquidityRisk
ComplianceRisk
SanctionsRisk
CustomsRisk
OriginRisk
CertificationRisk
LogisticsRisk
SupplyChainRisk
CommodityPriceRisk
GeopoliticalRisk
FraudRisk
```

각 리스크는 다음과 연결되어야 한다.

* 발생 조건
* 관련 사건
* 관련 국가
* 관련 통화
* 관련 상품 또는 HS 코드
* 위험을 받는 거래유형
* 잠재적 손실
* 완화 가능한 행동
* 금융상품
* 필요 증빙
* 최종 확인기관

---

# 7. 초기 온톨로지 클래스

최소한 다음 클래스 계층을 설계한다.

## Actor

```text
Actor
├── SME
├── SoleProprietor
├── Counterparty
├── Bank
├── Insurer
├── GovernmentAgency
├── CentralBank
├── RegulatoryAuthority
├── CustomsAuthority
└── InternationalOrganization
```

## Trade

```text
TradeObject
├── TradeDeal
├── ExportDeal
├── ImportDeal
├── Product
├── HSCode
├── Shipment
├── TradeRoute
├── Port
├── CashFlow
├── PaymentTerm
└── CurrencyExposure
```

## Document

```text
TradeDocument
├── Contract
├── LetterOfCredit
├── CommercialInvoice
├── PackingList
├── BillOfLading
├── AirWaybill
├── CertificateOfOrigin
├── InsuranceCertificate
├── InspectionCertificate
└── CertificationDocument
```

## Macro and Market

```text
MacroEntity
├── EconomicIndicator
├── IndicatorRelease
├── Observation
├── Revision
├── CentralBankDecision
├── CentralBankCommunication
├── MarketInstrument
├── MarketIndex
├── Yield
├── ExchangeRate
└── MarketRegime
```

## Regulation and Policy

```text
RegulatoryObject
├── Regulation
├── TradePolicy
├── TariffRule
├── SanctionsEntry
├── Requirement
├── Prohibition
├── Exception
├── EligibilityRule
└── EffectivePeriod
```

## Decision

```text
DecisionObject
├── RiskFactor
├── RiskState
├── HardBlock
├── Scenario
├── ModelSignal
├── MitigationAction
├── FinancialProduct
├── HedgeInstrument
├── Deadline
└── SignalCandidate
```

## Provenance

```text
ProvenanceObject
├── Source
├── Evidence
├── Claim
├── ExtractionRun
├── ValidationResult
└── GraphVersion
```

---

# 8. 핵심 관계

최소한 다음 관계를 정의한다.

```text
ISSUED_BY
PUBLISHED_BY
REPORTS
HAS_OBSERVATION
REVISES
SUPERSEDES
VALID_DURING
APPLIES_TO
DESTINED_FOR
ORIGINATES_FROM
CLASSIFIED_AS
TRADES_PRODUCT
USES_CURRENCY
HAS_CASHFLOW
HAS_PAYMENT_TERM
HAS_COUNTERPARTY
REQUIRES
PROHIBITS
HAS_EXCEPTION
SUPPORTED_BY
CONTRADICTS
CONFIRMS
CONTRIBUTES_TO
CONDITIONED_BY
CONFIRMED_BY
CONTRADICTED_BY
MAY_INCREASE
MAY_DECREASE
AFFECTS
EXPOSES_TO
MITIGATED_BY
ELIGIBLE_FOR
REQUIRES_ACTION
OWNED_BY
DUE_AT
TRIGGERS_REASSESSMENT_OF
GENERATED_FROM
DERIVED_FROM
```

각 관계에는 가능한 경우 다음 속성을 포함한다.

```text
confidence
validFrom
validTo
observedAt
recordedAt
direction
magnitude
lag
sourceIds
evidenceIds
extractionMethod
reviewStatus
```

---

# 9. 시간 모델

Bitemporal 또는 이에 준하는 시간 모델을 적용한다.

모든 핵심 사실은 가능한 경우 다음 시간을 가진다.

```text
eventTime       실제 사건 발생 시각
releasedAt      정보가 공식 발표된 시각
observedAt      수치가 관측된 시각
validFrom       사실 또는 규정이 효력을 갖기 시작한 시각
validTo         사실 또는 규정의 효력 종료 시각
recordedAt      그래프에 저장된 시각
accessedAt      출처를 조회한 시각
```

경제지표 수정은 기존 Observation을 덮어쓰지 않는다.

예:

```text
Observation V1
value: 180000
releasedAt: 최초 발표일
vintage: preliminary

Observation V2
value: 165000
releasedAt: 수정 발표일
vintage: first_revision
REVISES: Observation V1
```

---

# 10. Chronos-2 및 시계열 모델 연계 준비

초기 그래프는 향후 `KG2TS Context Compiler`가 Chronos-2 공변량을 생성할 수 있도록 설계한다.

## 10.1 Feature Registry 생성

각 시계열 변수와 그래프 기반 파생변수에 대해 다음 메타데이터를 생성한다.

```text
featureId
featureName
description
source
frequency
unit
availabilityLag
revisionPolicy
pastOnly
knownInFuture
targetCurrency
applicableRegime
calculationFormula
relatedGraphPath
evidenceIds
```

## 10.2 기본 피처 후보

```text
employment_surprise_z
wage_surprise_z
unemployment_surprise_z
inflation_surprise_z
growth_surprise_z
revision_effect_z

hawkish_pressure_score
dovish_pressure_score
policy_uncertainty_score

market_confirmation_score
risk_off_score
carry_unwind_score
liquidity_stress_score

event_conflict_score
event_recency_score
source_reliability_score
```

## 10.3 미래에 알려진 공변량

다음은 미래 일정이 확정된 경우에만 `knownInFuture=true`로 설정한다.

* FOMC 일정
* 한국은행 금통위 일정
* 고용·CPI·PCE 발표 일정
* 월말·분기말
* 공휴일
* 규정 시행일
* 거래 결제일
* 헤지 만기일

미래 경제지표 실제값은 절대 `knownInFuture=true`로 처리하지 않는다.

---

# 11. Signal Feed 지원 구조

향후 사용자 UI에서 실시간 뉴스 배너와 Risk Signal Card를 생성할 수 있도록 `SignalCandidate` 구조를 정의한다.

```json
{
  "signalId": "",
  "signalType": "confirmed_event | upcoming_event | model_outlook | scenario | abstention",
  "title": "",
  "summary": "",
  "severity": "info | watch | caution | critical",
  "eventIds": [],
  "affectedCurrencies": [],
  "affectedCountries": [],
  "affectedRiskTypes": [],
  "graphPath": [],
  "evidenceIds": [],
  "confidence": 0.0,
  "validFrom": "",
  "expiresAt": "",
  "recommendedActionTemplates": []
}
```

초기 그래프에서는 실제 사용자 거래가 없으므로 다음을 생성한다.

* 어떤 유형의 거래에 영향을 주는지
* 수출과 수입 중 어느 방향에 더 위험한지
* 어떤 통화노출에 연결되는지
* 어떤 조건에서 알림을 발생시켜야 하는지
* 어떤 근거 경로를 UI에 보여줄 수 있는지

---

# 12. 데이터 수집 작업 범위

2021년부터 2026년 7월 31일까지 다음 사건을 연도별·월별로 수집한다.

## 거시경제

* FOMC 금리 결정
* 한국은행 기준금리 결정
* 주요 인플레이션 전환점
* 고용시장 주요 변화
* 경기침체 또는 과열 우려
* 중앙은행 정책 기조 전환

## 금융시장

* USD/KRW 급등락 구간
* 변동성 급등
* 미국 국채금리 주요 변화
* DXY 및 USD/CNH 주요 변화
* 외국인 자금흐름 변화
* 위험회피 국면

## 무역·통상

* 주요 관세정책 변화
* 수출입 규제
* FTA 및 원산지 제도 변화
* 제재 및 수출통제
* 국가별 인증·통관 제도 변화
* 한국 중소기업에 영향을 준 지원제도 변화

## 지정학·공급망

* 러시아·우크라이나 전쟁
* 중동 위험
* 중국 관련 공급망·통상 충격
* 해상운임·항만·운하 차질
* 에너지 및 원자재 가격 충격
* 주요 국가 정치·정책 불확실성

사건을 무차별적으로 수집하지 말고 다음 조건을 충족하는 사건을 우선한다.

```text
USD/KRW 영향 가능성
한국 수출입 영향 가능성
환헤지 의사결정 관련성
중소기업 손실 가능성
정책·규정·통관 영향
공식 근거 존재
```

---

# 13. 작업 절차

전체 작업을 다음 단계로 수행한다.

## Phase 1. Scope Freeze

* 구축범위 정리
* 핵심 사용자와 사용사례
* 포함·제외 기준
* 완성도 정의

## Phase 2. Ontology Specification

* 클래스 계층
* 관계
* 속성
* 시간 모델
* 제약조건
* 명명 규칙

## Phase 3. Source Catalog

출처별로 다음을 작성한다.

```text
sourceId
institution
dataType
coverage
updateFrequency
authorityTier
accessMethod
revisionPolicy
licenseOrUsageNote
```

## Phase 4. Historical Event Inventory

2021년부터 2026년 7월 31일까지 연도별 주요 사건 후보를 정리한다.

각 사건은 최소 두 개의 독립된 신뢰 가능한 근거 또는 하나의 직접 공식 근거를 가져야 한다.

## Phase 5. Structured Extraction

각 사건을 Entity, Event, Observation, Claim, Relation으로 분해한다.

## Phase 6. Entity Resolution

동일한 기관·지표·통화·정책·사건의 별칭을 통합한다.

자동 병합이 불확실하면 `POSSIBLY_SAME_AS`로 유지한다.

## Phase 7. Temporal Reconciliation

* 수정치
* 유효기간
* 시행일
* 종료일
* 상충 정보
* 폐지 또는 대체 관계

를 검증한다.

## Phase 8. Graph Construction

RDF/OWL 관점의 정본 스키마와 Neo4j용 Property Graph를 함께 설계한다.

## Phase 9. Quality Validation

* 중복
* 고립 노드
* 근거 없는 관계
* 시간 역전
* 잘못된 유효기간
* 순환 모순
* 엔티티 충돌
* 출처 신뢰도
* 미래정보 누수

를 검사한다.

## Phase 10. Export

최종 산출물을 파일 단위로 제공한다.

---

# 14. 필수 산출물

다음 파일 또는 코드블록을 생성한다.

```text
01_scope_and_use_cases.md
02_ontology_spec.yaml
03_source_catalog.csv
04_entity_registry.jsonl
05_event_registry.jsonl
06_observation_registry.jsonl
07_relation_registry.jsonl
08_evidence_registry.jsonl
09_feature_registry.csv
10_signal_templates.jsonl
11_constraints.shacl.ttl
12_neo4j_constraints.cypher
13_neo4j_seed.cypher
14_data_dictionary.md
15_quality_report.md
16_graph_statistics.json
17_known_gaps.md
18_version_changelog.md
```

---

# 15. JSONL 출력 스키마

## Entity

```json
{
  "entityId": "ENT-...",
  "entityType": "",
  "canonicalName": "",
  "aliases": [],
  "countryCode": null,
  "properties": {},
  "validFrom": null,
  "validTo": null,
  "sourceIds": [],
  "evidenceIds": [],
  "confidence": 1.0,
  "reviewStatus": "confirmed"
}
```

## Event

```json
{
  "eventId": "EVT-...",
  "eventType": "",
  "title": "",
  "description": "",
  "eventTime": "",
  "releasedAt": "",
  "countries": [],
  "currencies": [],
  "riskTypes": [],
  "participants": [],
  "facts": [],
  "interpretations": [],
  "sourceIds": [],
  "evidenceIds": [],
  "confidence": 0.0,
  "reviewStatus": ""
}
```

## Observation

```json
{
  "observationId": "OBS-...",
  "indicatorId": "",
  "value": null,
  "unit": "",
  "period": "",
  "releasedAt": "",
  "vintage": "preliminary | first_revision | second_revision | benchmark",
  "revisesObservationId": null,
  "sourceIds": [],
  "evidenceIds": []
}
```

## Relation

```json
{
  "relationId": "REL-...",
  "fromEntityId": "",
  "relationType": "",
  "toEntityId": "",
  "properties": {
    "direction": null,
    "magnitude": null,
    "lag": null
  },
  "validFrom": null,
  "validTo": null,
  "observedAt": null,
  "sourceIds": [],
  "evidenceIds": [],
  "confidence": 0.0,
  "reviewStatus": ""
}
```

## Evidence

```json
{
  "evidenceId": "EVD-...",
  "sourceId": "",
  "title": "",
  "publisher": "",
  "publishedAt": "",
  "accessedAt": "",
  "sourceType": "",
  "authorityTier": 1,
  "locator": "",
  "shortExcerpt": "",
  "supports": [],
  "contentHash": ""
}
```

`shortExcerpt`는 핵심 근거 확인에 필요한 짧은 범위로 제한하고 긴 원문을 복제하지 않는다.

---

# 16. SHACL 및 데이터 제약조건

최소한 다음 제약을 정의한다.

1. 모든 Event는 `eventTime` 또는 `releasedAt` 중 하나 이상을 가져야 한다.
2. 모든 핵심 Relation은 최소 하나의 `evidenceId`를 가져야 한다.
3. `validTo`는 `validFrom`보다 빨라서는 안 된다.
4. `recordedAt`은 2026-07-31 이후일 수 있지만, 적재되는 사건의 `eventTime`과 `releasedAt`은 범위를 벗어나면 안 된다.
5. 수정 Observation은 `revisesObservationId`를 가져야 한다.
6. `confirmed` 상태의 Entity와 Relation은 신뢰 가능한 근거를 가져야 한다.
7. `ModelSignal`과 `Scenario`는 `Fact`로 분류되어서는 안 된다.
8. `HardBlock`은 명확한 결정적 근거가 있는 경우에만 생성할 수 있다.
9. 미래 경제지표 실제값을 미래 공변량으로 저장해서는 안 된다.
10. 근거 없는 `CAUSES` 관계를 허용하지 않는다.

---

# 17. 품질 평가 기준

최종 보고서에 다음 지표를 포함한다.

```text
총 Entity 수
총 Relation 수
총 Event 수
총 Observation 수
총 Evidence 수

연도별 사건 수
도메인별 사건 수
출처 Tier별 비율
근거가 2개 이상인 사건 비율
시간속성이 완전한 사건 비율
고립 노드 비율
중복 후보 수
상충 관계 수
판단 보류 수
SHACL 위반 수
```

## 품질 목표

```text
핵심 Event의 Evidence 연결률: 100%
핵심 Relation의 Evidence 연결률: 100%
공식 출처 또는 Tier 1 근거 비율: 가능한 한 최대화
중복 Entity 비율: 2% 미만
SHACL Critical 위반: 0건
범위 밖 Event 적재: 0건
미래정보 누수: 0건
```

---

# 18. 중요한 금지사항

다음 행동을 하지 않는다.

* 출처가 없는 수치를 생성
* 경제지표를 기억에만 의존해 입력
* 수정된 최신값을 과거 최초 발표값으로 사용
* 뉴스 제목만 보고 사건을 확정
* 고용 호조를 금리 인상과 직접 연결
* 하나의 사건만으로 환율 방향을 확정
* 전망과 사실을 동일 노드로 저장
* 관계가 모호한 기업을 자동 병합
* 그래프를 크게 만들기 위해 관련성이 낮은 정보를 무차별 수집
* 2026년 7월 31일 이후 사건을 포함
* 완성되지 않은 결과를 완성됐다고 주장

정보가 부족하면 값을 추정하지 말고 다음 형태로 기록한다.

```text
status: abstained
reason: insufficient_evidence
missingInformation: [...]
```

---

# 19. 최종 완성 조건

다음 조건을 모두 충족해야 초기 Base Graph가 완성된 것으로 판단한다.

* 2021-01-01부터 2026-07-31까지의 핵심 사건이 정의된 기준에 따라 수집됨
* 클래스·관계·속성·시간 모델이 명확함
* 모든 핵심 사실과 관계에 근거가 연결됨
* 경제지표 수정 이력이 보존됨
* 거시경제와 USD/KRW의 관계가 조건부 경로로 표현됨
* 수출입 리스크와 완화 행동이 연결됨
* Chronos-2 공변량용 Feature Registry가 준비됨
* 사용자 Signal Feed용 템플릿이 준비됨
* SHACL 검증을 통과함
* Neo4j 적재 코드가 생성됨
* 데이터 품질 및 미확보 영역이 명시됨
* 이후 Agent Harness가 증분 동기화할 수 있는 ID·버전·출처 규칙이 정의됨

---

# 20. 지금 수행할 작업

위 요구사항을 모두 준수하여 **TradeGraph Live Base Graph 구축을 즉시 시작하라.**

먼저 다음 제목으로 결과를 출력한다.

```text
TradeGraph Live Base Graph
Ontology and Historical Knowledge Base
Coverage: 2021-01-01 to 2026-07-31
Version: 0.2
```

모든 사실은 웹 검색 및 공식 근거를 통해 검증하고, 검색되지 않거나 확인할 수 없는 내용은 추정하지 말고 명시적으로 보류하라.

작업이 끝나면 구축된 결과물은 zip파일로 정리해서 보내라.


---

## Domain History and System Provenance Separation

- `05_event_registry.jsonl` contains only macroeconomic, market, trade-policy, regulatory, geopolitical and supply-chain domain events.
- Model releases, deployments and evaluation runs belong in `19_system_provenance_registry.jsonl`.
- System-provenance events must not carry trade-risk types and must not trigger user signals, risk propagation or Chronos covariates.
- Chronos-2 generates a forecast distribution; deal-specific FX risk is derived only after the distribution is combined with DealTwin exposure, dates, budget thresholds and hedge state.
