"use client";

import { MessageCircle, Send, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { useEvidence } from "../components/EvidenceDrawer";
import { RichText } from "../components/RichText";
import type { EvidenceEntry } from "@/lib/evidence/types";
import type { DealTwin } from "@/lib/models/deal-twin";
import { amountLabel, dealView } from "@/lib/view/deal-view";

type ChatMessage = {
  role: "assistant" | "user";
  text: string;
  /** 이번 답변에서 실제로 호출된 도구 이름 */
  tools?: string[];
  evidence?: EvidenceEntry[];
  /** 서버 금칙어·미근거 수치 검사 결과 */
  guard?: {
    forbidden?: { pattern: string; matched: string }[];
    unsupportedNumbers?: string[];
  };
  streaming?: boolean;
};

const TOOL_LABELS: Record<string, string> = {
  get_deal_twin: "거래 조건 조회",
  get_fx_rate: "환율 조회",
  simulate_hedge: "헤지 시뮬레이션",
  get_risk_profile: "위험 진단 조회",
  list_candidates: "금융 후보 조회",
  get_discrepancies: "문서 불일치 조회",
  get_timeline: "기한 조회",
};

/** 호출 순서를 유지한 채 같은 도구를 묶어 [도구, 횟수] 로 만든다 */
function countTools(tools: string[]): [string, number][] {
  const counts = new Map<string, number>();
  for (const tool of tools) counts.set(tool, (counts.get(tool) ?? 0) + 1);
  return [...counts.entries()];
}

const GREETING: ChatMessage = {
  role: "assistant",
  text: "안녕하세요, 김하늘님. 이 거래는 환율과 L/C 선적일을 먼저 확인하는 것이 좋습니다. 계산이나 근거가 궁금하면 바로 물어보세요.",
};

/**
 * AI분석 탭의 떠 있는 챗 — 우하단 버튼 + 그 위로 열리는 오버레이 패널.
 *
 * 설계상 지켜야 할 두 가지.
 *
 * 1. 페이지를 밀지 않는다. 패널은 `position: fixed` 오버레이라 본문 열의
 *    폭에 영향을 주지 않는다. 예전에 폭을 깎던 드로어로 되돌리지 않는다.
 * 2. 패널은 **닫혀도 언마운트하지 않는다** — `hidden` 으로 감추기만 한다.
 *    언마운트하면 대화 스레드가 통째로 날아가고, 답변을 받다가 접었다 편
 *    사용자는 근거까지 잃는다. 감추기만 하면 스트리밍 중에 닫아도 답변이
 *    계속 쌓이고, 다시 열면 그대로 있다.
 *
 * 다만 보고 있는 거래가 바뀌면 대화를 버린다. 두 거래의 답변이 한 스레드에
 * 섞이면 어떤 답이 어떤 거래의 근거를 본 것인지 추적할 수 없다.
 */
export function AnalysisChat({
  twin,
  overallScore,
}: {
  twin: DealTwin;
  overallScore: number | null;
}) {
  const { open: openEvidence, register: registerEvidence } = useEvidence();
  const [question, setQuestion] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([GREETING]);
  // 기본값은 닫힘 — 분석 화면이 먼저고, 챗은 물어볼 때 부른다
  const [open, setOpen] = useState(false);

  const fabRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const closePanel = useCallback(() => {
    setOpen(false);
    // 포커스를 열었던 버튼으로 되돌린다. 닫는 순간 포커스가 body 로 떨어지면
    // 키보드 사용자는 탭 순서 맨 앞으로 튕겨 제자리를 잃는다.
    fabRef.current?.focus();
  }, []);

  // 열리면 포커스를 패널 안으로 옮긴다. 패널 자신(role=dialog)에 주어야
  // 스크린리더가 "AI 어시스턴트 대화상자"를 먼저 읽고 내용으로 들어간다.
  useEffect(() => {
    if (open) panelRef.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // 근거 드로어·모달이 위에 떠 있으면 Escape 는 그쪽 것이다.
      // 아래 깔린 패널이 먼저 닫히면 누른 것과 다른 게 사라진다.
      if (document.querySelector('[aria-modal="true"]')) return;
      closePanel();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, closePanel]);

  /*
   * 거래가 바뀌면 대화를 버린다.
   *
   * 두 거래의 답변이 한 스레드에 섞이면 어떤 답이 어떤 거래의 근거를 조회한
   * 것인지 추적할 수 없다 — 이 서비스에서 그것은 답을 지어낸 것과 같다.
   * effect 가 아니라 렌더 중 조정으로 처리한다. effect 로 하면 이전 거래의
   * 대화가 한 프레임 그려진 뒤 지워진다.
   */
  const [shownDealId, setShownDealId] = useState(twin.identity.dealId);
  if (shownDealId !== twin.identity.dealId) {
    setShownDealId(twin.identity.dealId);
    setMessages([GREETING]);
  }

  const deal = dealView(twin);

  // 새 답변이 붙으면 항상 마지막 줄이 보이게 한다.
  // 닫혀 있는 동안(display:none)에는 scrollHeight 가 0 이라 스크롤이 먹지 않는다 —
  // 그래서 `open` 도 의존성에 넣어 다시 열 때 마지막 줄로 내려준다.
  const messagesRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const box = messagesRef.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [messages, open]);

  /**
   * gpt-5-mini 툴콜 루프에 연결한다.
   * 모델이 수치를 지어내지 않고 도구로 조회해 말하며, 그 과정이 화면에 그대로 보인다.
   */
  async function sendQuestion(prompt?: string) {
    const value = (prompt ?? question).trim();
    if (!value || streaming) return;

    const history = messages.map((m) => ({ role: m.role, text: m.text }));
    setMessages((current) => [
      ...current,
      { role: "user", text: value },
      { role: "assistant", text: "", tools: [], streaming: true },
    ]);
    setQuestion("");
    setStreaming(true);

    const patchLast = (patch: Partial<ChatMessage>) =>
      setMessages((current) => {
        const next = [...current];
        const i = next.length - 1;
        next[i] = { ...next[i], ...patch };
        return next;
      });

    try {
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // 챗은 화면과 같은 거래를 본다 — 도구가 이 twin 을 읽는다
        body: JSON.stringify({ message: value, history, dealId: twin.identity.dealId }),
      });

      if (!response.ok || !response.body) {
        const detail = await response.json().catch(() => null);
        patchLast({
          text: detail?.error ?? "응답을 받지 못했습니다. 잠시 후 다시 시도해 주세요.",
          streaming: false,
        });
        return;
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let text = "";
      const tools: string[] = [];

      while (true) {
        const { done, value: chunk } = await reader.read();
        if (done) break;
        buffer += decoder.decode(chunk, { stream: true });

        // SSE 프레임은 빈 줄로 구분된다
        const frames = buffer.split("\n\n");
        buffer = frames.pop() ?? "";

        for (const frame of frames) {
          const eventLine = frame.split("\n").find((l) => l.startsWith("event: "));
          const dataLine = frame.split("\n").find((l) => l.startsWith("data: "));
          if (!eventLine || !dataLine) continue;

          const event = eventLine.slice(7).trim();
          let payload: Record<string, unknown> = {};
          try {
            payload = JSON.parse(dataLine.slice(6));
          } catch {
            continue;
          }

          if (event === "delta") {
            text += String(payload.text ?? "");
            patchLast({ text });
          } else if (event === "tool") {
            tools.push(String(payload.name));
            patchLast({ tools: [...tools] });
          } else if (event === "evidence" || event === "done") {
            const incoming = (payload.evidence ?? []) as EvidenceEntry[];
            patchLast({ evidence: incoming });
            // 챗이 조회한 근거도 드로어에서 열람 가능해야 한다
            registerEvidence(incoming);
          } else if (event === "guard") {
            patchLast({ guard: payload as ChatMessage["guard"] });
          } else if (event === "error") {
            text = text || String(payload.message ?? "오류가 발생했습니다.");
            patchLast({ text });
          }
        }
      }

      patchLast({ streaming: false });
    } catch {
      patchLast({
        text: "네트워크 오류로 응답을 받지 못했습니다.",
        streaming: false,
      });
    } finally {
      setStreaming(false);
    }
  }

  return (
    <>
      <button
        type="button"
        ref={fabRef}
        className="assistant-fab"
        aria-expanded={open}
        aria-controls="assistant-panel"
        aria-label={open ? "AI 어시스턴트 닫기" : "AI 어시스턴트 열기"}
        onClick={() => (open ? closePanel() : setOpen(true))}
      >
        {open ? <X size={17} aria-hidden="true" /> : <MessageCircle size={17} aria-hidden="true" />}
        <span aria-hidden="true">AI 어시스턴트</span>
      </button>

      {/*
       * 닫혀도 언마운트하지 않는다 — `hidden` 은 접근성 트리와 탭 순서에서도
       * 빼주므로, 대화 상태만 살리고 닫힌 패널로는 포커스가 들어가지 않는다.
       * 모달이 아니다(aria-modal=false): 패널을 연 채로 서브탭을 눌러도 된다.
       */}
      <div
        id="assistant-panel"
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="false"
        aria-label="AI 어시스턴트"
        className="assistant"
        hidden={!open}
      >
        <div className="assistant-head">
          <div>
            <strong>어시스턴트</strong>
            <span>
              <i className="dot ok" /> 거래 {deal.id} 연결됨
            </span>
          </div>
          <button
            type="button"
            className="icon-button"
            aria-label="어시스턴트 닫기"
            onClick={closePanel}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <div className="assistant-context">
          <span>{deal.id}</span>
          <i />
          <span>{amountLabel(deal.currency, deal.amount)}</span>
          <i />
          <span>위험 {overallScore === null ? "—" : Math.round(overallScore)}</span>
        </div>

        <div className="messages" aria-live="polite" ref={messagesRef}>
          {messages.map((message, index) => (
            /*
             * 역할 클래스를 `assistant` 로 쓰면 패널 자신의 `.assistant` 규칙이
             * 말풍선에도 걸려서 말풍선이 패널 전체를 덮어버린다.
             * 접두사를 붙여 분리한다.
             */
            <div
              className={`msg ${message.role === "user" ? "msg-user" : "msg-bot"}`}
              key={`${message.role}-${index}`}
            >
              {message.role === "user" ? null : (
                <span className="msg-avatar" aria-hidden="true">
                  AI
                </span>
              )}
              <div className="msg-bubble">
                {message.tools?.length ? (
                  <div className="tool-trace">
                    {/* 같은 도구를 여러 번 부르는 일이 흔하다(비율별 시뮬레이션).
                        칩을 그대로 늘어놓으면 답변보다 트레이스가 길어진다 */}
                    {countTools(message.tools).map(([tool, count]) => (
                      <span className="tool-chip" key={tool}>
                        {TOOL_LABELS[tool] ?? tool}
                        {count > 1 ? <em>×{count}</em> : null}
                      </span>
                    ))}
                  </div>
                ) : null}
                {message.streaming && !message.text ? (
                  <p className="msg-thinking">
                    <span className="thinking-dots" aria-hidden="true">
                      <i />
                      <i />
                      <i />
                    </span>
                    근거를 조회하는 중…
                  </p>
                ) : message.role === "user" ? (
                  <p>{message.text}</p>
                ) : (
                  /* 답변은 표·목록·줄바꿈을 그대로 살려 읽는다 */
                  <div className="msg-body">
                    <RichText text={message.text} />
                    {message.streaming ? <span className="typing-caret" /> : null}
                  </div>
                )}
                {message.guard?.forbidden?.length || message.guard?.unsupportedNumbers?.length ? (
                  <p className="guard-note">
                    <i className="dot danger" />
                    검증 경고:{" "}
                    {[
                      ...(message.guard.forbidden ?? []).map((f) => f.pattern),
                      ...(message.guard.unsupportedNumbers ?? []).map(
                        (n) => `근거 없는 수치 ${n}`,
                      ),
                    ].join(" · ")}
                  </p>
                ) : null}
                {message.evidence?.length ? (
                  <button
                    className="evidence-link"
                    onClick={() => openEvidence(message.evidence!.map((e) => e.id))}
                  >
                    근거 {message.evidence.length}건 ·{" "}
                    {message.evidence.map((e) => e.id).join(" · ")}
                  </button>
                ) : null}
              </div>
            </div>
          ))}
        </div>

        <div className="quick-prompts">
          <button
            disabled={streaming}
            onClick={() => sendQuestion("이 거래는 몇 % 를 헤지하는 게 좋고, 그 근거는 무엇인가요?")}
          >
            적정 헤지 비율
          </button>
          <button disabled={streaming} onClick={() => sendQuestion("추천된 금융 상품의 근거를 알려줘")}>
            금융 추천 근거
          </button>
          <button
            disabled={streaming}
            onClick={() => sendQuestion("서류에서 무엇이 문제인가요?")}
          >
            서류 이슈 설명
          </button>
        </div>

        <form
          className="composer"
          onSubmit={(event) => {
            event.preventDefault();
            sendQuestion();
          }}
        >
          <textarea
            aria-label="어시스턴트에게 질문"
            placeholder="이 거래에 대해 질문하세요"
            rows={2}
            value={question}
            onChange={(event) => setQuestion(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                sendQuestion();
              }
            }}
          />
          <button type="submit" aria-label="질문 보내기" disabled={streaming}>
            <Send size={15} />
          </button>
        </form>

        <p className="assistant-guardrail">
          답변은 의사결정 보조이며 거래·승인·법률 판단을 자동 실행하지 않습니다.
          <br />
          기업문서는 학습에 사용하지 않으며, 승인된 저장소와 마스킹 정책이 적용됩니다.
        </p>
      </div>
    </>
  );
}
