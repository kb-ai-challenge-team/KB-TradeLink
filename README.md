<div align="center">

<img src="public/kb-tradelink-logo.png" alt="KB TradeLink" width="380" />

### 수출입 거래 한 건의 위험을 진단하고, 근거가 붙은 실행안을 내놓는 금융 코파일럿

**KB국민은행 제8회 AI Challenge** · 지정주제 6 「수출입 금융 지원 에이전트」

[**▶ 라이브 데모 열기**](http://13.125.44.18/) &nbsp;·&nbsp; 로그인 없이 바로 열립니다

</div>

---

## 무엇을 하는 서비스인가

수출입 담당자는 계약서·신용장·송장·선하증권을 눈으로 대조하고, 환율은 감으로 넘기고, 어떤 무역금융을 쓸 수 있는지는 기관별로 따로 확인합니다. TradeLink는 이 세 가지를 거래 한 건 단위로 묶어 한 화면에서 다룹니다.

| | 지금 | TradeLink |
|---|---|---|
| **서류** | 4종을 사람이 눈으로 대조 | 결정적 규칙 12종이 교차검증하고 원문 좌표에 하이라이트 |
| **환위험** | "환율이 떨어지면 어쩌지" | 순노출을 산출해 헤지 4안을 CVaR로 비교 (환율을 예측하지 않습니다) |
| **금융** | 은행·K-SURE·정부지원을 각각 문의 | 상품 26종을 에이전트가 원문 근거로 판정해 적격·배제·보류를 사유와 함께 |

화면의 모든 숫자는 클릭하면 출처·기준시각·계산식이 열립니다.

<div align="center">
<img src="docs/screenshots/07-summary.png" alt="거래 요약 화면" width="880" />
<br/><sub>거래 요약 — 순노출·종합위험·가장 먼저 할 일·7축 점수·환율 시나리오가 한 화면에</sub>
</div>

---

## 왜 필요한가

수출 중소기업이 실제로 돈을 잃는 지점은 환율 예측 실패가 아닙니다.

**선적일 이틀 차이로 대금을 못 받습니다.** B/L 본선적재일이 L/C 최종선적일보다 늦으면 지정은행이 하자로 처리해 지급을 거절할 수 있습니다. 서류 4종에 흩어진 날짜·금액·당사자 표기를 사람이 대조하는 한 같은 사고가 계속 납니다.

**헤지를 얼마나 할지 아무도 답을 주지 않습니다.** 100%는 초과 헤지 위험을 낳고 0%는 하방을 그대로 맞습니다. 근거 없는 60%는 조언이 아닙니다.

**쓸 수 있는 제도를 모릅니다.** 무역금융·수출보험·정책자금은 기관이 다르고 적격 조건도 다릅니다. 조건을 못 맞춘 이유를 알려주는 곳도 없습니다.

세 문제는 전부 같은 거래 한 건에서 터지는데 지금은 셋을 서로 다른 곳에서 따로 다룹니다. TradeLink는 거래를 하나의 객체(DealTwin)로 두고 세 문제를 그 위에서 함께 풉니다.

---

## 기능

### 서류 점검

<img src="docs/screenshots/04-documents.png" alt="서류 점검 화면" width="880" />

브라우저의 pdf.js가 단어와 좌표를 읽어 서버로 보내면 서버가 문서 간 교차검증 규칙 12종(Critical 7 · High 3 · Medium 1 · Low 1)을 돌립니다. 불일치를 클릭하면 관련 문서 2건이 나란히 열리고 각각 원문이 하이라이트됩니다. 근거로 UCP 600 조항이 함께 붙고 조건변경(amendment) 요청 초안까지 만들어 줍니다.

bbox는 서버가 계산합니다. LLM에는 단어 인덱스만 고르게 하고, 재구성한 텍스트가 값과 맞지 않으면 그 필드는 버립니다. Critical 판정의 근거는 반드시 결정적 규칙이어야 하며, 생성형 판정이 심각도를 Critical로 올리는 경로는 막혀 있습니다. 원본 PDF는 거래별로 격리된 키에 비공개 보관하고 공개 URL을 만들지 않습니다. 열람은 서버가 읽어서 흘립니다.

### 환헤지 랩

<img src="docs/screenshots/03-hedge.png" alt="환헤지 랩 화면" width="880" />

환율을 맞히는 대신 하방 변동을 설계합니다. 기대 수취에서 자연헤지를 만기 차이를 보존한 채 상계해 순노출을 구한 뒤, 헤지비율 21점 격자에서 원화 수취액 분포를 부트스트랩으로 시뮬레이션합니다. 결과는 네 대안의 trade-off로 제시됩니다.

각 비율이 어떻게 정해졌는지(basis)를 함께 표시합니다. 숫자만 있으면 "AI가 정해준 70%"가 되고 맙니다. 초과 헤지 위험은 목적함수에 넣었습니다. 이 항이 없으면 최적 비율이 항상 100%에 붙습니다. 시뮬레이션은 서버가 소유하고 난수 시드는 고정이라, 같은 비율이면 언제나 같은 결과가 나옵니다.

### 리스크 진단

<img src="docs/screenshots/02-risk.png" alt="리스크 진단 화면" width="880" />

환율·국가·거래처·결제·문서·유동성·준법 7개 축을 애널리스트 에이전트 7명이 병렬로 판정하고 종합은 리드 에이전트 1명이 맡습니다. 각 애널리스트는 규칙 엔진이 만든 사실 팩(fact pack) 안에서만 근거를 인용하고, 인용한 사실의 키는 화면에 그대로 노출됩니다.

하드블록(제재·수출금지·KYC)은 에이전트 출력을 버리고 규칙 엔진 결과만 씁니다. 점수 산출에서 아예 떼어내 추천 경로 자체를 중지시킵니다. 한 축이 실패해도 나머지는 살고(`allSettled`), 리드가 실패하면 규칙 엔진의 가중평균으로 강등합니다.

모르면 보류(abstain)합니다. 0으로 채우면 위험 없음과 판단 근거 없음이 화면에서 같아 보이기 때문입니다. 보류 축은 종합점수의 분모에서도 빠집니다.

| 상황 | 동작 |
|---|---|
| 서류 미업로드 | 문서 축 보류 · 사유 표시 |
| ECOS 고시 밖 통화 | 환율 축 보류 (시계열 확보 불가) |
| 관측치 60일 미만 | 환율 축 보류 (변동성 추정 불가) |
| ISO 매핑 실패 국가 | 국가 축 보류 (이름만 비슷한 국가로 추측 금지) |

### 금융 추천

<img src="docs/screenshots/05-finance.png" alt="금융 추천 화면" width="880" />

상품 카탈로그 26종(KB 무역금융 · 외화지급보증 · 공급망금융 · K-SURE 보험 · 환헤지 · 정책자금)을 하이브리드 검색으로 리콜하고, 카테고리별 스크리닝 에이전트가 상품 안내 원문을 읽어 적격·배제·보류를 판정합니다. 순위는 리드 에이전트가 후보별 시뮬레이션 결과로 매깁니다.

```
DealTwin → ① 하드블록(결정적, 걸리면 상품 제시 없음) → ② 리콜(벡터+전문 RRF)
        → ③ 스크리닝 에이전트(카테고리별 병렬, 3진 판정) → 검증기
        → ④ 후보별 시뮬레이션(카테고리별 어댑터 4종) → ⑤ 리드(순위·축별 기여)
        → ⑥ 고정 저장(dealId + twinVersion, 재계산은 명시적 트리거만)
```

모델은 `{requirement, dealValue, met, citeKey}` 구조로만 답합니다. "조건에 맞지 않습니다" 같은 뭉뚱그린 문장을 쓸 수 없어, 게이트 없이도 "필요: X, 현재: Y" 형태의 배제 사유가 나옵니다. 인용은 원문의 key로만 하게 하고 출처는 서버가 유도합니다. 근거 ID를 모델이 직접 쓰게 하면 입력에서 눈에 띄는 토큰을 집어넣습니다(실측).

근거 없는 판정은 적격이든 배제든 보류로 강등합니다. 근거 없는 적격은 자격 없는 상품을 추천하는 것이고, 근거 없는 배제는 자격 있는 상품을 놓치는 것입니다. 방향은 반대지만 둘 다 근거가 없다는 점에서 같습니다. 보류는 배제와 다른 구획에 표시합니다. 이전 규칙 엔진은 2진이라 모르는 것도 배제로 처리됐는데, 3진은 기능 추가가 아니라 정직해지는 것입니다. 상품 유효기간만은 모델 판정을 덮어씁니다. 상품 제약 중 유일하게 남은 결정적 규칙입니다.

시뮬레이션 수치는 단위와 함께 노출합니다. 카테고리마다 통화가 다르고(`fx_hedge`는 KRW, 나머지는 계약통화), 보험·보증의 CVaR은 분포 분위수가 아닌 근사라 `근사` 표시가 붙습니다. 입력이 없으면 0이 아니라 "시뮬레이션 불가"로 표시합니다. 리드가 실패하면 순효익 순 → 리콜 점수 순으로 폴백하고, 무엇으로 정렬했는지 화면에 배너로 밝힙니다. 스크리너가 죽은 카테고리는 배제가 아니라 보류로 떨어집니다.

> 규칙 엔진은 삭제하지 않았습니다. `lib/rules/`와 `/api/candidates`가 그대로 살아 있고, 상품 13종·게이트 32개가 이제 판정자가 아니라 채점자로 쓰입니다 — 에이전트 판정이 규칙 대비 얼마나 일치하는지 재는 오라클입니다.

---

## 시스템 구성

```mermaid
flowchart TB
  subgraph browser["브라우저"]
    UI["화면 6탭"]
    PDFJS["pdf.js<br/>단어 · 좌표 추출"]
  end

  subgraph ec2["AWS EC2 · nginx"]
    subgraph nextapp["Next.js 16 App Router · Node 22"]
      RSC["서버 컴포넌트<br/>DB → 렌더"]
      API["Route Handlers<br/>deals · hedge · chat(SSE) · evidence"]
      CORE["규칙 엔진<br/>교차검증 12종 · 하드블록 · 상품 게이트 13종(오라클)<br/>노출장부 · CVaR · 위험 7축"]
    end
    CRON["수집기 · systemd timer<br/>환율 5분 · 시장데이터 · 그래프 하네스"]
  end

  PG[("Supabase Postgres 17 + pgvector<br/>deals.twin · evidence · corpus · fx_rates")]
  S3[("AWS S3<br/>원문 PDF · 비공개")]

  GPT["OpenAI gpt-5-mini<br/>문장 생성 · 툴콜 7종"]
  CHRONOS["Chronos-2 · FastAPI<br/>시계열 예측 구간"]
  EXT["환율 · 한국은행 ECOS · OFAC<br/>관세청 · UN Comtrade · CBOE"]

  UI --> RSC
  PDFJS -->|"단어 · 좌표만"| API
  RSC --> CORE
  API --> CORE
  CORE --> PG
  API --> S3
  CORE -->|"계산 결과 주입"| GPT
  GPT -->|"응답 가드 통과분만"| API
  CORE --> CHRONOS
  CRON --> EXT
  CRON --> PG
```

요청 경로에서는 외부 API를 부르지 않습니다. 수집기가 `fx_rates`·`market_series`에 적재하고 앱은 DB만 읽습니다. 환율 API가 등록되지 않은 IP에 403을 반환하므로 호출 지점을 EC2 한 곳으로 고정했고, client당 유효 토큰이 하나뿐이라 `api_tokens` 행을 `FOR UPDATE`로 잠가 직렬화합니다. rate limit을 사용자 요청과 분리하는 효과도 있습니다.

<details>
<summary><b>기술 선택과 이유</b></summary>

<br/>

| 레이어 | 선택 | 이유 |
|---|---|---|
| 앱 | Next.js 16 App Router (Node 22 런타임) | 서버 컴포넌트로 DB→렌더를 한 번에 |
| DB | Supabase Postgres 17 + pgvector | 관리형 pgvector로 RAG까지 한 곳에서 |
| 파일 | AWS S3 | 버킷 비공개 · 서버가 읽어 스트리밍 |
| LLM | OpenAI `gpt-5-mini` (Responses API · 스트리밍 + 툴콜) | 숫자를 만들지 않고 도구로 조회 |
| 임베딩 | `text-embedding-3-small` (1536d) | corpus 51 chunk |
| 예측 | Chronos-2 (FastAPI · `services/tradegraph-forecast/`) | 시계열 예측 구간 |
| 배포 | AWS EC2 t3.small + nginx (Elastic IP) | 환율 API IP allowlist 대응 |

`supabase/schema.sql`이 DB의 단일 진실 원천이고 Drizzle(`lib/db/schema.ts`)은 그 위의 타입 레이어입니다. pgvector 확장·ivfflat 인덱스·plpgsql 함수는 Drizzle로 표현되지 않으므로 SQL을 먼저 적용합니다. 테이블은 `deals`(DealTwin) · `evidence` · `documents` · `fx_rates` · `api_tokens` · `corpus` · `product_rules`(오라클) · `products`(상품 카탈로그 26종) · `recommendation_runs`(추천 실행 고정) · `audit_events` 10종입니다.

</details>

<details>
<summary><b>화면 구성 (상단 탭 6개)</b></summary>

<br/>

| 탭 | 라우트 | 역할 |
|---|---|---|
| 대시보드 | `/dashboard` | 오늘 볼 것 6블록 + 거래 상태 도넛 |
| 수출입관리 | `/trades` | 거래 목록 + 등록 (계약서를 올리면 조건을 읽어 폼을 채움) |
| AI분석 | `/analysis/{dealId}` | 거래 분석 (서브탭 6종 + 고정 챗 칼럼) |
| 수출입 일정 | `/schedule` | 전 거래 기한을 한 화면에 |
| 시장신호 | `/market` | 환율 추이 + 신호 다이제스트 |
| 그래프 | `/graph` | 베이스 그래프 도식 + 검증 현황 + 데이터 연동 상태 |

거래 단위 API는 `dealId`가 필수입니다(`/api/candidates`·`/api/hedge`·`/api/evidence`·`/api/timeline`). 없으면 400을 반환하는데, 어떤 거래인지 모른 채로 숫자를 만들지 않기 위해서입니다.

<img src="docs/screenshots/01-dashboard.png" alt="대시보드 화면" width="820" />

</details>

---

## 거래 한 건이 흐르는 경로

```mermaid
flowchart LR
  DOC["서류 패키지<br/>zip · PDF · 사진"] --> OCR["판독 · 분류 · 조건추출<br/>pdf.js 좌표 / 비전 OCR"]
  OCR --> GATE{"단계별 필수서류<br/>· 신뢰도 충족?"}
  GATE -->|미충족| ASK["멈추고<br/>무엇이 없는지 표시"]
  GATE -->|충족| TWIN
  FORM["수기 등록"] --> TWIN[("DealTwin<br/>deals.twin jsonb<br/>단일 진실 원천")]
  TWIN --> RISK["위험 7축<br/>애널리스트 7 + 리드 1"]
  RISK --> HB{"하드블록?"}
  HB -->|"제재 · 금지 · KYC"| STOP["추천 경로 중지"]
  HB -->|없음| HEDGE["환헤지 4안<br/>CVaR 21점 격자"]
  HEDGE --> FIN["금융 후보<br/>에이전트 판정 26종"]
  FIN --> SCHED["실행 일정"]
  TWIN --> CHAT["챗 (도구 7종)"]
  TWIN --> HANDOFF["RM 인계 PDF"]
  ADD["문서 추가"] --> MERGE["교차검증 → twin 병합"] --> TWIN
```

문서를 추가하면 위험·헤지·후보·일정이 전부 다시 계산됩니다. 샘플 문서에는 오류를 값으로 심어두었을 뿐 탐지 결과는 하드코딩하지 않았습니다. 미리 정해둔 답이 없으니 임의의 PDF를 넣어도 같은 파이프라인을 탑니다.

---

## 지어내지 않게 만드는 장치

생성형 AI 서비스의 신뢰는 구조가 만듭니다. 다음은 전부 이 저장소 안에 있습니다.

| 장치 | 어디에 | 무엇을 막나 |
|---|---|---|
| 화면·챗·인계 PDF가 전부 `deals.twin` 한 행을 읽습니다 | `lib/models/deal-twin.ts` | 세 곳이 다른 숫자를 말하는 일 |
| fixture 상수를 전면 제거하고 `lib/fixtures` import를 ESLint로 영구 차단 | `eslint.config.mjs` | 시연용 하드코딩 잔존 |
| LLM 응답 가드가 금칙어와 미근거 수치를 검출 (부정문·한국어 수 표기 인식) | `lib/llm/guard.ts` | 모델이 만든 숫자가 화면에 나가는 일 |
| 챗은 도구 7종으로 조회한 값만 말합니다 | `lib/llm/tools.ts` | 기억에 의존한 답변 |
| RAG는 관련도가 임계값에 못 미치면 답하지 않고, 유효일 필터가 WHERE 절에 있어 만료 근거는 검색조차 되지 않습니다 | `lib/rag/retrieve.ts` | 관련 없는 근거 · 만료 규정 인용 |
| 모든 파생 계산이 `(twin) => result` 순수 함수 | `lib/deal/recompute.ts` | 입력과 무관한 결과 |
| 에이전트는 커밋하지 않습니다. 신뢰도·위험도 게이트를 통과한 제안만 멱등 커밋 | `lib/tradegraph/agent-harness.ts` | 검증되지 않은 사건이 그래프에 들어가는 일 |

---

## 지식그래프와 에이전트 하네스

<img src="docs/screenshots/06-graph.png" alt="지식그래프 화면" width="880" />

수출입 리스크를 판정할 때 근거로 쓰는 그래프입니다. 사람이 큐레이션하고 출처를 붙여 고정했습니다.

| 엔티티 | 사건 | 관측치 | 관계 | 근거 |
|---|---|---|---|---|
| 108 | 253 | 232 | 2,634 | 237 |

시장 사건이 발생하면 유사 사건을 그래프에서 찾아 이 거래의 결제일·순노출에 주는 영향을 재평가합니다. 예측 구간은 `services/tradegraph-forecast/`의 Chronos-2 서비스가 만들고, 이 서비스가 죽으면 게이트를 닫습니다(`/api/tradegraph/health` 503). mock 강등은 선택지에 없습니다.

그런데 이 그래프에 무엇이 들어갈지는 누가 정하나. 바깥세상의 발표를 사람이 매번 손으로 넣는다면 위 숫자는 그저 고정된 파일입니다. 그래서 수집·판정·커밋을 하네스가 맡되 커밋 권한만은 주지 않았습니다.

```mermaid
flowchart LR
  SRC["공식 출처<br/>BLS · 연준 · 재무부 · CBOE"] --> W["source_watcher<br/>원문 · 해시"]
  W -->|"동일 hash"| DUP["보류<br/>(재커밋 안 함)"]
  W --> EX["event_extractor<br/>Fact / 조건부해석 분리"]
  EX --> ER["entity_resolver"]
  ER --> OM["ontology_mapper"]
  OM -->|"미등록 개념"| EXT["스키마 확장 제안<br/>커밋 금지"]
  OM --> TR["temporal_reconciler"]
  TR --> VAL["evidence_conflict_validator<br/>SHACL · Evidence · 중복 · 모순"]
  VAL --> GATE{"graph_commit_gate"}
  GATE -->|"신뢰도 ≥ 0.82 · 저위험"| COMMIT["멱등 커밋"]
  GATE -->|"Critical · 충돌 · 저신뢰"| HUMAN["사람 검토 큐"]
  COMMIT --> BUS["event bus → 영향 거래 재평가"]
```

단계마다 상태(`completed` · `abstained` · `pending_review` · `failed`)와 사유 문장이 남고 그대로 화면에 노출됩니다. 성공만 보여주면 하네스가 언제 멈추는지 확인할 방법이 없기 때문입니다.

리스크 7축 팀(`lib/risk/agents/`)과 챗(`lib/llm/tools.ts`)도 같은 하네스를 씁니다. 세 팀 모두 모르면 보류하고, 보류 사유를 사람이 읽을 수 있는 문장으로 남깁니다.

<details>
<summary><b>수집 하네스 7단계와 멈추는 조건</b></summary>

<br/>

| 단계 | 하는 일 | 멈추는 조건 |
|---|---|---|
| `source_watcher` | 공식 원문 수집 · 해시 검증 · Evidence 등록 | contentHash가 원문과 다르면 거부, 이미 본 해시면 보류 |
| `event_extractor` | 수치(fact)와 조건부 해석(interpretation)을 분리 저장 | 외부가 준 구조화 입력은 신뢰도를 0.75로 상한하고 evidenceId를 수집 원문 것으로 덮어씀 |
| `entity_resolver` | 언급을 그래프 엔티티에 연결 | 제재·준법·KYC·거래처 등 고위험 언급은 문자열이 완전히 일치해도 자동 병합하지 않음 |
| `ontology_mapper` | 검증된 사건 유형 14종에 매핑 | 밖이면 매핑 대신 스키마 확장 제안을 만들고 커밋 경로를 닫음 |
| `temporal_reconciler` | 사건시각·발표시각·효력시작·수집시각을 구분 | 발표가 수집보다 늦으면 미래정보 누수로 실패 처리 |
| `evidence_conflict_validator` | SHACL EventShape·시간 유효성·Evidence 등록·중복·모순·레이어 분리 | 하나라도 어긋나면 `invalid`, 커밋 대상에서 제외 |
| `graph_commit_gate` | 멱등 커밋 또는 검토 큐 | `sourceReliability × extractionConfidence ≥ 0.82`이고 위험도가 낮을 때만 자동 커밋 |

멱등키는 `sha256(contentHash : nodeType : eventId)`입니다. 같은 발표를 다섯 번 수집해도 사건은 한 번만 생깁니다. 충돌은 지우지 않고 `conflicting`으로 표시해 검토 큐에 남기되, 같은 대상일 때만 충돌로 봅니다. Neo4j 미러가 실패해도 커밋을 롤백하지 않고 outbox에 보관한 뒤 run을 `pending_review`로 둡니다. 토큰 없이 승인하면 `reviewerId`가 `operator:unauthenticated`로 남습니다.

주기 실행은 systemd 타이머가 `pnpm run tradegraph:tick`을 부릅니다. 자유 텍스트(FOMC 보도자료)는 LLM 추출을 거치되 인용 대조를 통과한 값만 남고, 추출 신뢰도가 자동커밋 임계값에 닿지 않아 항상 사람 승인 큐로 갑니다.

테스트는 `tests/tradegraph.test.mjs` · `tests/tradegraph-review.test.mjs` · `tests/risk-agents.test.mjs`에 있고 `pnpm run tradegraph:test` · `pnpm run risk:smoke`로 돌립니다.

</details>

---

## 데이터

전부 실제 공개 데이터입니다. `pnpm run seed:reference` 한 번이면 아래가 Postgres에 적재됩니다. 앱은 런타임에 CSV를 읽지 않고 항상 DB를 경유합니다.

| 테이블 | 소스 | 원본 행 | 쓰이는 곳 |
|---|---|---|---|
| `country_grades` | 한국무역보험공사 국가신용등급 | 307 | 국가 축 (OECD 1~7) |
| `country_risk_index` | 한국무역보험공사 국가별 신용위험지수 | 52 | 거래처 축 보정 |
| `customs_tariff` | 관세청 품목번호별 관세율표 | 11,759 | 수입 관세 · HS 유효성 |
| `sanctions_entities` | 미국 재무부 OFAC SDN | 19,175 | 준법 하드블록 |
| `country_aliases` | Intl.DisplayNames + 수기 별칭 | 292 | 한국어 국가명 → ISO |

시계열은 환율(장중 KRW↔USD 5분 주기 · 한국은행 ECOS 731Y001 다통화 일별 20종), 미 재무부 수익률곡선과 CBOE VIX(예측 모델 공변량), UN Comtrade 무역통계, 기업마당 지원사업 공고를 씁니다.

원본 CSV는 `data/fixtures/`에, 수집 스크립트는 `scripts/fetch/`에 함께 넣었습니다. 갱신은 `node scripts/fetch/fetch-ofac.mjs` 식으로 실행합니다.

---

## 시연용 자료

계약서·신용장·상업송장·선하증권 4종이 한 벌인 zip 3종을 `public/samples/`에 넣어두었습니다. 거래 등록 화면에 그대로 올리면 분류·추출·교차검증이 돌아갑니다.

| 패키지 | 거래 | 무엇을 보나 |
|---|---|---|
| `HSP-VN-2026-114` | 수출 · 인천→호치민 · USD | 송장 금액이 L/C 한도를 넘고 양륙항이 어긋난 건 (Critical 1 · High 1 · Low 1) |
| `SJG-JP-2026-207` | 수입 · 도쿄→부산 · JPY | 선적 지연과 Incoterms 불일치. 수입 거래에서만 켜지는 관세율 근거와 수입 전용 상품을 함께 (Critical 1 · High 1 · Medium 1 · Low 1) |
| `HJC-CN-2026-508` | 수입 · 상하이→부산 · CNY | 전 조건 일치. 규칙 12종을 전부 통과해 **불일치 0건** |

세 번째가 있어야 앞의 둘이 "무엇이든 일단 잡고 보는" 결과가 아니라는 게 확인됩니다. 각 케이스에 무엇이 심어져 있고 어떤 규칙이 걸려야 하는지는 [`docs/demo-cases.md`](docs/demo-cases.md)에 정리했고, 같은 내용을 기계가 읽는 형태로 `data/inputs/*.expected.json`에 두었습니다.

라이브 데모에서는 `/samples/HSP-VN-2026-114_package.zip` 처럼 바로 내려받을 수 있습니다.

---

## 로컬 실행

Node 22.13 이상과 pnpm이 필요합니다.

```bash
cp .env.example .env      # 키를 채웁니다 (없어도 fixture 모드로 기동됩니다)
pnpm install
pnpm run db:migrate       # supabase/schema.sql 적용 (반복 실행 안전)
pnpm run seed:reference   # 공공데이터 참조 4종 적재
pnpm run seed:knowledge   # 상품 규칙(오라클) + 근거 코퍼스 (임베딩 포함)
pnpm run catalog:build    # 상품 카탈로그 빌드 (YAML 이전분 + 수집분 병합)
pnpm run catalog:validate # 출처·조건 누락 검증 — 통과해야 적재합니다
pnpm run seed:products    # 상품 카탈로그 26종 적재 (임베딩 포함)
pnpm run seed:showcase    # 시연 거래 3건 (서류 점검까지 끝난 상태로)
pnpm run dev              # http://localhost:3000
```

검증:

```bash
pnpm run typecheck
pnpm run build && pnpm start &
TEST_BASE_URL=http://localhost:3000 pnpm test
curl -s localhost:3000/api/health | jq
```

`DATA_MODE`가 외부 호출을 제어합니다. `fixture`는 외부 API를 전혀 부르지 않고(기본값이자 발표 시 권장값), `live`는 실제로 부르고, `mixed`는 실패한 소스만 fixture로 강등합니다. `DEMO_SAFE_MODE=1`이면 `DATA_MODE`와 무관하게 외부 호출을 전면 차단합니다. 네트워크가 끊겨도 데모가 완주하도록 설계했습니다.

모든 화면의 수치에는 출처(`source_id`)·기준시각(`as_of`)·신선도(`quality_flag`)가 붙고, 지금 무엇이 실데이터이고 무엇이 fixture인지는 `/api/health`가 반환합니다.

<details>
<summary><b>전체 스크립트 목록</b></summary>

<br/>

| 명령 | 용도 |
|---|---|
| `db:migrate` / `db:check` | 스키마 적용 · 연결·pgvector·적재 현황 확인 |
| `seed:reference` | 공공데이터 참조 4종 적재 (반복 실행 안전) |
| `seed:knowledge` | 상품 규칙 YAML + 근거 코퍼스 적재 |
| `seed:demo` / `seed:showcase` | 시연 거래 생성 (`--sanctioned`로 하드블록 거래도) |
| `seed:review-conflict` | 그래프 검토 큐에 충돌 제안 투입 |
| `fx:poll` / `fx:backfill` / `fx:backfill:ecos` | 환율 수집 (현재 1건 / USD 과거 / 다통화 과거) |
| `market:backfill` / `tradegraph:tick` | 시장 시계열 백필 · 그래프 하네스 주기 실행 |
| `docs:generate` / `docs:input` / `docs:import` | 샘플 무역서류·입력 패키지 생성 |
| `docs:check [--llm]` | 분류→추출→교차검증 평가 |
| `rag:eval` | 검색 Recall@k 측정 + abstain 임계값 산출 |
| `e2e:check` | 파이프라인 27종 검증 |
| `risk:smoke` | 위험 7축 에이전트 팀 스모크 |
| `tradegraph:goldset` | 그래프 ablation |
| `typecheck` / `lint` / `test` | 검증 |

</details>

<details>
<summary><b>배포 (AWS EC2)</b></summary>

<br/>

```bash
./scripts/deploy.sh                    # 동기화 → 설치 → 빌드 → standalone 배치 → 재시작
./scripts/deploy.sh <호스트IP>          # 인스턴스 교체로 IP가 바뀌었을 때
```

| 구성 | 값 |
|---|---|
| 인스턴스 | t3.small (2 vCPU · 1.9GB) · Amazon Linux 2023 |
| 런타임 | Node 22 · systemd `tradelink.service` (127.0.0.1:3000) |
| 프록시 | nginx → `/api/`는 `proxy_buffering off` (SSE 스트리밍) |
| 수집 | systemd timer (환율 5분 · 시장데이터 · 그래프 하네스) |

systemd 유닛과 nginx 설정은 `scripts/provision/`에 있습니다.

</details>

---

## 안전 설계

상품 적격성·제재·필수서류·수치 합계는 결정적 규칙으로 처리하고 LLM이 판정하지 않습니다. LLM은 숫자를 만들지 않습니다. 계산 결과를 주입해 문장만 생성하게 하고 생성된 수치는 서버가 재검산합니다.

추천마다 근거·기준시점·미충족조건·최종 확인기관(KB 심사 · K-SURE 인수심사 · 개설은행 서류심사)을 표시합니다. 낮은 신뢰도 필드는 사용자 또는 전문가 확인으로 전환합니다. 하드블록(제재·금지·KYC)은 위험 점수에 섞지 않고 추천 경로를 중지합니다.

금융상품 체결·환전·대출/보험 승인·KYC 최종판정은 자동 실행하지 않습니다. 기업문서를 외부 모델 재학습에 사용하지 않는 정책을 기본값으로 둡니다(`OPENAI_STORE=false`).

## 한계와 운영 전 필수 Gate

이 저장소는 완성된 UX와 실동작 파이프라인을 제공하는 프로토타입입니다. KB 운영 환경 투입에는 다음이 필요합니다.

- 내부 상품 규칙·가격·한도 연동 (현재 상품 정의는 공개 정보 기반이며 `is_illustrative` 플래그가 붙어 있습니다)
- 기업뱅킹 SSO · 고객 동의 · 거래/계좌 데이터 연결
- 제재·KYC 최종 판정 체계, 문서 저장소 정책 연결
- 모델리스크·법무·준법 심사, 전문가 gold set 검증

---

## 저장소 구조

```
app/                  Next.js App Router — 화면 6탭 + API 라우트
  analysis/           거래 분석 (요약·리스크·헤지·금융·서류·신호) + 챗
  components/         DocumentGuard · HedgeLab · FxChart · EvidenceDrawer …
  api/                Route Handlers (deals · chat(SSE) · hedge · evidence · tradegraph)
lib/
  models/deal-twin    ★ 단일 진실 원천 스키마
  risk/               위험 7축 규칙 엔진 + 에이전트 팀 (analyst · lead · facts · validate)
  documents/          판독 · 정규화 · 교차검증 12종 · twin 병합
  quant/              노출 장부 · 부트스트랩 · CVaR
  rules/              상품 적격성 규칙 엔진 (오라클)
  rag/                pgvector 하이브리드 검색 (RRF) + abstain · 상품 리콜
  catalog/            상품 카탈로그 변환 · 검증 (출처·적격조건 누락 차단)
  screening/          스크리닝 에이전트 — 원문 근거 3진 판정 + 검증기
  sim/                후보별 시뮬레이션 어댑터 4종 (단위·근거 명시)
  recommend/          리드 에이전트 · 오케스트레이터 · 폴백 · 고정 저장
  tradegraph/         지식그래프 · 수집 하네스 7단계 · 커밋 게이트 · 유사사건 · 예측 · 재평가
  llm/                gpt-5-mini 툴콜 · 응답 가드 · 시스템 프롬프트
  sources/            환율 · 한국은행 ECOS · OFAC · 공개 시장데이터
data/
  fixtures/           공공데이터 원본 CSV (K-SURE · 관세청 · OFAC)
  documents/          채점용 샘플 무역서류 3케이스 + 정답 라벨
  inputs/             시연용 입력 패키지 3종 + 기대 불일치
  products/           상품 적격성 규칙 YAML 13종 (오라클용)
  catalog/            상품 카탈로그 26종 — 원문 + 출처 URL (판정 근거)
  corpus/             근거 chunk 51건 (UCP 600 · ISBP · KB · K-SURE · 정책)
  tradegraph/         베이스 그래프 v0.4 + 검증 리포트
docs/
  demo-cases.md       시연용 패키지 3종 안내
  screenshots/        README 화면 캡처
services/
  tradegraph-forecast/  Chronos-2 예측 서비스 (FastAPI)
scripts/              운영(배포·마이그레이션·수집) · 시드 · 평가 · 공공데이터 수집
supabase/schema.sql   ★ DB 단일 진실 원천
tests/                단위·통합 테스트 24종
```

---

<div align="center">
<sub>KB국민은행 제8회 AI Challenge 제출작 · 지정주제 6 「수출입 금융 지원 에이전트」</sub>
</div>
