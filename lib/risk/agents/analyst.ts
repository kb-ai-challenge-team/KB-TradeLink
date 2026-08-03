/**
 * 축 애널리스트 1명.
 *
 * 모델 호출자(ModelCaller)를 주입받는다 — 테스트가 OpenAI 없이 돌아야 하기 때문이다.
 * 기본값은 실제 호출자이므로 프로덕션 호출부는 인자를 넘기지 않는다.
 */
import { effortFor, getOpenAI } from "@/lib/llm/client";
import { env } from "@/lib/env";
import { analystInput, analystInstructions } from "./prompts";
import type { AxisFactPack, AxisVerdict } from "./types";
import { AXIS_VERDICT_SCHEMA } from "./types";
import { validateVerdict } from "./validate";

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

export async function runAxisAnalyst(
  pack: AxisFactPack,
  call: ModelCaller = openaiCaller,
): Promise<AxisVerdict | null> {
  /*
   * 줄 사실이 없으면 부르지 않는다. 부르면 그건 창작이다.
   *
   * null 을 돌려준다 — abstain 판정이 아니라 "에이전트가 아무 판단도 하지 않았다"가
   * 사실이기 때문이다. 팀 계층은 이 축을 규칙 엔진 결과 그대로 둔다.
   *
   * 여기서 abstain 을 돌려주면 두 가지가 깨진다.
   *  1. 규칙이 확실히 판정한 축이 뒤집힌다. 원화 거래의 환위험은 0점 "낮음"인데
   *     (engine.ts 의 KRW 경로) topFactors 가 비어 있어 사실 팩이 unavailable 이 되고,
   *     확실히 아는 "위험 없음"이 화면에서 "판단 근거 없음"이 된다. 이 둘은
   *     절대 같아 보이면 안 된다 (deal-twin.ts RiskAxisResult.score 주석).
   *  2. decidedBy 가 "agent" 로 찍힌다. 모델을 부른 적조차 없는데 그렇게 표시하면
   *     그 필드가 존재하는 이유(폴백이 일어났는지 보여주기)가 사라진다.
   */
  if (pack.unavailable) return null;

  const text = await call({
    instructions: analystInstructions(pack.axis),
    input: analystInput(pack.dealContext, pack.facts),
    schema: AXIS_VERDICT_SCHEMA,
    schemaName: `axis_verdict_${pack.axis}`,
    effort: effortFor("analyst"),
  });

  return validateVerdict(pack.axis, JSON.parse(text), pack);
}
