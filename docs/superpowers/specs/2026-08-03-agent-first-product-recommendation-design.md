# 에이전트 우선 금융상품 추천 — 설계

- 작성일: 2026-08-03
- 상태: 설계 확정, 구현 계획 대기
- 대체 대상: `lib/rules/engine.ts` · `lib/rules/eligibility.ts` 의 상품 판정 경로
- 관련 문서: `design/05-rules-and-knowledge.md`, `design/14-risk-agent-team.md`

## 1. 배경

현재 상품 추천은 결정적 규칙이 판정한다. 상품 13종에 게이트 32개를 사람이 직접 작성했고,
`eligible = gates.every(g => g.passed)` 한 줄이 적격성을 결정한다. 모델은 설명만 보조한다.

이 구조에는 두 가지 문제가 있다.

**(a) 카탈로그가 수작업 게이트에 묶여 있다.** 상품을 하나 추가하려면 게이트 2~4개를 손으로
써야 한다. 13종이 13종인 이유가 상품이 13개뿐이어서가 아니라 게이트를 그 이상 쓰지 못해서다.
실제 KB 무역금융 상품과 정책자금은 수백 개 규모다.

**(b) 랭킹이 사실상 작동하지 않는다.** `engine.ts` 의 `scoreProduct()` 에서
`cost_efficiency: 0.6`, `processing_speed: 0.6` 은 **모든 상품에 대한 상수**다. 실질적으로
순위를 움직이는 것은 `funding_gap_reduction`, `risk_reduction`, `stage_fit` 셋뿐이다.
"이 거래 상황에 무엇이 더 맞는가"라는 판단이 빠져 있다.

여기에 더해 `quant/simulate.ts` 의 부트스트랩 시뮬레이션과 `quant/cvar.ts` 의
`evaluateHedge` / `optimizeHedge` / `runStress` 가 이미 존재하지만, 그 결과는 위험 축 점수를
거쳐 `coveredRiskScore` 라는 **스칼라 하나**로 눌려서 상품 선택에 도달한다
(`eligibility.ts:174`). 분포와 시나리오가 상품 선택 시점에는 숫자 하나로 납작해진다.

### 이미 이 저장소가 내린 결론

`lib/risk/agents/team.ts` 는 위험 평가에서 다른 답을 택했다. 규칙 엔진이 사실 팩과
하드블록을 만들고, 애널리스트 7명이 병렬로 축별 판정을 내리고, 리드가 종합한다.
**점수와 근거는 에이전트가 정하고, 규칙은 하드블록만 잠근다**(`team.ts:106`).

즉 이 코드베이스는 위험 평가에서 이미 "규칙이 가두고 에이전트가 판단한다"를 채택했다.
상품 추천만 "규칙이 판단한다"로 남아 일관성이 깨진 상태다. 이 설계는 그 일관성을 맞춘다.

## 2. 결정

**에이전트 우선(agent-first) 판정.** 상품별 구조화 게이트를 제거하고, 리콜된 상품의
안내 원문을 스크리닝 에이전트가 읽어 적격성을 판정한다. 판정 품질은 구조화 출력 스키마와
인용 검증기로 담보한다.

### 지키는 것

| 속성 | 지키는 방법 |
|---|---|
| 배제 사유 | `{requirement, dealValue, met}` 삼각 구조 강제 + 인용 필수 |
| 하드블록 절대성 | 거래 수준 하드블록은 규칙 전용. 에이전트가 만들지도 풀지도 못함 |
| 점수 분해 노출 | 리드의 `contributions` (축 + 가중치 + 이유 + 인용) |

### 포기하는 것

- **재현성.** 같은 거래라도 실행마다 순위가 달라질 수 있다. §9 의 고정 저장으로
  "한 거래에 대해서는 한 번 계산하고 고정"을 대신 확보한다.
- **키 없이 동작.** 현재는 OpenAI 키가 없어도 규칙 엔진이 돌아 추천이 나온다
  (`team.ts:132` 가 그 패턴). 이 설계에서는 키가 없으면 추천이 성립하지 않는다.

## 3. 파이프라인

```
[오프라인·배치]
  공개 상품안내 수집 → 정규화 → 임베딩 → products 테이블
  (출처 URL·유효일·최종권한 필수. 없으면 적재 거부)

[런타임]
  DealTwin
    │
    ├─① 하드블록 검사 ─────────── 결정적. 걸리면 즉시 중단, 상품 제시 없음
    │
    ├─② 리콜 ─────────────────── DealTwin → 검색 쿼리 → 하이브리드 벡터+텍스트 → top-K
    │
    ├─③ 스크리닝 에이전트 ────── 카테고리별 병렬. 원문 + 거래 사실 → 3진 판정 + 인용
    │        ↓ validateScreening  인용 못 댄 판정은 강등
    │
    ├─④ 후보별 시뮬레이션 ────── 적격 후보마다 카테고리별 어댑터 → SimOutcome
    │
    ├─⑤ 리드 에이전트 ────────── 시뮬 수치 + 판정 근거 → 순위 + 축별 기여
    │
    └─⑥ 고정 저장 ────────────── dealId + twinVersion. 재계산은 명시적 트리거만
```

②~⑤ 는 `risk/agents/team.ts` 와 같은 골격이다. 위험 평가는 7축 애널리스트 → 리드,
상품 추천은 카테고리별 스크리너 → 리드. 두 에이전트 팀이 같은 패턴을 공유한다.

①은 상품별 게이트가 아니라 거래 수준 차단이므로 그대로 남는다. 상품 게이트 32개는 사라진다.

## 4. 데이터 모델

### 문제: 상품이 두 곳에 쪼개져 있다

현재 `product_rules` 13행(판정용, 게이트 보유)과 `corpus_chunks` 의 상품 chunk 22개
(인용용, 임베딩 보유)가 서로를 모른다. 하나로 합친다.

### 새 테이블

```
products
  product_id        PK
  product_name, provider, category, stage
  source_url        ★ 수집 출처. "이 상품이 실재하는가"에 답하는 필드
  body_text         ★ 상품 안내 원문. 조건이 자연어로 들어 있는 그대로
  embedding         vector(1536)                 ← ivfflat, vector_cosine_ops
  effective_from / effective_to                  ← 유효일 필터는 WHERE 절
  final_authority, is_illustrative
  action_meta       jsonb  (필요서류·신청채널·기대효과)
```

### 마이그레이션

- `gates` · `soft_conditions` 컬럼 **삭제.** 런타임 판정 근거는 `body_text` 다.
- `scoring` 컬럼 **삭제.** 순위는 ⑤ 가 만든다.
- 기존 13개는 버리지 않는다. YAML 의 `description` 문장들이 이미 자연어 한국어이므로
  ("결제기간 2년 이내", "인수제한 국가 제외") 합성해 `body_text` 로 이전한다.
  카탈로그가 0에서 시작하지 않는다.
- `corpus_chunks` 는 규정·가이드(UCP 600 등 29개)만 남긴다. 역할이 갈린다 —
  **상품은 후보, 규정은 근거.**

유효일 없는 레코드는 적재하지 않는다. `corpus_chunks` 의 기존 원칙을 승계한다.

## 5. 스크리닝 에이전트

### 판정 단위

리콜된 K개를 상품마다 한 번씩 호출하면 비싸다. **카테고리별 1명씩 병렬** 호출한다 —
`insurance` · `guarantee` · `trade_finance` · `fx_hedge` · `fx_loan` · `policy_fund` 6명.
각자 자기 카테고리에 리콜된 3~8개를 한 번에 판정한다. `Promise.allSettled` 이므로
한 카테고리가 죽어도 나머지는 산다.

### 출력 스키마

```ts
{
  verdicts: [{
    productKey: string,               // 팩의 key. product_id 를 모델이 직접 쓰지 않는다
    verdict: "eligible" | "excluded" | "abstain",
    constraints: [{
      requirement: string,            // 원문에서 읽어낸 조건 — "결제기간 2년 이내"
      dealValue:   string,            // 이 거래의 해당 값 — "900일"
      met:         boolean,
      citeKey:     string             // 원문 발췌 key. 서버가 span·source_url 로 유도
    }],
    abstainReason: string | null,
    fitNotes: string[]                // 적합성 메모. 순위용이며 판정에 쓰지 않는다
  }]
}
```

`requirement` / `dealValue` / `met` **삼각 구조가 핵심이다.** 모델이 "조건에 맞지 않습니다"
같은 뭉뚱그린 문장을 쓸 수 없다. 이 셋을 강제하면 게이트 없이도 현재와 같은
"필요: 730일 이내, 현재: 900일" 형태가 나온다.

`productKey` · `citeKey` 를 쓰는 이유는 `validate.ts:93` 의 실측 교훈이다 — 모델에게 근거 ID 를
직접 쓰게 했더니 입력에서 눈에 띄는 토큰을 근거 ID 자리에 넣어 전부 폐기됐다.

### 검증기 `validateScreening`

```
1단 키 대조    productKey 가 팩에 없음                 → 판정 전체 폐기
               citeKey 가 팩에 없음                    → 그 constraint 만 폐기

2단 강등       eligible 인데 인용 constraint 0개        → abstain 강등
               excluded 인데 met:false constraint 0개  → abstain 강등

3단 유효일     서버가 effective_from/to 를 오늘과 대조  → 만료면 verdict 덮어써서 배제

4단 표현       sanitize() — 단정 표현 치환, 노트에 기록
```

**2단의 비대칭이 중요하다.** 근거 없는 적격은 자격 없는 상품을 추천하는 것이고, 근거 없는
배제는 자격 있는 상품을 놓치는 것이다. 방향은 반대지만 둘 다 근거가 없다는 점에서 같으므로
둘 다 보류로 강등한다. 현재 규칙 엔진이 "값이 없으면 통과 안 시킴"으로 한쪽만 막던 것을
양쪽으로 넓힌다.

**3단은 의도적 예외다.** 날짜 비교만은 결정적으로 남긴다. 모델에 맡길 이유가 없고 비용이
0이며, 기존 `ELIG.COMMON.EFFECTIVE_PERIOD` 가 하던 일이다. 상품 제약 중 **유일하게 살아남는
결정적 규칙**이다.

### 3진 판정

| 상태 | 의미 | 화면 |
|---|---|---|
| 적격 | 인용된 제약을 모두 충족 | 추천 목록 (순위 있음) |
| 배제 | 인용된 제약 중 미충족 존재 | 배제 목록 + 사유 |
| 보류 | 판정 근거 부족 | **"확인 필요" 별도 구획 (신규)** |

보류는 현재 없는 상태다. 배제 목록에 섞으면 "안 되는 상품"으로 오해되므로 구획을 나눈다.
2진에서 3진으로 가는 것은 기능 추가가 아니라 정직해지는 것이다 — 지금은 모르는 것도
배제로 처리되고 있다.

## 6. 시뮬레이션 어댑터

적격 후보에만 실행한다. 배제·보류는 건너뛴다.

| 카테고리 | 시뮬 방식 | 사용 모듈 |
|---|---|---|
| `fx_hedge` · `fx_loan` | 헤지비율 h 적용 시 CVaR 변화 | `evaluateHedge` · `optimizeHedge` |
| `insurance` · `guarantee` | 부보율을 손실 분포에 캡으로 적용 | `cvar.ts` 재사용 |
| `trade_finance` | 자금 공백 일수 × 조달금리 차 | 결정적 계산 |
| `policy_fund` | 금리 감면분 × 기간 | 결정적 계산 |

### 공통 출력

```ts
interface SimOutcome {
  baselineCVaR: number | null      // 상품 없이
  withProductCVaR: number | null   // 상품 적용 시
  deltaCVaR: number | null
  costEstimate: number | null
  netBenefit: number | null
  horizonDays: number
  assumptions: string[]            // 가정 명시 — 시뮬은 예측이 아니다
  unavailable: boolean
  unavailableReason: string | null
}
```

### 단위가 다르다는 것이 이 설계의 근거다

위 표에서 카테고리마다 효익의 단위가 다르다. CVaR 감소액(원)과 금리 감면(bp)과 자금 공백
해소(일)를 하나의 스칼라로 합칠 방법이 없다. 기존 `scoring` 가중합이 `cost_efficiency: 0.6`
같은 상수로 때우던 것이 정확히 이 문제였다. 서로 다른 단위의 효익을 거래 맥락에서 비교하는
일은 가중치로 되지 않고, LLM 추론이 실제로 잘하는 일이다.

### `unavailable` 처리

환율 히스토리가 없어 시뮬을 못 돌릴 때 0을 넣으면 "위험 감소 없음"이 되어 그 상품이 부당하게
밀린다. `analyst.ts:61` 의 `pack.unavailable` 교훈 그대로, null 과 이유를 리드에게 넘기고
화면에도 "시뮬레이션 불가"로 표시한다.

시드가 고정이므로 시뮬 자체는 재현적이다. 포기한 재현성은 순위지 시뮬이 아니다.

## 7. 리드 에이전트

```ts
{
  ranking: [{
    productKey: string,
    rank: number,
    contributions: [{
      axis: "risk_reduction" | "funding_gap" | "cost"
          | "speed" | "document_readiness" | "stage_fit",   // ★ 고정 어휘
      weight: number,          // 0~1
      why: string,
      citeKey: string          // 시뮬 결과 key 또는 근거 chunk key
    }],
    recommendation: string
  }],
  crossNotes: string[]
}
```

축을 **고정 어휘로 강제**하는 것이 관건이다. 자유 문자열이면 화면의 축이 실행마다 달라져
비교가 불가능해진다. 기존 `scoring` 키를 그대로 재사용하므로 `FinanceNavigator` 의 분해 UI 가
살아남는다.

기존 `score_breakdown`(숫자 맵)이 `contributions`(축 + 가중치 + 이유 + 인용)로 바뀐다.
숫자만 있던 자리에 이유와 근거가 붙으므로 정보가 줄지 않고 늘어난다.

리드도 검증기를 통과한다. `citeKey` 가 시뮬 결과나 팩에 없으면 그 기여를 폐기하고, 남은
기여가 0개면 그 상품을 순위에서 빼 "근거 미확인"으로 내린다.

## 8. 폴백 사슬

기존 폴백은 "리드가 죽으면 규칙 가중평균"이었는데 그 규칙이 사라진다. 새로 짠다.

```
리드 실패             → netBenefit 내림차순 (시뮬 기반, 결정적, 근거 있음)
시뮬도 불가            → 리콜 점수 순 + "순위 근거 부족" 배너
스크리너 카테고리 실패  → 그 카테고리 전체 보류 (배제 아님 — 방향을 틀리면 안 된다)
OpenAI 키 없음         → 리콜 결과만 "확인 필요"로 표시. 추천 없음
```

세 번째 줄이 중요하다. 스크리너가 죽었을 때 배제로 떨어뜨리면 자격 있는 상품이 사유 없이
사라진다. 보류가 옳은 방향이다.

## 9. 고정 저장

```
recommendation_runs
  deal_id + twin_version   PK
  computed_at, model_version, catalog_version
  payload jsonb            (판정 + 시뮬 + 순위 전체)
```

같은 거래를 다시 열면 저장된 결과가 나온다. 재계산은 명시적 트리거만. 재현성을 포기했어도
시연은 흔들리지 않는다. `catalog_version` 을 함께 저장하므로 카탈로그가 갱신되면 재계산이
필요하다는 것을 알 수 있다.

## 10. 테스트 전략

`ModelCaller` 주입 패턴(`analyst.ts:22`)을 그대로 쓴다.

1. **검증기 단위 테스트 (LLM 없이).** 가장 중요하다. 강등 규칙을 전부 고정한다 —
   인용 0개인 eligible → abstain, `met:false` 0개인 excluded → abstain,
   팩에 없는 `citeKey` → 폐기, 만료 상품 → 배제 덮어쓰기.
2. **골든 케이스 — 기존 규칙 엔진을 오라클로 재활용.** 13개 상품 × 대표 거래 5건에 대해
   현재 규칙 엔진이 내는 판정을 정답지로 고정하고, LLM 스크리너의 일치율을 측정한다.
   `lib/rules/engine.ts` 를 삭제하지 말고 `tests/oracle/` 로 옮긴다. 규칙 엔진이
   판정자에서 채점자로 자리를 옮기는 것이므로, 지금까지 쌓은 게이트 32개가 낭비되지 않는다.
3. **시뮬 어댑터.** 시드 고정이므로 정확한 수치 단언이 가능하다.
4. **폴백.** `call` 이 throw 하도록 주입해 사슬 네 단계를 각각 확인한다.

## 11. 감수하는 손실

- **CI 그린이 깨진다.** 현재는 키 없이도 규칙 엔진이 돌아 상품 경로 테스트가 통과한다.
  앞으로 상품 경로는 모의 `ModelCaller` 없이는 돌지 않는다. 1·2·4번 테스트는 모두 LLM 없이
  돌도록 설계했으므로 커버리지 자체는 유지된다.
- **지연과 비용이 늘어난다.** 요청당 스크리너 6회 + 리드 1회. 리콜 K 를 제한하고
  카테고리별로 묶어 호출 수를 상수로 유지한다.
- **순위가 실행마다 달라진다.** §9 의 고정 저장이 사용자 체감을 덮지만, 재계산하면 달라진다.

## 12. 구현 순서

이 설계는 한 번의 구현 계획으로 담기에 크다. 아래 6단계로 쪼갠다. 각 단계는 독립적으로
테스트 가능하고, 1~2단계까지는 기존 경로를 건드리지 않는다.

| 단계 | 내용 | 기존 경로 영향 |
|---|---|---|
| 1 | `products` 테이블 + 마이그레이션 + 기존 13개 `body_text` 이전 + 수집 스크립트 | 없음 (병행) |
| 2 | 리콜 — DealTwin → 검색 쿼리 → top-K. `retrieve.ts` 확장 | 없음 (병행) |
| 3 | 스크리닝 에이전트 + `validateScreening` + 오라클 테스트 | 없음 (병행) |
| 4 | 시뮬레이션 어댑터 4종 | 없음 |
| 5 | 리드 에이전트 + 폴백 사슬 + `recommendation_runs` | 전환 지점 |
| 6 | UI — 3진 구획, `contributions` 렌더링 | 전환 완료 |

**전환은 5단계에서 일어난다.** 그 전까지 기존 규칙 경로가 계속 화면을 그리므로,
1~4단계를 완성한 뒤 비교 검증(§10.2 오라클)을 하고 나서 5단계로 넘어갈 수 있다.

## 13. 1~2단계 실행에서 나온 것 (3단계 입력)

1~2단계는 구현·검토 완료(브랜치 `feat/product-catalog-recall`). 그 과정에서 확인된 사실과
남은 문제를 3단계 시작 전에 읽어야 한다.

### 확인된 사실

- **`supabase/schema.sql` 이 DB 단일 진실 원천이다.** `lib/db/schema.ts` 는 타입 레이어이고
  둘을 손으로 맞춘다. drizzle-kit 은 마이그레이션에 쓰지 않는다 (`db:generate` 는 베이스라인이
  없어 전체 테이블 재생성 SQL 을 뱉는다).
- **`DATABASE_URL` 은 배포된 시연 서버와 같은 공유 DB 다.** DB 를 쓰는 테스트는
  `*.db.test.mjs` 로 명명하고 `pnpm test:db` 로만 돌린다. 전체 테스트에 `.env` 를 먹이면
  `TRADEGRAPH_MODE` 가 live 로 덮여 tradegraph 픽스처가 차단되고 커넥션 풀(15)이 고갈된다.
- **게이트 32개·소프트조건 13개가 전부 `body_text` 에 보존된다** (전수 확인).

### 남은 문제

**리콜 변별력이 순위에만 있고 구성에는 없다.** 선적전/선적후 두 케이스의 top-8 이
**같은 8개**이고 순서만 다르다. 1글자 토큰 소실을 고쳐 순위는 올바른 방향으로 움직였지만
(`무역금융` 선적전 케이스 6위→4위, `수출신용보증(선적전)` 선적후 케이스 2위→3위),
집합은 갈리지 않았다. 카탈로그가 13개뿐이라 k=8 이 절반 이상을 덮는 게 큰 이유다.
**카탈로그를 늘린 뒤 다시 측정해야 판단할 수 있다.** 그때도 안 갈리면 stage 가중 부스팅을
리콜에 넣는 것을 검토한다.

**ivfflat `lists = 10` + `probes` 기본값 1 은 잠복 위험이다.** 현재 13행에서는 플래너가
유효일 인덱스를 골라 전량이 나오지만, 카탈로그가 커져 플래너가 ivfflat 을 고르는 순간
`vectorSearch` 가 **에러 없이** 후보의 일부만 돌려준다. "여기서 놓친 상품은 뒤 단계에서
복구되지 않는" 층이다. 수집으로 카탈로그를 늘리기 전에 `lists`·`probes` 를 정해야 한다.
(`corpus` 도 51행에 `lists=10` 으로 같은 구조다.)

**`seed:products` 는 업서트 전용이고 대사(reconciliation)가 없다.** `products.jsonl` 에서
상품을 지워도 DB 행은 남는다. 철회된 상품이 계속 리콜된다. 수집을 시작하면 실제 문제가 된다.

**`lib/db/schema.ts` 의 `products` 정의에 `CHECK` 제약 2개와 `idx_products_fts` 가 빠져 있다.**
컬럼은 14개 전부 일치한다. 새 DB 에 `pnpm db:push` 를 돌리면 CHECK 없는 테이블과 FTS 인덱스
없는 하이브리드 검색이 만들어진다.

**`buildProductQuery` 가 수입 거래에서 "수입"을 두 번 넣는다** (`direction` 과
`STAGE_LABEL["import"]` 이 둘 다 "수입"). 사소하지만 질의 가중이 왜곡된다.

**`recall.ts` 의 `score` 의미가 도중에 바뀐다** — `vectorSearch` 안에서는 코사인 유사도,
`fuse` 이후에는 RRF 값이다. 주석이 없다.

## 14. 열린 질문

- 리콜 K 의 값. 카테고리별 상한을 기본으로 켤 것인가 (지금은 미지정 시 상한 없음).
- `body_text` 를 통째로 넣을 것인가, chunk 로 쪼개 관련 부분만 넣을 것인가.
  긴 상품 안내는 컨텍스트를 잡아먹고, 쪼개면 조건이 잘릴 위험이 있다.
  **관련 관찰:** `[신청]` 블록(필요서류·신청채널·최종권한)이 상품마다 비슷해 임베딩의
  변별 신호를 희석시킨다. 판정용 `body_text` 와 임베딩용 텍스트를 분리하는 안이 있다.
- 수집 대상 기관 목록과 수집 주기.
- 보류 구획의 화면 배치. `tradelink-onescreen-baseline` 제약(가용 640px) 안에서
  구획이 하나 늘어나는 것을 어떻게 흡수할 것인가.
