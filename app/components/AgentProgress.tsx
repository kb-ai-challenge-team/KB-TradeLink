"use client";

import { AlertTriangle, Check, Minus } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import type { AgentStepSpec, AgentStepStatus } from "@/lib/agent/progress";

/**
 * 에이전트 분석 진행 표시.
 *
 * 서버가 SSE 로 흘려보내는 **실제 단계 전이**만 그린다. 가짜 진행률을 만들지 않는다:
 *  · 단계 목록은 서버가 실행 직전에 보내는 `plan` 이 정한다
 *  · 진행률은 완료된 단계 수 / 전체 단계 수다 (시간 기반 추정이 아니다)
 *  · 건너뛴 단계는 완료가 아니라 "해당 없음"으로 남는다
 *
 * 1분 넘게 걸리는 문서 분석에서 "무엇을 하는 중인지"와 "얼마나 남았는지"를
 * 동시에 보여주는 것이 목적이다.
 */

interface StepState extends AgentStepSpec {
  status: AgentStepStatus;
  note?: string;
  /** 이 단계가 running 으로 바뀐 시각 */
  startedAt?: number;
  elapsedMs?: number;
}

export interface AgentRun {
  steps: StepState[];
  running: boolean;
  elapsedMs: number;
  error: string;
  /** SSE 엔드포인트를 호출하고 result 이벤트의 본문을 돌려준다 */
  start: <T>(url: string, body: unknown) => Promise<T>;
  reset: () => void;
}

export function useAgentRun(): AgentRun {
  const [steps, setSteps] = useState<StepState[]>([]);
  const [running, setRunning] = useState(false);
  const [elapsedMs, setElapsed] = useState(0);
  const [error, setError] = useState("");
  const startedRef = useRef(0);

  // 경과 시간은 1초 간격으로만 갱신한다 — 진행 중에만 타이머가 돈다
  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(() => setElapsed(Date.now() - startedRef.current), 250);
    return () => window.clearInterval(id);
  }, [running]);

  const reset = useCallback(() => {
    setSteps([]);
    setError("");
    setElapsed(0);
    setRunning(false);
  }, []);

  const start = useCallback(async <T,>(url: string, body: unknown): Promise<T> => {
    startedRef.current = Date.now();
    setSteps([]);
    setError("");
    setElapsed(0);
    setRunning(true);

    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
        body: JSON.stringify(body),
      });

      // 스트림이 아니면(입력 검증 실패 등) 평범한 JSON 오류다
      if (!response.ok || !response.body) {
        const detail = (await response.json().catch(() => null)) as {
          error?: string;
          issues?: { message: string }[];
        } | null;
        const message =
          detail?.error ??
          detail?.issues?.map((i) => i.message).join(" · ") ??
          "요청을 처리하지 못했습니다.";
        throw new Error(message);
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let result: T | null = null;
      let failure = "";

      const applyStep = (event: { key: string; status: AgentStepStatus; note?: string }) => {
        setSteps((current) =>
          current.map((step) => {
            if (step.key !== event.key) return step;
            const startedAt = event.status === "running" ? (step.startedAt ?? Date.now()) : step.startedAt;
            return {
              ...step,
              status: event.status,
              note: event.note ?? step.note,
              startedAt,
              elapsedMs:
                event.status !== "running" && startedAt ? Date.now() - startedAt : step.elapsedMs,
            };
          }),
        );
      };

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const frames = buffer.split("\n\n");
        buffer = frames.pop() ?? "";

        for (const frame of frames) {
          const lines = frame.split("\n");
          const name = lines.find((l) => l.startsWith("event: "))?.slice(7).trim();
          const raw = lines.find((l) => l.startsWith("data: "))?.slice(6);
          if (!name || !raw) continue;

          let payload: Record<string, unknown>;
          try {
            payload = JSON.parse(raw);
          } catch {
            continue;
          }

          if (name === "plan") {
            const plan = (payload.steps ?? []) as AgentStepSpec[];
            setSteps(plan.map((s) => ({ ...s, status: "pending" as AgentStepStatus })));
          } else if (name === "step") {
            applyStep(payload as unknown as { key: string; status: AgentStepStatus; note?: string });
          } else if (name === "result") {
            result = payload as T;
          } else if (name === "error") {
            failure = String(payload.message ?? "분석 중 오류가 발생했습니다.");
          }
        }
      }

      if (failure) throw new Error(failure);
      if (result === null) throw new Error("분석 결과를 받지 못했습니다.");

      setElapsed(Date.now() - startedRef.current);
      return result;
    } catch (e) {
      const message = e instanceof Error ? e.message : "분석 중 오류가 발생했습니다.";
      setError(message);
      throw e;
    } finally {
      setRunning(false);
    }
  }, []);

  return { steps, running, elapsedMs, error, start, reset };
}

function seconds(ms: number) {
  return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}초`;
}

export function AgentProgress({
  run,
  title = "에이전트 분석 진행 중",
  /**
   * 끝났을 때의 제목. 이 컴포넌트는 분석 말고 등록에도 쓰인다 —
   * 거래만 등록하고 끝난 실행에 "분석 완료"라고 쓰면 하지도 않은 판정을 했다고 말하는 것이다.
   */
  doneTitle = "분석 완료",
  description = "각 단계는 실제 조회·계산이 끝난 시점에 완료로 바뀝니다.",
}: {
  run: AgentRun;
  title?: string;
  doneTitle?: string;
  description?: string;
}) {
  const { steps, running, elapsedMs, error } = run;
  if (steps.length === 0 && !error) return null;

  const settled = steps.filter((s) => s.status === "done" || s.status === "skipped").length;
  const failed = steps.some((s) => s.status === "failed");
  const percent = steps.length ? Math.round((settled / steps.length) * 100) : 0;
  const active = steps.find((s) => s.status === "running");

  return (
    <section className="card agent-run" aria-live="polite">
      <div className="agent-run-head">
        <div>
          <strong>{running ? title : failed || error ? "중단되었습니다" : doneTitle}</strong>
          <p>{error || (running ? (active?.detail ?? description) : description)}</p>
        </div>
        <span className="agent-run-timer">
          {seconds(elapsedMs)}
          <small>
            {settled}/{steps.length} 단계
          </small>
        </span>
      </div>

      <div className="agent-run-bar" role="img" aria-label={`진행률 ${percent}%`}>
        <i className={failed ? "failed" : ""} style={{ width: `${percent}%` }} />
      </div>

      <ol className="agent-steps">
        {steps.map((step) => (
          <li key={step.key} className={`agent-step ${step.status}`}>
            <span className="agent-step-icon" aria-hidden="true">
              {step.status === "done" ? (
                <Check size={11} strokeWidth={3} />
              ) : step.status === "skipped" ? (
                <Minus size={11} strokeWidth={3} />
              ) : step.status === "failed" ? (
                <AlertTriangle size={11} strokeWidth={2.5} />
              ) : step.status === "running" ? (
                <i className="agent-spin" />
              ) : null}
            </span>
            <span className="agent-step-body">
              <strong>{step.label}</strong>
              <small>{step.note ?? step.detail}</small>
            </span>
            <span className="agent-step-time">
              {step.status === "done" && step.elapsedMs !== undefined
                ? seconds(step.elapsedMs)
                : step.status === "skipped"
                  ? "해당 없음"
                  : ""}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}
