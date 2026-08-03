/**
 * 위험 가중치 로더.
 *
 * YAML 을 그대로 신뢰하지 않고 스키마를 검사한다.
 * 가중치 파일이 잘못되면 점수가 조용히 이상해지고, 그게 가장 나쁘다.
 * 필수 키가 없으면 부팅 시점에 던진다.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import YAML from "yaml";

import type { PaymentMethod, RiskAxis } from "@/lib/models/deal-twin";

const WEIGHTS_PATH = fileURLToPath(new URL("../../data/risk/weights.yaml", import.meta.url));

export interface RiskWeights {
  version: string;
  effectiveFrom: string;
  axisWeight: Record<RiskAxis, number>;
  fx: {
    ewmaLambda: number;
    volFullScale: number;
    exposureFloor: number;
    defaultHorizonDays: number;
    contextualWeight: number;
  };
  country: { scale: number };
  counterparty: {
    riskIndexWeight: number;
    fuzzySanctionPenalty: number;
    newCounterpartyPenalty: number;
  };
  settlement: {
    methodScore: Record<PaymentMethod, number>;
    methodLabel: Record<PaymentMethod, string>;
    tenorFullScaleDays: number;
    tenorMaxAdd: number;
  };
  document: { severity: Record<"critical" | "high" | "medium" | "low", number> };
  liquidity: { gapFullScaleDays: number };
  compliance: {
    fuzzyScore: number;
    highRiskGradeFrom: number;
    highRiskCountryScore: number;
  };
}

const AXES: RiskAxis[] = [
  "fx",
  "country",
  "counterparty",
  "settlement",
  "document",
  "liquidity",
  "compliance",
];

const METHODS: PaymentMethod[] = ["LC_SIGHT", "LC_USANCE", "OA", "DP", "DA", "TT_ADVANCE"];

/**
 * YAML 의 임의 중첩 구조. unknown 으로 두면 `raw.fx?.ewma_lambda` 마다 캐스팅이 필요하고
 * 그 캐스팅이 오히려 실수를 숨긴다. 대신 아래 req() 가 모든 필수 키의 존재를 검사하며,
 * 하나라도 없으면 부팅 시점에 던진다.
 */
interface YamlNode {
  [key: string]: YamlValue;
}
type YamlValue = string | number | boolean | null | undefined | YamlNode;

let _cache: RiskWeights | null = null;

/** 중첩 접근 — YAML 노드에서 경로를 따라간다. 없으면 undefined. */
function at(node: YamlValue, ...keys: string[]): YamlValue {
  let current: YamlValue = node;
  for (const key of keys) {
    if (current === null || typeof current !== "object") return undefined;
    current = current[key];
  }
  return current;
}

function req<T>(value: T | undefined | null, path: string): T {
  if (value === undefined || value === null) {
    throw new Error(`data/risk/weights.yaml: 필수 항목 누락 — ${path}`);
  }
  return value;
}

export function loadRiskWeights(): RiskWeights {
  if (_cache) return _cache;

  // YAML 은 임의 중첩 구조다. 아래 req() 가 필수 키 존재를 검사한다.
  const raw = YAML.parse(readFileSync(WEIGHTS_PATH, "utf8")) as YamlNode;

  const axisWeight = {} as Record<RiskAxis, number>;
  for (const axis of AXES) {
    axisWeight[axis] = Number(req(at(raw, "axis_weight", axis), `axis_weight.${axis}`));
  }

  const methodScore = {} as Record<PaymentMethod, number>;
  const methodLabel = {} as Record<PaymentMethod, string>;
  for (const m of METHODS) {
    methodScore[m] = Number(req(at(raw, "settlement", "method_score", m), `settlement.method_score.${m}`));
    methodLabel[m] = String(at(raw, "settlement", "method_label", m) ?? m);
  }

  _cache = {
    version: String(req(raw.version, "version")),
    effectiveFrom: String(req(raw.effective_from, "effective_from")),
    axisWeight,
    fx: {
      ewmaLambda: Number(req(at(raw, "fx", "ewma_lambda"), "fx.ewma_lambda")),
      volFullScale: Number(req(at(raw, "fx", "vol_full_scale"), "fx.vol_full_scale")),
      exposureFloor: Number(req(at(raw, "fx", "exposure_floor"), "fx.exposure_floor")),
      defaultHorizonDays: Number(req(at(raw, "fx", "default_horizon_days"), "fx.default_horizon_days")),
      contextualWeight: Number(
        req(at(raw, "fx", "contextual_weight"), "fx.contextual_weight"),
      ),
    },
    country: { scale: Number(req(at(raw, "country", "scale"), "country.scale")) },
    counterparty: {
      riskIndexWeight: Number(req(at(raw, "counterparty", "risk_index_weight"), "counterparty.risk_index_weight")),
      fuzzySanctionPenalty: Number(req(at(raw, "counterparty", "fuzzy_sanction_penalty"), "counterparty.fuzzy_sanction_penalty")),
      newCounterpartyPenalty: Number(req(at(raw, "counterparty", "new_counterparty_penalty"), "counterparty.new_counterparty_penalty")),
    },
    settlement: {
      methodScore,
      methodLabel,
      tenorFullScaleDays: Number(req(at(raw, "settlement", "tenor_full_scale_days"), "settlement.tenor_full_scale_days")),
      tenorMaxAdd: Number(req(at(raw, "settlement", "tenor_max_add"), "settlement.tenor_max_add")),
    },
    document: {
      severity: {
        critical: Number(req(at(raw, "document", "severity", "critical"), "document.severity.critical")),
        high: Number(req(at(raw, "document", "severity", "high"), "document.severity.high")),
        medium: Number(req(at(raw, "document", "severity", "medium"), "document.severity.medium")),
        low: Number(req(at(raw, "document", "severity", "low"), "document.severity.low")),
      },
    },
    liquidity: { gapFullScaleDays: Number(req(at(raw, "liquidity", "gap_full_scale_days"), "liquidity.gap_full_scale_days")) },
    compliance: {
      fuzzyScore: Number(req(at(raw, "compliance", "fuzzy_score"), "compliance.fuzzy_score")),
      highRiskGradeFrom: Number(req(at(raw, "compliance", "high_risk_grade_from"), "compliance.high_risk_grade_from")),
      highRiskCountryScore: Number(req(at(raw, "compliance", "high_risk_country_score"), "compliance.high_risk_country_score")),
    },
  };

  return _cache;
}

/** 화면·근거에 "어느 버전 규칙으로 계산했는가"를 표시하기 위해 */
export function riskRuleVersion(): string {
  return `risk-weights@${loadRiskWeights().version}`;
}
