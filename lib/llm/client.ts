import OpenAI from "openai";

import { env, openaiConfigured } from "@/lib/env";

let _client: OpenAI | null = null;

export function getOpenAI(): OpenAI {
  if (!openaiConfigured()) {
    throw new Error("OPENAI_API_KEY 가 없습니다. .env 를 확인하세요.");
  }
  if (!_client) {
    _client = new OpenAI({ apiKey: env.openai.apiKey, timeout: env.openai.timeoutMs });
  }
  return _client;
}

/**
 * gpt-5-mini 는 추론 모델이므로 temperature 를 쓰지 않는다.
 * 대신 reasoning.effort 로 용도별 깊이를 조절한다.
 */
export type Effort = "minimal" | "low" | "medium" | "high";

export function effortFor(
  kind: "chat" | "extract" | "rationale" | "analyst" | "lead",
): Effort {
  return env.openai.effort[kind] as Effort;
}
