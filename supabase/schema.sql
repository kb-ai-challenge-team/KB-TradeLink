-- =============================================================================
-- KB TradeLink — Supabase (Postgres + pgvector)
-- 실행: Supabase Dashboard > SQL Editor 에 붙여넣기 (또는 psql $DIRECT_DATABASE_URL -f)
-- 임베딩 차원 1536 = text-embedding-3-small. 모델 변경 시 반드시 함께 수정.
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pgcrypto;   -- gen_random_uuid()

-- -----------------------------------------------------------------------------
-- 1. 거래 (DealTwin 통째 저장)
--    02-data-model.md 의 Pydantic/TS 스키마를 jsonb 로 보관한다.
--    정규화하지 않는 이유: 단일 사용자 데모 + 스키마가 4일간 계속 바뀐다.
-- -----------------------------------------------------------------------------
CREATE TABLE deals (
  deal_id      text PRIMARY KEY,
  company_name text,
  direction    text CHECK (direction IN ('export','import')),
  state        text NOT NULL DEFAULT 'INTAKE'
               CHECK (state IN ('INTAKE','STRUCTURE','ANALYZE','SYNTHESIZE',
                                'VERIFY','APPROVE','MONITOR','HALTED')),
  twin         jsonb NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_deals_updated ON deals (updated_at DESC);
-- 자주 읽는 경로를 표현식 인덱스로
CREATE INDEX idx_deals_country ON deals ((twin->'identity'->>'destination_country'));

-- -----------------------------------------------------------------------------
-- 2. 근거 (Evidence Drawer 의 서빙 대상)
--    불변조건 I1: 화면에 렌더링되는 모든 값은 여기 걸린 evidence_id 를 갖는다.
-- -----------------------------------------------------------------------------
CREATE TABLE evidence (
  evidence_id     text PRIMARY KEY,
  deal_id         text REFERENCES deals(deal_id) ON DELETE CASCADE,
  kind            text NOT NULL
                  CHECK (kind IN ('document','corpus','api','computation','rule')),
  title           text NOT NULL,
  snippet         text,
  -- kind = document
  document_id     text,
  page            integer,
  bbox            real[4],
  -- kind = corpus
  corpus_chunk_id text,
  clause_ref      text,
  -- kind = computation  (Drawer 에서 수식 그대로 렌더 → "숫자를 지어내지 않음"의 증거)
  formula         text,
  inputs          jsonb,
  -- kind = rule
  rule_id         text,
  -- Provenance (데이터 계약)
  source_id       text NOT NULL,
  as_of           timestamptz,
  fetched_at      timestamptz,
  effective_from  date,
  effective_to    date,
  unit            text,
  basis           text,
  quality_flag    text NOT NULL DEFAULT 'ok'
                  CHECK (quality_flag IN ('ok','stale','missing','revised','low_confidence')),
  license         text NOT NULL DEFAULT 'public'
                  CHECK (license IN ('public','partner','internal')),
  final_authority text,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_evidence_deal ON evidence (deal_id);
CREATE INDEX idx_evidence_kind ON evidence (kind);

-- -----------------------------------------------------------------------------
-- 3. 문서 (원본은 Supabase Storage, 여기엔 메타 + 추출 필드)
-- -----------------------------------------------------------------------------
CREATE TABLE documents (
  document_id text PRIMARY KEY,
  deal_id     text REFERENCES deals(deal_id) ON DELETE CASCADE,
  doc_type    text NOT NULL,     -- CONTRACT | LETTER_OF_CREDIT | COMMERCIAL_INVOICE | ...
  filename    text NOT NULL,
  storage_key text,              -- Supabase Storage 경로
  page_count  integer,
  version     integer NOT NULL DEFAULT 1,
  -- [{name, raw_value, value, page, bbox, confidence, normalized_by, user_confirmed}]
  fields      jsonb NOT NULL DEFAULT '[]'::jsonb,
  uploaded_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_documents_deal ON documents (deal_id);

-- -----------------------------------------------------------------------------
-- 4. 환율 (토스증권 Open API 적재)
--    앱은 토스를 직접 호출하지 않고 이 테이블만 읽는다.
--    kind='spot'  : 5분 폴링 스냅샷 (현재 환율 표시용)
--    kind='daily' : dateTime 파라미터 백필 (부트스트랩 시뮬레이션 입력)
-- -----------------------------------------------------------------------------
CREATE TABLE fx_rates (
  id           bigserial PRIMARY KEY,
  pair         text NOT NULL,                    -- 'USDKRW'
  kind         text NOT NULL CHECK (kind IN ('spot','daily')),
  rate         numeric(18,6) NOT NULL,           -- 적용 환율
  mid_rate     numeric(18,6),                    -- 매매기준율
  basis_point  numeric(18,6),                    -- 스프레드
  -- 실측: 문서에는 UP/DOWN 만 있으나 휴장일에는 'EQUAL' 이 온다 (2026-07-31 확인)
  change_type  text CHECK (change_type IN ('UP','DOWN','EQUAL')),
  valid_from   timestamptz,
  valid_until  timestamptz,
  observed_on  date,                             -- daily 전용 (백필 기준일)
  source_id    text NOT NULL DEFAULT 'TOSS_OPENAPI',
  fetched_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_fx_latest ON fx_rates (pair, kind, fetched_at DESC);
-- 같은 날짜 중복 백필 방지
CREATE UNIQUE INDEX idx_fx_daily_unique
  ON fx_rates (pair, observed_on) WHERE kind = 'daily';

-- -----------------------------------------------------------------------------
-- 5. 외부 API 토큰
--    ⚠️ 토스는 client 당 유효 access_token 이 1개다.
--    새로 발급하면 기존 토큰이 죽으므로, 이 행을 FOR UPDATE 로 잠가 발급을 직렬화한다.
-- -----------------------------------------------------------------------------
CREATE TABLE api_tokens (
  provider     text PRIMARY KEY,                 -- 'toss'
  access_token text NOT NULL,
  expires_at   timestamptz NOT NULL,
  issued_at    timestamptz NOT NULL DEFAULT now()
);

-- -----------------------------------------------------------------------------
-- 6. 근거 코퍼스 (pgvector RAG)
--    임베딩은 빌드 타임에 계산해 적재한다 (`pnpm run seed:corpus`).
--    런타임 임베딩 호출 0회.
-- -----------------------------------------------------------------------------
CREATE TABLE corpus (
  chunk_id       text PRIMARY KEY,
  text           text NOT NULL,
  title          text NOT NULL,
  clause_ref     text,                           -- 'UCP 600 Art.14(c)' | '상품설명서 3.2절'
  source_id      text NOT NULL,
  doc_group      text NOT NULL
                 CHECK (doc_group IN ('kb_product','ksure_product','regulation',
                                      'policy_notice','fx_guide')),
  language       text NOT NULL DEFAULT 'ko',
  countries      text[],                         -- NULL = 전체 적용
  products       text[],
  -- ⚠️ 유효일이 없는 chunk 는 인덱싱하지 않는다. 근거가 아니다.
  effective_from date NOT NULL,
  effective_to   date,
  as_of          timestamptz NOT NULL,
  license        text NOT NULL DEFAULT 'public',
  embedding      vector(1536) NOT NULL
);
-- 60~200 chunk 규모에서는 ivfflat lists 를 작게 잡는다
CREATE INDEX idx_corpus_embedding ON corpus
  USING ivfflat (embedding vector_cosine_ops) WITH (lists = 10);
CREATE INDEX idx_corpus_group ON corpus (doc_group);
CREATE INDEX idx_corpus_effective ON corpus (effective_from, effective_to);
-- BM25 대용 (한국어는 simple 로 충분, 하이브리드 융합용)
CREATE INDEX idx_corpus_fts ON corpus USING gin (to_tsvector('simple', text));

-- -----------------------------------------------------------------------------
-- 7. 상품 규칙 (data/products/*.yaml 을 적재 — 런타임 파일 IO 제거)
-- -----------------------------------------------------------------------------
CREATE TABLE product_rules (
  product_id       text PRIMARY KEY,
  product_name     text NOT NULL,
  provider         text NOT NULL,                -- 'KB국민은행' | 'K-SURE' | '중소벤처기업부'
  category         text NOT NULL
                   CHECK (category IN ('trade_finance','fx_hedge','guarantee',
                                       'insurance','policy_fund','fx_loan')),
  stage            text NOT NULL
                   CHECK (stage IN ('pre_shipment','post_shipment','import','fx','policy')),
  is_illustrative  boolean NOT NULL DEFAULT true, -- 조건이 설계 예시임을 UI에 표시
  gates            jsonb NOT NULL DEFAULT '[]'::jsonb,
  soft_conditions  jsonb NOT NULL DEFAULT '[]'::jsonb,
  scoring          jsonb NOT NULL DEFAULT '{}'::jsonb,
  action           jsonb NOT NULL DEFAULT '{}'::jsonb,
  evidence_refs    text[],
  effective_from   date NOT NULL,
  effective_to     date,
  final_authority  text NOT NULL,
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_product_stage ON product_rules (stage, category);

-- -----------------------------------------------------------------------------
-- 8. 감사 로그 (기획서 27p — 재현 가능성)
--    payload 는 해시로만 남긴다 (PII 보호).
-- -----------------------------------------------------------------------------
CREATE TABLE audit_events (
  event_id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  deal_id        text REFERENCES deals(deal_id) ON DELETE CASCADE,
  at             timestamptz NOT NULL DEFAULT now(),
  actor          text NOT NULL CHECK (actor IN ('system','user','agent')),
  agent_name     text,
  node           text,
  action         text NOT NULL,
  tool_calls     text[],
  model_version  text,
  rule_version   text,
  payload_digest text,
  elapsed_ms     integer
);
CREATE INDEX idx_audit_deal_at ON audit_events (deal_id, at DESC);

-- -----------------------------------------------------------------------------
-- 9. 헬퍼
-- -----------------------------------------------------------------------------

-- updated_at 자동 갱신
CREATE OR REPLACE FUNCTION touch_updated_at() RETURNS trigger AS $$
BEGIN NEW.updated_at = now(); RETURN NEW; END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_deals_touch BEFORE UPDATE ON deals
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- 코퍼스 검색: 유효일 필터를 WHERE 절에서 강제한다 (사후 필터 금지)
CREATE OR REPLACE FUNCTION search_corpus(
  query_embedding vector(1536),
  filter_group    text DEFAULT NULL,
  match_count     int  DEFAULT 10
)
RETURNS TABLE (
  chunk_id text, title text, text_content text, clause_ref text,
  source_id text, effective_from date, effective_to date, score float
)
LANGUAGE sql STABLE AS $$
  SELECT c.chunk_id, c.title, c.text, c.clause_ref,
         c.source_id, c.effective_from, c.effective_to,
         1 - (c.embedding <=> query_embedding) AS score
  FROM corpus c
  WHERE c.effective_from <= CURRENT_DATE
    AND (c.effective_to IS NULL OR c.effective_to >= CURRENT_DATE)
    AND (filter_group IS NULL OR c.doc_group = filter_group)
  ORDER BY c.embedding <=> query_embedding
  LIMIT match_count;
$$;

-- 최신 spot 환율 + 신선도
CREATE OR REPLACE FUNCTION latest_spot(p_pair text DEFAULT 'USDKRW')
RETURNS TABLE (rate numeric, mid_rate numeric, valid_from timestamptz,
               fetched_at timestamptz, age_minutes numeric, source_id text)
LANGUAGE sql STABLE AS $$
  SELECT f.rate, f.mid_rate, f.valid_from, f.fetched_at,
         EXTRACT(EPOCH FROM (now() - f.fetched_at)) / 60, f.source_id
  FROM fx_rates f
  WHERE f.pair = p_pair AND f.kind = 'spot'
  ORDER BY f.fetched_at DESC
  LIMIT 1;
$$;

-- -----------------------------------------------------------------------------
-- 9-A. 참조 데이터 (Reference Data)
--      공공데이터 파일을 정규화해 적재한다. 거래에 종속되지 않는 공용 사실이며
--      `scripts/seed-reference.ts` 가 data/fixtures/*.csv 에서 채운다.
--
--      ★ 설계 결정: 국가 키는 ISO alpha-2 다.
--        원본(K-SURE)에는 한국어 국가명만 있어 조인이 불가능했다.
--        `country_aliases` 가 이름 → ISO 매핑을 소유하고, 매핑에 실패한 행은
--        iso2 = NULL 로 적재된다. NULL 은 "데이터 없음"으로 전파되어
--        해당 위험 축이 abstain 한다 — 임의로 채우지 않는다.
-- -----------------------------------------------------------------------------

-- 한국어 국가명 → ISO alpha-2. Intl.DisplayNames 자동생성 + 수기 별칭.
CREATE TABLE IF NOT EXISTS country_aliases (
  alias      text PRIMARY KEY,          -- 원본에 나타나는 표기 그대로
  iso2       char(2) NOT NULL,
  source     text NOT NULL,             -- 'intl' | 'curated'
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_country_aliases_iso ON country_aliases (iso2);

-- K-SURE 국가신용등급 (OECD 국가위험도 1~7, 1=최우량)
CREATE TABLE IF NOT EXISTS country_grades (
  country_name_ko text PRIMARY KEY,
  iso2            char(2),              -- NULL = 매핑 실패 → 축 abstain
  grade           smallint NOT NULL CHECK (grade BETWEEN 1 AND 7),
  grade_score     smallint NOT NULL,    -- {1:0,2:5,3:12,4:22,5:32,6:45,7:60}
  as_of           date NOT NULL,        -- ★ 국가마다 다르다. 전역 as_of 없음
  source_id       text NOT NULL DEFAULT 'KSURE_COUNTRY_GRADE_FILE',
  loaded_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_country_grades_iso ON country_grades (iso2);

-- K-SURE 국가별 신용위험지수 (해당국 바이어 중 신용불량 R급 비율 %)
CREATE TABLE IF NOT EXISTS country_risk_index (
  country_name_ko text NOT NULL,
  base_year       text NOT NULL,
  iso2            char(2),
  risk_index      numeric(6,2) NOT NULL,
  eval_count      integer,
  default_count   integer,
  as_of           date NOT NULL,
  source_id       text NOT NULL DEFAULT 'KSURE_RISK_INDEX_FILE',
  loaded_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (country_name_ko, base_year)
);
CREATE INDEX IF NOT EXISTS idx_country_risk_iso ON country_risk_index (iso2, base_year DESC);

-- 관세청 품목번호별 관세율표.
-- ⚠️ 한국의 **수입** 관세율이다. direction='export' 에는 적용하지 않는다.
CREATE TABLE IF NOT EXISTS customs_tariff (
  hs_code        text NOT NULL,
  rate_type      text NOT NULL,         -- A=기본, FVN1=베트남FTA, FEU1=EU FTA ...
  rate           numeric(8,3),
  unit_amount    numeric(14,2),
  base_price     numeric(14,2),
  country_group  text,
  use_type       text,
  effective_from date NOT NULL,
  effective_to   date,                  -- ★ 만료분 존재 — WHERE 절 하드필터의 근거
  as_of          date NOT NULL,
  source_id      text NOT NULL DEFAULT 'CUSTOMS_TARIFF_FILE',
  loaded_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (hs_code, rate_type, effective_from)
);
CREATE INDEX IF NOT EXISTS idx_tariff_hs ON customs_tariff (hs_code);

-- OFAC SDN — 제재 하드블록의 근거. 점수에 섞지 않는다.
CREATE TABLE IF NOT EXISTS sanctions_entities (
  list_id    text NOT NULL,             -- 'OFAC_SDN'
  entity_id  text NOT NULL,
  name       text NOT NULL,
  name_norm  text NOT NULL,             -- 대문자·기호제거 — 매칭 키
  sdn_type   text,                      -- entity | individual | vessel | aircraft
  alias      text,
  country    text,
  program    text,
  as_of      date NOT NULL,
  source_id  text NOT NULL DEFAULT 'OFAC_SDN',
  loaded_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (list_id, entity_id)
);
CREATE INDEX IF NOT EXISTS idx_sanctions_norm ON sanctions_entities (name_norm);
-- 부분일치·오타 대응 (pg_trgm 이 있으면 GIN, 없으면 위 인덱스만으로 완전일치)
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX IF NOT EXISTS idx_sanctions_trgm
  ON sanctions_entities USING gin (name_norm gin_trgm_ops);

-- 적재 이력 — "이 숫자가 언제 어느 파일에서 왔는가"의 감사 기록
CREATE TABLE IF NOT EXISTS reference_loads (
  id         bigserial PRIMARY KEY,
  source_id  text NOT NULL,
  target     text NOT NULL,
  row_count  integer NOT NULL,
  skipped    integer NOT NULL DEFAULT 0,
  file_sha256 text,
  as_of      date,
  loaded_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_reference_loads_src ON reference_loads (source_id, loaded_at DESC);

-- -----------------------------------------------------------------------------
-- 10. RLS
--     MVP 는 서버(EC2)에서 service_role 로만 접근하므로 RLS 를 켜고 정책을 두지 않는다.
--     → anon/authenticated 키로는 아무것도 못 읽는다 (기본 차단).
--     Pilot 에서 KB SSO 연동 시 tenant 별 정책을 추가한다.
-- -----------------------------------------------------------------------------
ALTER TABLE deals         ENABLE ROW LEVEL SECURITY;
ALTER TABLE evidence      ENABLE ROW LEVEL SECURITY;
ALTER TABLE documents     ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_events  ENABLE ROW LEVEL SECURITY;
ALTER TABLE api_tokens    ENABLE ROW LEVEL SECURITY;   -- ⚠️ 토큰은 서버만
-- fx_rates, corpus, product_rules 는 공개 참고 데이터 → RLS 미적용

-- -----------------------------------------------------------------------------
-- 11. TradeGraph Live — 런타임 원장
--
--     Base Graph v0.2(엔티티 108 · 이벤트 57 · 관계 824 · Evidence 41)는
--     MANIFEST 해시로 바이트 검증되는 **불변 아티팩트**라 파일에서 읽는다.
--     DB 로 복제하면 해시 검증이 무의미해지고 정본이 둘이 된다.
--
--     여기 있는 건 하네스가 만들어내는 **가변 상태**다. 프로세스가 재시작해도
--     승인 대기 큐·커밋 이력·시그널이 사라지지 않아야 감사가 성립한다.
--     (기획서 13장: Mutation·모델버전·공변량·Evidence·승인 로그 저장)
--
--     페이로드는 jsonb 한 덩어리로 두고, 조회·정렬에 쓰는 값만 컬럼으로 뽑는다.
--     deals.twin 과 같은 원칙이다 — 타입의 정본은 TypeScript 다.
-- -----------------------------------------------------------------------------

-- 수집 원문. content_hash UNIQUE 가 중복 수집을 DB 레벨에서 막는다.
CREATE TABLE IF NOT EXISTS kg_artifacts (
  artifact_id   text PRIMARY KEY,
  content_hash  text NOT NULL UNIQUE,
  evidence_id   text,
  payload       jsonb NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS kg_evidence (
  evidence_id   text PRIMARY KEY,
  payload       jsonb NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- 커밋 게이트를 통과한 이벤트만. Base Graph 의 57건은 여기 없다(파일이 정본).
CREATE TABLE IF NOT EXISTS kg_events (
  event_id      text PRIMARY KEY,
  graph_layer   text NOT NULL,
  event_time    timestamptz,
  released_at   timestamptz,
  payload       jsonb NOT NULL,
  committed_at  timestamptz NOT NULL DEFAULT now()
);

-- 제안된 변경. 승인 전에는 그래프에 반영되지 않는다.
CREATE TABLE IF NOT EXISTS kg_mutations (
  mutation_id       text PRIMARY KEY,
  idempotency_key   text NOT NULL,
  approval_status   text NOT NULL,
  validation_status text NOT NULL,
  risk_level        text,
  queued_at         timestamptz,
  payload           jsonb NOT NULL,
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_kg_mutations_pending
  ON kg_mutations (approval_status, queued_at);

-- 커밋된 idempotency key. PK 가 곧 중복 커밋 방지 장치다 —
-- 애플리케이션의 check-then-act 대신 INSERT ... ON CONFLICT 로 원자성을 얻는다.
CREATE TABLE IF NOT EXISTS kg_commits (
  idempotency_key text PRIMARY KEY,
  mutation_id     text NOT NULL,
  event_id        text,
  committed_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS kg_runs (
  run_id      text PRIMARY KEY,
  status      text NOT NULL,
  event_id    text,
  payload     jsonb NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- 이벤트별 최종 예측분포 (앙상블 결과).
CREATE TABLE IF NOT EXISTS tg_forecasts (
  event_id        text PRIMARY KEY,
  distribution_id text NOT NULL,
  status          text NOT NULL,
  as_of           timestamptz,
  payload         jsonb NOT NULL,
  updated_at      timestamptz NOT NULL DEFAULT now()
);

-- 거래별 조건부 위험 스냅샷. recomputeDeal 이 이걸 읽어 fx 축에 혼합한다.
CREATE TABLE IF NOT EXISTS tg_deal_contexts (
  deal_id     text PRIMARY KEY,
  event_id    text,
  run_id      text,
  payload     jsonb NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- 재평가 이력 정본. tg_deal_contexts 는 최신 1건만 남기므로 "왜 바뀌었나"를
-- 답할 수 없다. 여기는 append-only 다.
--
-- UNIQUE (deal_id, forecast_distribution_id) 가 멱등성을 준다. distributionId 는
-- FCD-{sha256(frameId+weights+status+abstainReasons)} 로 결정적이라, 시장이 조용해
-- 같은 프레임이 다시 나오면 행이 생기지 않는다. 행이 생겼다는 것 자체가
-- "실제로 달라졌다"는 뜻이다.
CREATE TABLE IF NOT EXISTS tg_deal_reassessments (
  reassessment_id          text PRIMARY KEY,
  deal_id                  text NOT NULL,
  event_id                 text NOT NULL,
  context_run_id           text NOT NULL,
  forecast_distribution_id text NOT NULL,
  triggered_at             timestamptz NOT NULL,
  as_of                    timestamptz NOT NULL,
  status                   text NOT NULL,
  severity                 text,
  previous_score           numeric,
  current_score            numeric,
  payload                  jsonb NOT NULL,
  created_at               timestamptz NOT NULL DEFAULT now(),
  UNIQUE (deal_id, forecast_distribution_id)
);
CREATE INDEX IF NOT EXISTS idx_tg_reassessments_deal
  ON tg_deal_reassessments (deal_id, triggered_at DESC);

CREATE TABLE IF NOT EXISTS tg_signals (
  signal_id   text PRIMARY KEY,
  deal_id     text,
  event_id    text,
  severity    text NOT NULL,
  status      text NOT NULL,
  created_at  timestamptz NOT NULL,
  payload     jsonb NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tg_signals_deal ON tg_signals (deal_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tg_signals_event ON tg_signals (event_id, created_at DESC);

ALTER TABLE kg_artifacts     ENABLE ROW LEVEL SECURITY;
ALTER TABLE kg_evidence      ENABLE ROW LEVEL SECURITY;
ALTER TABLE kg_events        ENABLE ROW LEVEL SECURITY;
ALTER TABLE kg_mutations     ENABLE ROW LEVEL SECURITY;
ALTER TABLE kg_commits       ENABLE ROW LEVEL SECURITY;
ALTER TABLE kg_runs          ENABLE ROW LEVEL SECURITY;
ALTER TABLE tg_forecasts     ENABLE ROW LEVEL SECURITY;
ALTER TABLE tg_deal_contexts ENABLE ROW LEVEL SECURITY;
ALTER TABLE tg_signals       ENABLE ROW LEVEL SECURITY;
ALTER TABLE tg_deal_reassessments ENABLE ROW LEVEL SECURITY;

-- -----------------------------------------------------------------------------
-- 12. 시장 관련 시계열 — Chronos-2 공변량
--
--     기획서 09장이 요구한 "관련 시계열"(미국 2년물·VIX 등)의 적재처다.
--     환율(fx_rates)과 분리한 이유: 환율은 예측 대상(target)이고 이쪽은 설명변수
--     (covariate)라 신선도·결측 처리 규칙이 다르다. 관측일이 정본이며
--     발표시각 이후에만 모델에 들어간다(미래 누수 금지).
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS market_series (
  series_id    text NOT NULL,          -- 'UST2Y' | 'VIX' ...
  observed_on  date NOT NULL,          -- 관측일 (영업일)
  value        double precision NOT NULL,
  source_id    text NOT NULL,          -- 'US_TREASURY' | 'CBOE'
  unit         text,                   -- 'percent' | 'index'
  fetched_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (series_id, observed_on)
);
CREATE INDEX IF NOT EXISTS idx_market_series_lookup
  ON market_series (series_id, observed_on DESC);

ALTER TABLE market_series ENABLE ROW LEVEL SECURITY;

-- -----------------------------------------------------------------------------
-- 13. 위험 스냅샷 — "전일 대비 +12" 를 말할 수 있게 하는 유일한 전제
--
--     recomputeDeal 은 twin.risk 를 덮어쓴다. 이전 값이 남지 않으면 변화를
--     계산할 수 없다. twin jsonb 를 부풀리지 않으려고 별도 테이블로 뺐고,
--     append-only 다 (기획서 06장: 변경이력 append-only).
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS deal_risk_snapshots (
  id            bigserial PRIMARY KEY,
  deal_id       text NOT NULL,
  computed_at   timestamptz NOT NULL DEFAULT now(),
  overall_score double precision,          -- 보류면 NULL (0 이 아니다)
  overall_level text,
  axes          jsonb NOT NULL,            -- {axis: {score|null, abstained}}
  trigger       text                        -- 'form' | 'document' | 'event:<id>'
);
CREATE INDEX IF NOT EXISTS idx_deal_risk_snapshots_deal
  ON deal_risk_snapshots (deal_id, computed_at DESC);

ALTER TABLE deal_risk_snapshots ENABLE ROW LEVEL SECURITY;

-- 같은 제안이 tick 마다 새 mutation_id 로 다시 쌓이던 문제를 DB 에서 막는다.
-- idempotency_key 는 (원문해시 + eventId) 라 같은 발표는 같은 키를 갖는다.
-- 승인 큐가 무한히 불어나면 사람이 검토를 포기하게 되고, 그게 게이트를 무력화한다.
CREATE UNIQUE INDEX IF NOT EXISTS uq_kg_mutations_idem
  ON kg_mutations (idempotency_key);

-- -----------------------------------------------------------------------------
-- 14. 상품 카탈로그 (에이전트 우선 추천의 후보 원천)
--    product_rules 와 달리 게이트가 없다. 판정 근거는 body_text 원문이고,
--    스크리닝 에이전트가 그 원문을 읽어 적격성을 판정한다.
--    임베딩은 빌드 타임에 계산해 적재한다 (`pnpm run seed:products`).
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS products (
  product_id       text PRIMARY KEY,
  product_name     text NOT NULL,
  provider         text NOT NULL,
  category         text NOT NULL
                   CHECK (category IN ('trade_finance','fx_hedge','guarantee',
                                       'insurance','policy_fund','fx_loan')),
  stage            text NOT NULL
                   CHECK (stage IN ('pre_shipment','post_shipment','import','fx','policy')),
  source_url       text,                          -- 수집 출처. YAML 이전분은 NULL
  body_text        text NOT NULL,                 -- 상품 안내 원문 = 판정 근거
  action_meta      jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_illustrative  boolean NOT NULL DEFAULT true,
  final_authority  text NOT NULL,
  -- ⚠️ 유효일이 없는 상품은 적재하지 않는다. corpus 와 같은 원칙이다.
  effective_from   date NOT NULL,
  effective_to     date,
  embedding        vector(1536) NOT NULL,
  updated_at       timestamptz NOT NULL DEFAULT now()
);
-- 카탈로그 규모가 작을 때는 ivfflat lists 를 작게 잡는다 (corpus 와 같은 이유)
CREATE INDEX IF NOT EXISTS idx_products_embedding ON products
  USING ivfflat (embedding vector_cosine_ops) WITH (lists = 10);
CREATE INDEX IF NOT EXISTS idx_products_category ON products (category, stage);
CREATE INDEX IF NOT EXISTS idx_products_effective ON products (effective_from, effective_to);
-- 하이브리드 검색의 전문 검색 쪽 — lib/rag/recall.ts 의 textSearch 질의와 정확히 같은 식이어야
-- 인덱스가 쓰인다. (corpus 는 인덱스와 질의 식이 어긋나 있다. 그 실수를 반복하지 않는다.)
CREATE INDEX IF NOT EXISTS idx_products_fts ON products
  USING gin (to_tsvector('simple', product_name || ' ' || body_text));

-- -----------------------------------------------------------------------------
-- 15. 추천 실행 고정 (설계 §9)
--    같은 거래를 다시 열면 저장된 결과를 보여준다. 재계산은 명시적 트리거만.
--    재현성을 포기한 대신 "한 거래에 대해서는 고정"을 확보한다.
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS recommendation_runs (
  deal_id         text NOT NULL REFERENCES deals(deal_id) ON DELETE CASCADE,
  twin_version    text NOT NULL,
  computed_at     timestamptz NOT NULL DEFAULT now(),
  model_version   text,
  catalog_version text,
  payload         jsonb NOT NULL,
  PRIMARY KEY (deal_id, twin_version)
);
CREATE INDEX IF NOT EXISTS idx_reco_runs_deal ON recommendation_runs (deal_id, computed_at DESC);
