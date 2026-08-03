/**
 * 카테고리 스크리너 1명.
 *
 * lib/risk/agents/analyst.ts 를 그대로 본뜬다 — 모델 호출자(ModelCaller)를
 * 주입받는다. 테스트가 OpenAI 없이 돌아야 하기 때문이다. 기본값은 실제
 * 호출자이므로 프로덕션 호출부는 인자를 넘기지 않는다.
 */
import { effortFor, getOpenAI } from "@/lib/llm/client";
import { env } from "@/lib/env";
import { screenerInput, screenerInstructions } from "./prompts";
import type { ScreenedProduct, ScreeningPack } from "./types";
import { SCREENING_SCHEMA } from "./types";
import { validateScreening } from "./validate";

export interface ModelCallArgs {
  instructions: string;
  input: string;
  schema: unknown;
  schemaName: string;
  effort: string;
}

export type ModelCaller = (args: ModelCallArgs) => Promise<string>;

export const openaiCaller: ModelCaller = async (args) => {
  const response = await getOpenAI().responses.create({
    model: env.openai.model,
    instructions: args.instructions,
    input: [{ role: "user", content: args.input }],
    text: {
      format: {
        type: "json_schema",
        name: args.schemaName,
        schema: args.schema as Record<string, unknown>,
        strict: true,
      },
    },
    reasoning: { effort: args.effort as "minimal" | "low" | "medium" | "high" },
    store: env.openai.store,
  });
  return response.output_text;
};

export async function runScreener(
  pack: ScreeningPack,
  call: ModelCaller = openaiCaller,
): Promise<ScreenedProduct[]> {
  // 판정할 상품이 없으면 부르지 않는다 — 부르면 그건 창작이다.
  if (pack.items.length === 0) return [];

  const text = await call({
    instructions: screenerInstructions(pack.category),
    input: screenerInput(pack),
    schema: SCREENING_SCHEMA,
    schemaName: `screening_${pack.category}`,
    effort: effortFor("analyst"),
  });

  return validateScreening(JSON.parse(text), pack);
}
