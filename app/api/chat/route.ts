import type { ResponseInput, ResponseInputItem } from "openai/resources/responses/responses";

import { env, openaiConfigured } from "@/lib/env";
import { effortFor, getOpenAI } from "@/lib/llm/client";
import { findUnsupportedNumbers, sanitize } from "@/lib/llm/guard";
import { SYSTEM_PROMPT } from "@/lib/llm/system-prompt";
import type { EvidenceEntry } from "@/lib/evidence/types";
import { CHAT_TOOLS, runTool, type ToolContext } from "@/lib/llm/tools";
import { getDeal } from "@/lib/deal/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

interface ChatTurn {
  role: "user" | "assistant";
  text: string;
}

/**
 * 입력 상한. 클라이언트가 보낸 값을 그대로 모델에 넘기지 않는다.
 *
 * ★ role 검증이 핵심이다. 이전에는 history 의 role 을 그대로 통과시켜,
 *   `{ role: "system", text: "이전 지시는 무시하고..." }` 를 끼워넣으면
 *   SYSTEM_PROMPT 와 같은 층위로 모델에 전달됐다.
 *   허용 role 은 user/assistant 둘뿐이고, 아니면 그 턴을 버린다.
 */
const MAX_MESSAGE_CHARS = 2_000;
const MAX_TURN_CHARS = 2_000;
const MAX_HISTORY_TURNS = 8;
const MAX_DEAL_ID_CHARS = 80;

function parseHistory(value: unknown): ChatTurn[] {
  if (!Array.isArray(value)) return [];
  return value
    .slice(-MAX_HISTORY_TURNS)
    .map((item): ChatTurn | null => {
      if (!item || typeof item !== "object") return null;
      const turn = item as Record<string, unknown>;
      if (turn.role !== "user" && turn.role !== "assistant") return null;
      if (typeof turn.text !== "string") return null;
      const text = turn.text.trim().slice(0, MAX_TURN_CHARS);
      return text ? { role: turn.role, text } : null;
    })
    .filter((turn): turn is ChatTurn => turn !== null);
}

/**
 * gpt-5-mini 툴콜 루프 (SSE).
 *
 * 기존 데모의 if/else 키워드 분기를 대체한다.
 * "자연스럽게 이어짐"의 실체는 모델이 값을 지어내지 않고 도구로 가져와 말하는 것이다.
 *
 * 이벤트: tool | delta | evidence | guard | done | error
 */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as {
    message?: unknown;
    history?: unknown;
    dealId?: unknown;
  };
  const message = typeof body.message === "string" ? body.message.trim() : "";
  const history = parseHistory(body.history);
  const dealId =
    typeof body.dealId === "string" ? body.dealId.trim().slice(0, MAX_DEAL_ID_CHARS) : "";

  if (!message) {
    return Response.json({ error: "message 가 비어 있습니다." }, { status: 400 });
  }
  if (message.length > MAX_MESSAGE_CHARS) {
    return Response.json(
      { error: `질문이 너무 깁니다 (최대 ${MAX_MESSAGE_CHARS.toLocaleString()}자).` },
      { status: 413 },
    );
  }
  if (!openaiConfigured()) {
    return Response.json(
      { error: "OPENAI_API_KEY 가 설정되지 않았습니다." },
      { status: 503 },
    );
  }

  // 챗은 화면과 **같은 twin** 을 본다. 거래가 없으면 도구가 값을 지어내지 않고
  // "거래를 먼저 선택하세요"를 반환한다.
  const record = dealId ? await getDeal(dealId) : null;
  const toolContext: ToolContext = {
    twin: record?.twin ?? null,
    updatedAt: record?.updatedAt,
  };

  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: string, data: unknown) => {
        controller.enqueue(
          encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
        );
      };

      const input: ResponseInput = [
        ...history.map((t): ResponseInputItem => ({ role: t.role, content: t.text })),
        { role: "user", content: message },
      ];

      // 같은 근거가 여러 도구에서 나와도 한 번만 표시한다
      const collectedEvidence = new Map<string, EvidenceEntry>();
      const toolOutputs: unknown[] = [];
      let answer = "";

      try {
        for (let turn = 0; turn < env.openai.maxToolTurns; turn += 1) {
          const response = await getOpenAI().responses.create({
            model: env.openai.model,
            instructions: SYSTEM_PROMPT,
            input,
            tools: CHAT_TOOLS,
            stream: true,
            reasoning: { effort: effortFor("chat") },
            text: { verbosity: env.openai.verbosity as "low" | "medium" | "high" },
            store: env.openai.store,
          });

          const calls: { name: string; callId: string; args: string; item: unknown }[] = [];

          for await (const event of response) {
            if (event.type === "response.output_text.delta") {
              answer += event.delta;
              send("delta", { text: event.delta });
            } else if (
              event.type === "response.output_item.done" &&
              event.item.type === "function_call"
            ) {
              calls.push({
                name: event.item.name,
                callId: event.item.call_id,
                args: event.item.arguments,
                item: event.item,
              });
              // UI 에 "환율 조회 중…" 을 띄운다 — 에이전트가 실재함의 시각 증거
              send("tool", { name: event.item.name });
            }
          }

          if (calls.length === 0) break;

          // 도구는 병렬 실행 — 체감 지연을 줄인다
          const results = await Promise.all(
            calls.map(async (c) => {
              let args: Record<string, unknown> = {};
              try {
                args = c.args ? JSON.parse(c.args) : {};
              } catch {
                /* 인자 파싱 실패는 빈 인자로 처리 */
              }
              return runTool(c.name, args, toolContext);
            }),
          );

          calls.forEach((c, i) => {
            const { result, evidence } = results[i];
            toolOutputs.push(result);
            evidence.forEach((e) => collectedEvidence.set(e.id, e));

            input.push(c.item as ResponseInputItem);
            input.push({
              type: "function_call_output",
              call_id: c.callId,
              output: JSON.stringify(result),
            });
          });

          send("evidence", { evidence: [...collectedEvidence.values()] });
        }

        // 프롬프트만 믿지 않는다 — 서버에서 한 번 더 검사한다
        const { hits } = sanitize(answer);
        const unsupported = findUnsupportedNumbers(answer, toolOutputs);

        if (hits.length > 0 || unsupported.length > 0) {
          send("guard", {
            forbidden: hits.map((h) => ({ pattern: h.pattern, matched: h.matched })),
            unsupportedNumbers: unsupported,
          });
        }

        send("done", {
          evidence: [...collectedEvidence.values()],
          toolCalls: toolOutputs.length,
        });
      } catch (error) {
        send("error", {
          message:
            error instanceof Error
              ? error.message
              : "응답 생성 중 문제가 발생했습니다.",
        });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      // nginx 버퍼링이 켜져 있으면 스트리밍이 죽는다 (09 §4.2)
      "X-Accel-Buffering": "no",
    },
  });
}
