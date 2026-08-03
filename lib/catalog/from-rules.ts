/**
 * ProductRule → CatalogProduct.
 *
 * 기존 13개를 카탈로그로 이전하는 유일한 경로다. YAML 의 description·required 가
 * 이미 한국어 문장이므로 게이트를 자연어로 되돌리는 데 손실이 없다.
 *
 * 여기서 만든 body_text 가 앞으로 스크리닝 에이전트의 판정 근거가 된다.
 * 조건을 빠뜨리면 그 조건은 영원히 판정되지 않는다.
 */
import type { GateSpec, ProductRule } from "@/lib/rules/engine";
import type { CatalogProduct } from "./types";

function describeValue(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (Array.isArray(value)) return value.join(" · ");
  if (typeof value === "boolean") return value ? "예" : "아니오";
  return String(value);
}

/**
 * required 가 없는 게이트를 렌더링한다. value 만 찍으면 op(gte/lte/...)가
 * 사라져 "100000 이상"과 "100000 이하"가 똑같이 "100000"으로 보인다.
 * body_text 는 스크리닝 에이전트의 유일한 판정 근거이므로 이/미만·초과/이상
 * 구분이 사라지면 안 된다. required 가 있으면(사람이 쓴 문구) 그대로 우선한다.
 */
function describeGate(g: Pick<GateSpec, "op" | "value">): string {
  const value = describeValue(g.value);
  switch (g.op) {
    case "gte":
      return `${value} 이상`;
    case "lte":
      return `${value} 이하`;
    case "gt":
      return `${value} 초과`;
    case "lt":
      return `${value} 미만`;
    case "in":
      return `${value} 중 하나`;
    case "not_in":
      return `${value} 제외`;
    case "ne":
      return `${value} 아님`;
    case "exists":
      return "확인 필요";
    case "contains":
      return `${value} 포함`;
    case "eq":
    default:
      return value;
  }
}

export function ruleToBodyText(rule: ProductRule): string {
  const lines: string[] = [`${rule.product_name} (${rule.provider})`];

  if (rule.summary) lines.push("", rule.summary);

  if (rule.gates.length > 0) {
    lines.push("", "[적격 조건]");
    for (const g of rule.gates) {
      const requirement = g.required?.trim() || describeGate(g);
      lines.push(requirement ? `- ${g.description}: ${requirement}` : `- ${g.description}`);
    }
  }

  if (rule.soft_conditions && rule.soft_conditions.length > 0) {
    lines.push("", "[확인 사항]");
    for (const c of rule.soft_conditions) {
      lines.push(`- ${c.description}: ${c.unmet_message}`);
    }
  }

  const a = rule.action;
  lines.push("", "[신청]");
  if (a.expected_effect) lines.push(`- 기대효과: ${a.expected_effect}`);
  if (a.cost_note) lines.push(`- 비용: ${a.cost_note}`);
  if (a.required_documents?.length) lines.push(`- 필요서류: ${a.required_documents.join(", ")}`);
  if (a.application_channel) lines.push(`- 신청채널: ${a.application_channel}`);
  if (a.deadline_rule) lines.push(`- 기한: ${a.deadline_rule}`);
  lines.push(`- 최종권한: ${rule.final_authority}`);

  return lines.join("\n");
}

export function ruleToCatalogProduct(rule: ProductRule): CatalogProduct {
  return {
    product_id: rule.product_id,
    product_name: rule.product_name,
    provider: rule.provider,
    category: rule.category,
    stage: rule.stage,
    source_url: null,
    body_text: ruleToBodyText(rule),
    action_meta: {
      expected_effect: rule.action.expected_effect,
      cost_note: rule.action.cost_note,
      required_documents: rule.action.required_documents,
      application_channel: rule.action.application_channel,
      deadline_rule: rule.action.deadline_rule,
    },
    is_illustrative: rule.is_illustrative ?? true,
    final_authority: rule.final_authority,
    effective_from: rule.effective_from,
    effective_to: rule.effective_to ?? null,
  };
}
