/**
 * 에이전트 실행 진행 상황 — 서버가 실제로 어느 단계를 돌고 있는지 그대로 흘려보낸다.
 *
 * 목적은 "기다림을 짧게 느끼게 하는 것"이지만, 그렇다고 가짜 진행바를 그리지 않는다.
 * 여기서 나가는 이벤트는 전부 **실제로 그 단계가 시작·종료된 시점**에 발생한다.
 * 서버가 죽거나 단계가 건너뛰어지면 화면에도 그대로 건너뛴 것으로 보인다.
 *
 * 프로토콜 (SSE):
 *   event: plan    data: { steps: AgentStepSpec[] }     ← 실행 전에 계획을 먼저 보낸다
 *   event: step    data: AgentStepEvent                 ← 단계별 상태 전이
 *   event: result  data: <각 API 의 정상 응답 본문>
 *   event: error   data: { message }
 */

export type AgentStepStatus = "pending" | "running" | "done" | "skipped" | "failed";

export interface AgentStepSpec {
  key: string;
  label: string;
  /** 이 단계가 실제로 무엇을 조회·계산하는지 */
  detail: string;
}

export interface AgentStepEvent {
  key: string;
  status: AgentStepStatus;
  note?: string;
}

/** 재계산 파이프라인이 내보내는 단계 — recomputeTwin 의 실제 순서와 1:1 이다 */
export const RECOMPUTE_STEPS: AgentStepSpec[] = [
  {
    key: "freshness",
    label: "참조 데이터 최신성 확인",
    detail: "OFAC 배포 서버와 한국은행에 직접 물어 적재된 사본이 최신 판본인지 대조합니다",
  },
  { key: "exposure", label: "현금흐름·노출 장부", detail: "결제일별 유입·유출을 상계해 순노출을 계산합니다" },
  /*
   * 위험 7축은 축별 애널리스트가 병렬로 판정한다 (design/14). 7개가 동시에 running
   * 으로 켜지는 것이 정상이다 — 실행이 실제로 병렬이므로 진행 표시도 그렇게 보인다.
   */
  {
    key: "risk:fx",
    label: "환율 애널리스트",
    detail: "만기까지의 변동성과 순노출을 읽고 판정합니다",
  },
  {
    key: "risk:country",
    label: "국가위험 애널리스트",
    detail: "K-SURE 국가신용등급과 등급대 이행실적을 읽습니다",
  },
  {
    key: "risk:counterparty",
    label: "거래처위험 애널리스트",
    detail: "신용위험지수와 제재 퍼지매칭 결과를 읽습니다",
  },
  {
    key: "risk:settlement",
    label: "결제위험 애널리스트",
    detail: "결제방식의 회수 확실성과 테너를 읽습니다",
  },
  {
    key: "risk:document",
    label: "문서위험 애널리스트",
    detail: "교차검증에서 남은 불일치의 지급거절 가능성을 읽습니다",
  },
  {
    key: "risk:liquidity",
    label: "유동성 애널리스트",
    detail: "유입·유출 간극이 운전자금에 주는 압박을 읽습니다",
  },
  {
    key: "risk:compliance",
    label: "준법 애널리스트",
    detail: "OFAC 제재명단 대조 결과와 고위험국 여부를 읽습니다",
  },
  {
    key: "risk:lead",
    label: "리드 심사역 종합",
    detail: "7개 판정을 모아 종합점과 축 간 상호작용을 판단합니다",
  },
  { key: "hedge", label: "환헤지 시뮬레이션", detail: "부트스트랩 20,000회 · CVaR 4개 안 비교" },
  { key: "candidates", label: "금융상품 적격성", detail: "상품 규칙 13종을 통과/배제 사유와 함께 평가" },
  { key: "timeline", label: "실행 일정 병합", detail: "거래·보험·금융 기한을 하나의 일정으로 정렬" },
  {
    key: "rationale",
    label: "판정 해설 작성",
    detail: "계산된 점수·하드블록·후보를 gpt-5-mini 가 읽고 담당자용 설명으로 옮깁니다",
  },
];

/** 거래 등록 = 검증 → 저장 → 재계산 (분석까지 한 번에 도는 경로) */
export const DEAL_CREATE_STEPS: AgentStepSpec[] = [
  { key: "intake", label: "거래 조건 해석", detail: "국가·통화·결제방식을 표준 코드로 정규화하고 현금흐름을 만듭니다" },
  { key: "persist", label: "거래 등록", detail: "DealTwin 을 생성하고 거래번호를 발급합니다" },
  ...RECOMPUTE_STEPS,
  { key: "save", label: "결과 저장", detail: "낙관적 잠금으로 twin 을 저장합니다" },
];

/**
 * 등록만 하는 경로 — 수출입관리 탭이 쓴다.
 *
 * 위험 7축·헤지·금융후보는 여기 없다. 그 계산은 AI분석 탭에서 사람이 시작한다.
 * 등록과 분석을 한 버튼에 묶으면 조건을 고치러 온 사람도 매번 분석을 기다려야 하고,
 * 분석 진행 과정은 등록 폼 아래에서 스쳐 지나가 아무도 읽지 않는다.
 */
export const DEAL_REGISTER_STEPS: AgentStepSpec[] = [
  { key: "intake", label: "거래 조건 해석", detail: "국가·통화·결제방식을 표준 코드로 정규화하고 현금흐름을 만듭니다" },
  { key: "persist", label: "거래 등록", detail: "DealTwin 을 생성하고 거래번호를 발급합니다" },
  { key: "documents", label: "서류 반영", detail: "패키지에서 읽은 서류와 교차검증 결과를 거래에 붙입니다" },
  { key: "save", label: "저장", detail: "낙관적 잠금으로 twin 을 저장합니다" },
];

/**
 * 계약서 자동입력 = 판독 → 조건 추출 → 정규화.
 *
 * 여기서 끝나면 등록 폼이 채워진 상태가 되고, 필수값이 모두 잡혔으면
 * 이어서 DEAL_CREATE_STEPS 가 그대로 실행된다(등록 → 1차 분석).
 */
export const CONTRACT_INTAKE_STEPS: AgentStepSpec[] = [
  { key: "read", label: "계약서 판독", detail: "텍스트 레이어가 없으면 OCR 모델이 페이지 이미지를 읽습니다" },
  { key: "fields", label: "거래 조건 추출", detail: "당사자·통화·금액·결제조건·선적일을 원문 인용과 함께 뽑습니다" },
  { key: "normalize", label: "값 정규화", detail: "국가·통화·결제방식·날짜를 등록 폼이 받는 형식으로 변환합니다" },
];

/**
 * 서류 패키지(zip) 인입 = 판독 → 분류 → 조건 → 누락점검 → 필드추출 → 교차검증.
 *
 * 누락 점검이 조건 추출 **뒤에** 오는 이유: 필요한 서류가 결제방식에 따라 달라진다
 * (L/C 거래면 신용장이 필수, 아니면 아니다). 그 결제방식은 계약서에서 읽는다.
 */
export const PACKAGE_INTAKE_STEPS: AgentStepSpec[] = [
  { key: "unpack", label: "패키지 판독", detail: "압축을 풀고 각 파일을 읽습니다. 스캔본은 OCR 모델이 판독합니다" },
  { key: "classify", label: "서류 분류", detail: "계약서·신용장·상업송장·선하증권 중 무엇인지 판별합니다" },
  { key: "conditions", label: "거래 조건 추출", detail: "계약서(없으면 신용장)에서 당사자·금액·결제조건을 읽습니다" },
  { key: "check", label: "누락 점검", detail: "거래 단계를 추정하고 그 단계의 필수 서류가 다 있는지 봅니다" },
  { key: "extract", label: "필드 추출", detail: "문서별 핵심 필드를 좌표와 함께 뽑습니다" },
  { key: "rules", label: "교차검증 12종", detail: "문서 사이의 금액·날짜·수량·조건 불일치를 판정합니다" },
];

/** 문서 분석 = 분류 → 추출 → 교차검증 → 병합 → 재계산 */
export const DOCUMENT_ANALYZE_STEPS: AgentStepSpec[] = [
  { key: "classify", label: "문서 분류", detail: "계약서·신용장·상업송장·선하증권 중 무엇인지 판별합니다" },
  { key: "extract", label: "필드 추출", detail: "문서별 핵심 필드를 좌표와 함께 뽑습니다 (규칙 + gpt-5-mini)" },
  { key: "rules", label: "교차검증 12종", detail: "문서 사이의 금액·날짜·수량·조건 불일치를 판정합니다" },
  { key: "merge", label: "거래 정보 병합", detail: "추출값을 거래 조건에 반영하고 충돌을 기록합니다" },
  ...RECOMPUTE_STEPS,
  { key: "save", label: "결과 저장", detail: "갱신된 twin 과 문서를 저장합니다" },
];

export type StepEmitter = (event: AgentStepEvent) => void;

/**
 * SSE 응답을 만든다.
 *
 * `emit` 은 동기 함수다 — 호출 즉시 프레임이 큐에 들어가므로
 * 오래 걸리는 단계 직전에 부르면 화면이 바로 그 단계로 넘어간다.
 */
export function sseResponse(
  plan: AgentStepSpec[],
  run: (emit: StepEmitter) => Promise<unknown>,
): Response {
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      const send = (event: string, data: unknown) => {
        if (closed) return;
        controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      };

      send("plan", { steps: plan });

      try {
        const result = await run((event) => send("step", event));
        send("result", result);
      } catch (error) {
        send("error", {
          message: error instanceof Error ? error.message : "분석 중 오류가 발생했습니다.",
        });
      } finally {
        closed = true;
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store, no-transform",
      Connection: "keep-alive",
      // nginx 가 버퍼링하면 단계가 한꺼번에 도착해 진행 표시가 무의미해진다
      "X-Accel-Buffering": "no",
    },
  });
}
