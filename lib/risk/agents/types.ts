/**
 * 에이전트 팀이 주고받는 타입.
 *
 * 애널리스트는 사실 팩(AxisFactPack)만 보고 판정(AxisVerdict)을 낸다.
 * 팩에 없는 것은 인용할 수 없고, 인용하지 못한 판정은 validate.ts 가 버린다.
 */
import type { RiskAxis } from "@/lib/models/deal-twin";

/** 애널리스트에게 주는 사실 하나. 값은 이미 규칙 엔진이 계산한 것이다. */
export interface AxisFact {
  key: string;
  label: string;
  value: string;
  evidenceIds: string[];
}

export interface AxisFactPack {
  axis: RiskAxis;
  /** 거래 조건 — 모든 축이 공통으로 본다 */
  dealContext: string;
  facts: AxisFact[];
  /** 규칙 엔진 점수. 화면 병기용이며 애널리스트에게는 주지 않는다 */
  referenceScore: number | null;
  /** 사실이 없어 에이전트를 부를 필요조차 없는 경우의 사유 */
  unavailable: string | null;
}

export interface VerdictFactor {
  name: string;
  contribution: number;
  direction: "increase" | "decrease";
  evidenceIds: string[];
}

export interface AxisVerdict {
  axis: RiskAxis;
  score: number | null;
  level: "low" | "medium" | "high" | "unknown";
  abstained: boolean;
  abstainReason: string | null;
  factors: VerdictFactor[];
  confidence: number;
  assessment: string;
  dataQualityNotes: string[];
}

export interface LeadVerdict {
  overallScore: number | null;
  overallLevel: "low" | "medium" | "high" | "unknown";
  leadSummary: string;
  crossAxisNotes: string[];
}

/**
 * strict json_schema 는 additionalProperties:false 와 required 전체 나열을 요구한다.
 * 하나라도 빠지면 400 이 떨어진다 — 필드를 추가할 때 required 도 같이 고쳐야 한다.
 */
export const AXIS_VERDICT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "score",
    "level",
    "abstained",
    "abstainReason",
    "factors",
    "confidence",
    "assessment",
    "dataQualityNotes",
  ],
  properties: {
    score: {
      type: ["number", "null"],
      description: "0~100. 높을수록 위험. 보류면 null",
    },
    level: { type: "string", enum: ["low", "medium", "high", "unknown"] },
    abstained: { type: "boolean" },
    abstainReason: { type: ["string", "null"] },
    factors: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["name", "contribution", "direction", "factKeys"],
        properties: {
          name: { type: "string" },
          contribution: { type: "number", description: "0.0~1.0" },
          direction: { type: "string", enum: ["increase", "decrease"] },
          factKeys: {
            type: "array",
            items: { type: "string" },
            description:
              "이 요인의 근거가 된 사실의 key. 입력 목록에서 대괄호 안에 있던 값을 그대로 쓴다 " +
              "(예: fx_f1). 목록에 없는 key 를 쓰면 그 요인은 버려진다. 근거 ID 는 서버가 붙인다",
          },
        },
      },
    },
    confidence: { type: "number", description: "0.0~1.0" },
    assessment: { type: "string", description: "심사역용 판정문 2~4문장" },
    dataQualityNotes: { type: "array", items: { type: "string" } },
  },
} as const;

export const LEAD_VERDICT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["overallScore", "overallLevel", "leadSummary", "crossAxisNotes"],
  properties: {
    overallScore: { type: ["number", "null"] },
    overallLevel: { type: "string", enum: ["low", "medium", "high", "unknown"] },
    leadSummary: { type: "string", description: "종합 판정 3~5문장" },
    crossAxisNotes: {
      type: "array",
      items: { type: "string" },
      description: "축 하나만 봐서는 안 보이는 상호작용",
    },
  },
} as const;
