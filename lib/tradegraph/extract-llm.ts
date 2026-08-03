/**
 * 자유 텍스트 사건 추출 — 공고문에서 **사실만** 뽑는다.
 *
 * 하네스의 extractEvent 는 구조화 입력이나 JSON 계약만 받고 자유 텍스트는 거부한다.
 * 옳은 기본값이다(추측으로 그래프를 오염시키지 않는다). 다만 FOMC 성명문·관세 공고처럼
 * 문장으로만 오는 발표는 그대로는 들어올 수 없다. 이 모듈이 그 입구를 연다.
 *
 * 세 가지로 모델을 묶는다. 셋 다 이 저장소가 이미 쓰는 방식이다.
 *
 *  1. **숫자를 지어낼 수 없게 한다.** 각 fact 에 원문 인용(quote)을 반드시 달게 하고,
 *     서버가 그 인용이 원문에 실제로 있는지 대조한다. 없으면 그 fact 를 버린다.
 *     Document Guard 가 좌표를 검증하는 것과 같은 원리다.
 *  2. **해석은 조건부로만.** CAUSES 를 만들지 못하게 하고, 방향 단정은 금칙 검사에
 *     걸리도록 문장으로만 남긴다.
 *  3. **온톨로지 밖은 거부.** eventType 은 허용 목록 안에서만 고르게 하고,
 *     못 고르면 그대로 두어 하네스의 스키마 확장 검토로 보낸다.
 *
 * 추출 신뢰도는 0.6 을 넘기지 않는다 — 자유 텍스트는 구조화 입력보다 불확실하고,
 * 커밋 게이트의 auto 임계값(0.82)에 절대 닿지 않아야 한다. 즉 **항상 사람 승인**이다.
 */
import { effortFor, getOpenAI } from "@/lib/llm/client";
import { env } from "@/lib/env";
import type { IncomingEventCandidate, SourceArtifact } from "@/lib/tradegraph/types";

/** 하네스의 KNOWN_EVENT_TYPES 와 같아야 한다. 밖의 개념은 스키마 확장 검토로 간다. */
const ALLOWED_EVENT_TYPES = [
  "CentralBankDecision",
  "EconomicDataRelease",
  "ExportControlRule",
  "LogisticsDisruption",
  "LogisticsRiskAssessment",
  "MarketObservationEvent",
  "MarketStressEpisode",
  "RegulationEffective",
  "SanctionsPolicyEvent",
  "SupportProgram",
  "TariffPolicy",
  "TradeNegotiationOutcome",
] as const;

const SYSTEM = `당신은 무역·거시 공고문에서 사실을 추출하는 도구입니다.

절대 규칙:
- 원문에 없는 수치·날짜·기관명을 만들지 마십시오. 모르면 비워 두십시오.
- 각 fact 에는 그 값이 나온 원문 구절을 quote 에 **그대로** 복사하십시오. 요약하지 마십시오.
- 인과를 단정하지 마십시오. 해석은 조건과 함께 조건부 문장으로만 쓰십시오.
- 환율·금리의 방향을 단정하지 마십시오.
- eventType 은 주어진 목록에서만 고르십시오. 해당 없으면 "UNMAPPED" 를 쓰십시오.`;

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  // strict 모드는 properties 의 모든 키를 required 에 요구한다. 선택값은 nullable 로 표현한다.
  required: [
    "eventType", "title", "description", "countries", "currencies",
    "indicators", "policyDomains", "riskTypes", "facts", "interpretations",
  ],
  properties: {
    eventType: { type: "string", enum: [...ALLOWED_EVENT_TYPES, "UNMAPPED"] },
    title: { type: "string" },
    description: { type: "string" },
    countries: { type: "array", items: { type: "string" } },
    currencies: { type: "array", items: { type: "string" } },
    indicators: { type: "array", items: { type: "string" } },
    policyDomains: { type: "array", items: { type: "string" } },
    riskTypes: { type: "array", items: { type: "string" } },
    facts: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["name", "value", "unit", "quote"],
        properties: {
          name: { type: "string" },
          value: { type: ["number", "string", "null"] },
          unit: { type: ["string", "null"] },
          /** 이 값이 나온 원문 구절. 서버가 원문과 대조한다. */
          quote: { type: "string" },
        },
      },
    },
    interpretations: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["statement", "conditions"],
        properties: {
          statement: { type: "string" },
          conditions: { type: "array", items: { type: "string" } },
        },
      },
    },
  },
} as const;

/** 공백·개행 차이를 흡수해 인용이 원문에 실제로 있는지 본다. */
function normalize(text: string): string {
  return text.replace(/\s+/gu, " ").toLowerCase();
}

export interface ExtractionResult {
  candidate: IncomingEventCandidate;
  /** 원문 대조에 실패해 버린 fact 수 — 감사에 남긴다 */
  droppedFacts: number;
}

export async function extractFromFreeText(
  artifact: SourceArtifact,
): Promise<ExtractionResult> {
  if (!env.openai.apiKey) {
    throw new Error("OPENAI_API_KEY 가 없어 자유 텍스트 추출을 수행하지 않습니다.");
  }

  const response = await getOpenAI().responses.create({
    model: env.openai.model,
    reasoning: { effort: effortFor("extract") },
    input: [
      { role: "system", content: SYSTEM },
      {
        role: "user",
        content:
          `발행기관: ${artifact.publisher}\n발표시각: ${artifact.publishedAt}\n\n` +
          `원문:\n${artifact.content.slice(0, 20_000)}`,
      },
    ],
    text: {
      format: { type: "json_schema", name: "event_extraction", schema: SCHEMA, strict: true },
    },
  });

  const raw = JSON.parse(response.output_text) as {
    eventType: string;
    title: string;
    description: string;
    countries?: string[];
    currencies?: string[];
    indicators?: string[];
    policyDomains?: string[];
    riskTypes?: string[];
    facts?: { name: string; value?: number | string | null; unit?: string | null; quote: string }[];
    interpretations?: { statement: string; conditions: string[] }[];
  };

  // ★ 원문 대조. 인용이 원문에 없으면 그 fact 는 모델이 만들어낸 것이다.
  const haystack = normalize(artifact.content);
  const kept: IncomingEventCandidate["facts"] = [];
  let dropped = 0;
  for (const fact of raw.facts ?? []) {
    const quote = normalize(fact.quote ?? "");
    if (quote.length < 4 || !haystack.includes(quote)) {
      dropped += 1;
      continue;
    }
    kept.push({
      name: fact.name,
      value: fact.value ?? null,
      unit: fact.unit ?? undefined,
      sourceQuote: fact.quote,
    });
  }

  return {
    droppedFacts: dropped,
    candidate: {
      // 목록 밖 개념은 그대로 흘려보내 하네스의 스키마 확장 검토를 타게 한다.
      eventType: raw.eventType === "UNMAPPED" ? "UnmappedConcept" : raw.eventType,
      title: raw.title,
      description:
        raw.description +
        (dropped > 0
          ? ` (원문 대조에 실패해 ${dropped}개 항목을 제외했습니다.)`
          : ""),
      eventTime: artifact.publishedAt,
      releasedAt: artifact.publishedAt,
      countries: raw.countries ?? [],
      currencies: raw.currencies ?? [],
      indicators: raw.indicators ?? [],
      policyDomains: raw.policyDomains ?? [],
      tradeDomains: [],
      riskTypes: raw.riskTypes ?? [],
      facts: kept,
      interpretations: (raw.interpretations ?? []).map((item) => ({
        statement: item.statement,
        conditions: [
          ...item.conditions,
          "자유 텍스트에서 자동 추출한 해석이며 사람 확인 전입니다.",
        ],
        confidence: 0.3,
      })),
      evidenceIds: [artifact.evidenceId],
      sourceReliability: artifact.sourceReliability,
      // 자유 텍스트는 auto-commit 임계값(0.82)에 절대 닿지 않는다 — 항상 사람 승인.
      extractionConfidence: kept.length > 0 ? 0.6 : 0.2,
      properties: {
        extractionMethod: "llm_free_text_v1",
        extractionModel: env.openai.model,
        droppedFacts: dropped,
        requiresOntologyExtension: raw.eventType === "UNMAPPED",
      },
    },
  };
}

/** 자유 텍스트 아티팩트에 structuredEvent 를 붙여 하네스로 넘긴다. */
export async function withExtractedEvent(
  artifact: SourceArtifact,
): Promise<{ artifact: SourceArtifact; droppedFacts: number }> {
  if (artifact.structuredEvent) return { artifact, droppedFacts: 0 };
  const result = await extractFromFreeText(artifact);
  return {
    artifact: { ...artifact, structuredEvent: result.candidate },
    droppedFacts: result.droppedFacts,
  };
}
