/**
 * 환경변수 접근 지점. 직접 process.env 를 읽지 말고 여기를 거친다.
 *
 * 설계 원칙: 키가 없다고 부팅이 죽으면 안 된다.
 * DATA_MODE=fixture 로 동작하는 것이 정상 경로이며, 키는 그 위에 얹히는 기능이다.
 * (09-live-service-plan §3.6 — 키 발급이 지연돼도 데모는 완주해야 한다)
 */

function str(key: string, fallback = ""): string {
  return process.env[key]?.trim() || fallback;
}

function num(key: string, fallback: number): number {
  const raw = process.env[key];
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function bool(key: string, fallback = false): boolean {
  const raw = process.env[key]?.trim().toLowerCase();
  if (raw === undefined || raw === "") return fallback;
  return raw === "1" || raw === "true" || raw === "yes";
}

export type DataMode = "fixture" | "live" | "mixed";

export const env = {
  nodeEnv: str("NODE_ENV", "development"),
  appUrl: str("NEXT_PUBLIC_APP_URL", "http://localhost:3000"),

  /** fixture: 외부 API 미호출 · live: 실호출 · mixed: 실패분만 fixture 강등 */
  dataMode: str("DATA_MODE", "fixture") as DataMode,
  /** 발표 당일 1로 두면 외부 호출을 전부 차단한다 */
  demoSafeMode: bool("DEMO_SAFE_MODE", false),

  db: {
    url: str("DATABASE_URL"),
    directUrl: str("DIRECT_DATABASE_URL") || str("DATABASE_URL"),
    poolMax: num("DB_POOL_MAX", 10),
    idleTimeout: num("DB_IDLE_TIMEOUT", 20),
  },

  supabase: {
    url: str("SUPABASE_URL"),
    anonKey: str("SUPABASE_ANON_KEY"),
    serviceRoleKey: str("SUPABASE_SERVICE_ROLE_KEY"),
    storageBucket: str("SUPABASE_STORAGE_BUCKET", "trade-documents"),
  },

  /**
   * 공개 시장데이터 소스.
   *
   * 토스와 달리 여기 키들은 전부 공개 발급이라 데모 당일에도 살아 있다.
   * ECOS 가 공식 기준(매매기준율)이고 토스는 장중 보조다 — 근거 표기를
   * "한국은행 ECOS"로 정직하게 쓰기 위한 우선순위다.
   */
  market: {
    ecosKey: str("BOK_ECOS_API_KEY"),
    /** 원/달러 매매기준율 통계표 (731Y001, 항목 0000001, 일별) */
    ecosStatCode: str("BOK_ECOS_STAT_CODE", "731Y001"),
    ecosItemCode: str("BOK_ECOS_ITEM_CODE", "0000001"),
    /** 발급처 표기는 authkey — 기존 템플릿의 KEXIM_API_KEY 도 그대로 받는다 */
    keximKey: str("KEXIM_API_AUTH_KEY") || str("KEXIM_API_KEY"),
    comtradeKey: str("UN_COMTRADE_SUBSCRIPTION_KEY"),
    bizinfoKey: str("BIZINFO_API_KEY"),
    /** 공식 고시는 영업일 단위라 자주 부를 이유가 없다 */
    cacheSeconds: num("MARKET_CACHE_SECONDS", 300),
  },

  toss: {
    baseUrl: str("TOSS_API_BASE_URL", "https://openapi.tossinvest.com"),
    clientId: str("TOSS_CLIENT_ID"),
    clientSecret: str("TOSS_CLIENT_SECRET"),
    rateLimitDelayMs: num("TOSS_RATE_LIMIT_DELAY_MS", 350),
    tokenRefreshRatio: num("TOSS_TOKEN_REFRESH_RATIO", 0.8),
    staleThresholdMin: num("FX_STALE_THRESHOLD_MIN", 30),
  },

  openai: {
    apiKey: str("OPENAI_API_KEY"),
    model: str("OPENAI_MODEL", "gpt-5-mini"),
    embeddingModel: str("OPENAI_EMBEDDING_MODEL", "text-embedding-3-small"),
    effort: {
      chat: str("OPENAI_EFFORT_CHAT", "medium"),
      extract: str("OPENAI_EFFORT_EXTRACT", "low"),
      rationale: str("OPENAI_EFFORT_RATIONALE", "minimal"),
      /** 축 애널리스트 — 사실 팩이 이미 좁아 깊은 추론이 필요 없다 */
      analyst: str("OPENAI_EFFORT_ANALYST", "low"),
      /** 리드 심사역 — 7개 판정문의 상호작용을 읽어야 한다 */
      lead: str("OPENAI_EFFORT_LEAD", "medium"),
    },
    /**
     * 계약서 OCR 전용 모델. 스캔본·사진은 텍스트 레이어가 없어 이미지로 읽어야 하므로
     * 비전 입력을 받는 모델이어야 한다. 기본은 본 모델과 동일하게 두고,
     * 인식률이 모자라면 이 값만 상위 모델로 올린다.
     */
    ocrModel: str("OPENAI_OCR_MODEL") || str("OPENAI_MODEL", "gpt-5-mini"),
    verbosity: str("OPENAI_VERBOSITY", "low"),
    maxToolTurns: num("OPENAI_MAX_TOOL_TURNS", 5),
    timeoutMs: num("OPENAI_TIMEOUT_MS", 60_000),
    store: bool("OPENAI_STORE", false),
  },

  /**
   * 서류 원본 보관 (S3).
   *
   * 원본을 남기는 이유는 워크벤치의 원문 하이라이트다 — 필드의 bbox 는 twin 에 있지만
   * 그 위에 그릴 PDF 가 없으면 "근거를 보여준다"가 성립하지 않는다.
   * 키가 없으면 업로드를 건너뛰고 그 세션 안에서만 원문을 본다 (부팅은 죽지 않는다).
   */
  s3: {
    bucket: str("S3_BUCKET"),
    region: str("AWS_REGION", "ap-northeast-2"),
    accessKeyId: str("AWS_ACCESS_KEY_ID"),
    secretAccessKey: str("AWS_SECRET_ACCESS_KEY"),
    sessionToken: str("AWS_SESSION_TOKEN"),
    /** MinIO·R2 등 S3 호환 스토리지를 쓸 때만 */
    endpoint: str("S3_ENDPOINT"),
    prefix: str("S3_PREFIX", "trade-documents"),
    /** 원문 열람용 presigned URL 유효시간 */
    signedUrlTtlSeconds: num("S3_SIGNED_URL_TTL", 900),
  },

  quant: {
    seed: num("QUANT_RNG_SEED", 20260803),
    nSimulations: num("QUANT_N_SIMULATIONS", 20_000),
    blockSize: num("QUANT_BLOCK_SIZE", 10),
    ewmaLambda: num("QUANT_EWMA_LAMBDA", 0.94),
    cvarAlpha: num("QUANT_CVAR_ALPHA", 0.05),
    coverageTarget: num("QUANT_COVERAGE_TARGET", 0.9),
    hedgeGridStep: num("QUANT_HEDGE_GRID_STEP", 0.05),
    lambdaCost: num("QUANT_LAMBDA_COST", 1.0),
    muLiquidity: num("QUANT_MU_LIQUIDITY", 0.5),
    nuMaturity: num("QUANT_NU_MATURITY", 0.3),
  },

  rag: {
    topK: num("RAG_TOP_K", 10),
    // 실측으로 정한 값 (scripts/rag-eval.ts). 감으로 정하면 정답을 찾고도 보류한다.
    minScore: num("RAG_MIN_SCORE", 0.44),
    /** 1위와 2~5위 평균의 차 — 결과가 평평하면 관련성이 없다고 본다 */
    minMargin: num("RAG_MIN_MARGIN", 0.03),
    maxCorrectiveRounds: num("RAG_MAX_CORRECTIVE_ROUNDS", 2),
  },

  doc: {
    lowConfidenceThreshold: num("DOC_LOW_CONFIDENCE_THRESHOLD", 0.75),
    maxUploadMb: num("DOC_MAX_UPLOAD_MB", 20),
    maxPages: num("DOC_MAX_PAGES", 30),
    /** 등록 자동입력에서 OCR 로 읽을 최대 페이지 — 계약 핵심 조건은 앞장에 있다 */
    ocrMaxPages: num("DOC_OCR_MAX_PAGES", 4),
    /** zip 패키지 1건에 담을 수 있는 문서 수 */
    packageMaxFiles: num("DOC_PACKAGE_MAX_FILES", 12),
    presentationPeriodDefault: num("DOC_PRESENTATION_PERIOD_DEFAULT", 21),
  },

  ops: {
    /**
     * /api/health 상세 진단을 여는 열쇠.
     *
     * 비어 있으면 상세는 **누구에게도** 열리지 않는다 — 키 누락이 곧 전체 공개가
     * 되는 실패 모드를 막기 위해서다 (부팅은 죽이지 않는다는 이 파일의 원칙과
     * 상세 노출은 별개다).
     */
    healthToken: str("HEALTH_TOKEN"),
  },

  /**
   * TradeGraph Live — 온톨로지 기반 이벤트 조건부 환위험 계층.
   *
   * 기본값은 전부 안전한 쪽이다. 키를 안 채우면 demo 로 뜨고,
   * demo 에서는 Chronos 자리에 mock 이 들어가되 절대 "Chronos-2" 로 표기되지 않는다.
   */
  tradeGraph: {
    /** demo | test | live | mixed */
    mode: str("TRADEGRAPH_MODE", "demo"),
    /** 사람 검토 큐(GET/POST)의 Bearer 토큰. 비면 엔드포인트는 fail-closed 한다. */
    reviewToken: str("TRADEGRAPH_REVIEW_TOKEN"),
    baseGraphPath: str("TRADEGRAPH_BASE_GRAPH_PATH", "data/tradegraph/base-v0.4"),
    /** 유사사건 최소 유사도. 미달이면 방향성 권고 대신 보류한다. */
    similarityThreshold: num("TRADEGRAPH_SIMILARITY_THRESHOLD", 0.38),
    analogLimit: num("TRADEGRAPH_ANALOG_LIMIT", 5),
    /** 이 신뢰도 미만의 mutation 은 사람 승인 큐로 간다. */
    autoCommitThreshold: num("TRADEGRAPH_AUTO_COMMIT_THRESHOLD", 0.82),
    /** 모델 간 중앙값 차이가 이 값을 넘으면 model_disagreement 로 표시하고 구간을 넓힌다. */
    modelDisagreementThreshold: num("TRADEGRAPH_MODEL_DISAGREEMENT_THRESHOLD", 0.32),
    /**
     * 시장 시계열 공변량(UST2Y·VIX) 주입 여부. **기본 false.**
     * 개선을 입증하기 전까지 켜지 않는다 (기획서 14장 평가원칙).
     */
    marketCovariates: bool("TRADEGRAPH_MARKET_COVARIATES", false),
    chronos: {
      /**
       * local | mock. mock 은 demo/test 에서만 허용되고, local 이 실패해도
       * 절대 mock 으로 조용히 강등하지 않는다 — 가짜 숫자가 진짜 행세를 하면 안 된다.
       */
      provider: str("CHRONOS_PROVIDER", "mock"),
      /** 같은 EC2 박스의 루프백. 이 포트는 보안그룹에 열지 않는다. */
      serviceUrl: str("CHRONOS_SERVICE_URL", "http://127.0.0.1:8100"),
    },
    /**
     * Neo4j 는 채택하지 않았다 (lib/tradegraph/neo4j.ts 주석 참고).
     * 호출부의 mirror 분기를 죽은 채로 두기 위해 빈 값으로 고정한다.
     */
    neo4j: { uri: "", username: "", password: "", database: "neo4j" },
  },
} as const;

/** 외부 호출을 실제로 해도 되는가 */
export function canCallExternal(): boolean {
  return !env.demoSafeMode && env.dataMode !== "fixture";
}

/** 토스 API 를 호출할 준비가 됐는가 (OAuth 는 id + secret 쌍이 모두 필요) */
export function tossConfigured(): boolean {
  return Boolean(env.toss.clientId && env.toss.clientSecret);
}

export function openaiConfigured(): boolean {
  return Boolean(env.openai.apiKey);
}

/** 공식 환율(ECOS)을 쓸 수 있는가 — 토스보다 우선한다 */
export function ecosConfigured(): boolean {
  return Boolean(env.market.ecosKey);
}

export function dbConfigured(): boolean {
  return Boolean(env.db.url);
}

/**
 * 서류 원본을 S3 에 보관할 수 있는가.
 *
 * EC2 인스턴스 역할처럼 정적 키 없이 자격증명이 주입되는 환경도 있으므로,
 * 버킷만 있으면 시도한다 — 자격증명은 SDK 의 기본 체인이 찾는다.
 */
export function s3Configured(): boolean {
  return Boolean(env.s3.bucket);
}

/** 부팅 시 1회 출력 — 무엇이 켜져 있고 무엇이 fixture 인지 명확히 한다 */
export function describeRuntime(): Record<string, string> {
  return {
    dataMode: env.demoSafeMode ? "fixture (DEMO_SAFE_MODE)" : env.dataMode,
    database: dbConfigured() ? "configured" : "MISSING",
    toss: tossConfigured()
      ? "configured"
      : env.toss.clientSecret
        ? "INCOMPLETE (client_id 없음)"
        : "MISSING",
    openai: openaiConfigured() ? "configured" : "MISSING",
    model: env.openai.model,
    ecos: ecosConfigured() ? "configured (공식 환율)" : "MISSING",
    market: [
      env.market.keximKey && "kexim",
      env.market.comtradeKey && "comtrade",
      env.market.bizinfoKey && "bizinfo",
    ]
      .filter(Boolean)
      .join(",") || "MISSING",
  };
}
