/**
 * 챗 에이전트가 쓸 도구.
 *
 * 규칙 둘.
 *  1. **도구는 항상 근거(evidence)를 함께 반환한다.** 근거 없는 값은 LLM 에게 넘기지 않는다 —
 *     넘기는 순간 모델이 출처 없이 말하게 된다. (design/09 §4.2)
 *  2. **도구는 화면과 같은 twin 을 읽는다.** 이전에는 fixture 상수를 읽어서, 사용자가
 *     등록한 거래를 보고 있는데 챗은 데모 거래 조건을 말했다.
 *
 * 모든 도구는 `ToolContext` 를 받는다. 거래가 없으면 도구는 값을 지어내지 않고
 * "거래를 먼저 선택하세요"를 반환한다.
 */
import type { FunctionTool } from "openai/resources/responses/responses";

import { assembleTimeline } from "@/lib/timeline/assemble";
import { retrieve } from "@/lib/rag/retrieve";
import { buildDealFacts, evaluateCandidates } from "@/lib/rules/eligibility";
import type { EvidenceEntry } from "@/lib/evidence/types";
import type { DealTwin } from "@/lib/models/deal-twin";
import {
  forwardRateEvidence,
  fxSpotEvidence,
  getEvidenceById,
  simulationEvidence,
  sourceLabel,
  toKst,
} from "@/lib/evidence/registry";
import { analyzeHedge } from "@/lib/hedge/analysis";
import { buildExposure } from "@/lib/quant/exposure";
import { isoToKorean } from "@/lib/reference/country-names";
import { evidenceCurrency, fxPair } from "@/lib/fx/currencies";
import { getSpot } from "@/lib/sources/fx";

export interface ToolContext {
  twin: DealTwin | null;
  updatedAt?: string;
}

export interface ToolResult {
  result: unknown;
  /** 근거는 레지스트리에서 온다 — 화면과 챗이 같은 근거를 본다.
   *  (도구가 자체 문자열을 만들면 값의 출처가 바뀔 때 따라가지 못한다) */
  evidence: EvidenceEntry[];
}

const NO_DEAL: ToolResult = {
  result: {
    error: "선택된 거래가 없습니다. 거래를 먼저 등록하거나 선택한 뒤 다시 질문해 주세요.",
  },
  evidence: [],
};

/** 레지스트리에서 근거를 꺼낸다 */
async function pick(twin: DealTwin, ...ids: string[]): Promise<EvidenceEntry[]> {
  const found = await Promise.all(ids.map((id) => getEvidenceById(twin, id)));
  return found.filter((e): e is EvidenceEntry => Boolean(e));
}

const fn = (
  name: string,
  description: string,
  properties: Record<string, unknown> = {},
  required: string[] = [],
): FunctionTool => ({
  type: "function",
  name,
  description,
  strict: false,
  parameters: { type: "object", properties, required, additionalProperties: false },
});

export const CHAT_TOOLS: FunctionTool[] = [
  fn("get_deal_twin", "현재 거래의 조건(수출입 구분·금액·통화·국가·결제방식·선적일·결제일)과 노출 금액을 조회한다."),
  fn(
    "get_fx_rate",
    "USD/KRW 현재 환율과 기준시각을 조회한다. 출처 표기는 응답의 source 를 그대로 쓴다. 환율 수치를 말하기 전에 반드시 호출한다.",
  ),
  fn(
    "simulate_hedge",
    "헤지비율별 결제일 원화 수취액 구간(90%)·CVaR·헤지비용을 계산한다. 헤지 효과를 말하기 전에 반드시 호출한다.",
    {
      hedge_ratio: {
        type: "number",
        description: "헤지 비율 0.0~1.0. 사용자가 지정하지 않으면 0.6",
      },
    },
  ),
  fn(
    "get_risk_profile",
    "7축 위험(환율·국가·거래처·결제·문서·유동성·준법) 점수·상위 요인·판정 보류 사유·하드블록을 조회한다.",
  ),
  fn(
    "list_candidates",
    "거래 조건으로 적격성 규칙을 평가해 금융·보험·헤지 후보와 배제 사유를 조회한다. " +
      "상품을 추천하기 전에 반드시 호출한다.",
  ),
  fn(
    "search_evidence",
    "상품 조건·UCP 600 규정·정책 공고에서 근거를 검색한다. " +
      "규정이나 절차를 설명하기 전에 호출한다. 근거를 찾지 못하면 결과가 abstain=true 로 온다.",
    { query: { type: "string", description: "검색할 내용" } },
    ["query"],
  ),
  fn("get_discrepancies", "L/C·계약서·Invoice 교차검증에서 발견된 불일치 목록을 severity 순으로 조회한다."),
  fn("get_timeline", "다가오는 거래·상품·문서 기한과 담당 채널을 조회한다."),
];

export async function runTool(
  name: string,
  args: Record<string, unknown>,
  ctx: ToolContext,
): Promise<ToolResult> {
  switch (name) {
    case "get_deal_twin":
      return ctx.twin ? getDealTwin(ctx.twin) : NO_DEAL;
    case "get_fx_rate":
      return getFxRate(ctx);
    case "simulate_hedge":
      return ctx.twin ? simulateHedge(ctx, Number(args.hedge_ratio ?? 0.6)) : NO_DEAL;
    case "get_risk_profile":
      return ctx.twin ? getRiskProfile(ctx.twin) : NO_DEAL;
    case "list_candidates":
      return ctx.twin ? listCandidates(ctx.twin) : NO_DEAL;
    case "search_evidence":
      return searchEvidence(String(args.query ?? ""), ctx.twin);
    case "get_discrepancies":
      return ctx.twin ? getDiscrepancies(ctx.twin) : NO_DEAL;
    case "get_timeline":
      return ctx.twin ? getTimeline(ctx.twin) : NO_DEAL;
    default:
      return { result: { error: `알 수 없는 도구: ${name}` }, evidence: [] };
  }
}

async function getDealTwin(twin: DealTwin): Promise<ToolResult> {
  const currency = twin.commercial.contractAmount.currency;
  const exposure =
    (twin.cashflows ?? []).length > 0 ? buildExposure(twin.cashflows, currency) : null;
  const iso =
    twin.identity.direction === "export"
      ? twin.identity.destinationCountry
      : twin.identity.originCountry;

  return {
    result: {
      dealId: twin.identity.dealId,
      companyName: twin.identity.companyName,
      direction: twin.identity.direction,
      country: iso ? `${isoToKorean(iso)}(${iso})` : "미입력",
      counterparty: twin.identity.counterpartyName ?? "미입력",
      currency,
      contractAmount: twin.commercial.contractAmount.amount,
      paymentMethod: twin.commercial.paymentMethod ?? "미입력",
      shipDate: twin.commercial.latestShipmentDate ?? "미입력",
      paymentDate: twin.commercial.expectedPaymentDate ?? "미입력",
      tenorDays: twin.commercial.tenorDays ?? null,
      hsCode: twin.identity.hsCode ?? null,
      grossReceivable: exposure ? Math.round(exposure.grossReceivable) : null,
      naturalHedge: exposure ? Math.round(exposure.naturalHedge) : null,
      netExposure: exposure ? Math.round(exposure.netExposure) : null,
      documentCount: (twin.documents ?? []).length,
      state: twin.governance.state,
      // 미입력 항목을 숨기지 않는다 — 모델이 값을 지어내지 않도록
      missingFields: missingFields(twin),
    },
    evidence: await pick(twin, "KSURE-GRADE"),
  };
}

function missingFields(twin: DealTwin): string[] {
  const missing: string[] = [];
  if (!twin.commercial.paymentMethod) missing.push("결제방식");
  if (!twin.commercial.latestShipmentDate) missing.push("선적예정일");
  if (!twin.commercial.expectedPaymentDate) missing.push("결제예정일");
  if (!twin.identity.counterpartyName) missing.push("거래처명");
  if (!twin.identity.hsCode) missing.push("HS코드");
  if ((twin.documents ?? []).length === 0) missing.push("업로드 서류");
  return missing;
}

async function getFxRate(ctx: ToolContext): Promise<ToolResult> {
  // 거래가 열려 있으면 그 계약통화를 답한다. 챗이 엔화 거래를 두고 달러 환율을
  // 말하면 사용자는 그게 자기 거래 통화인 줄 안다.
  const currency = evidenceCurrency(ctx.twin?.commercial?.contractAmount?.currency);
  const spot = await getSpot(fxPair(currency));
  const p = spot.provenance;
  return {
    result: {
      pair: spot.pair,
      rate: spot.rate,
      midRate: spot.midRate,
      unit: p.unit,
      asOf: toKst(p.asOf),
      source: sourceLabel(p.sourceId),
      freshness: p.qualityFlag,
    },
    evidence: [await fxSpotEvidence(currency)],
  };
}

/**
 * 헤지 분석. 화면(Hedge Lab)과 **동일한 함수**를 호출한다.
 * 두 곳이 각자 계산하면 챗이 화면과 다른 숫자를 말하게 된다.
 */
async function simulateHedge(ctx: ToolContext, rawRatio: number): Promise<ToolResult> {
  const twin = ctx.twin!;
  const ratio = Math.min(Math.max(Number.isFinite(rawRatio) ? rawRatio : 0.6, 0), 1);
  const analysis = await analyzeHedge({ twin, updatedAt: ctx.updatedAt, customRatio: ratio });

  if (!analysis.available) {
    return { result: { error: analysis.reason }, evidence: [] };
  }

  const custom = analysis.custom!;
  const unhedged = analysis.scenarios.find((s) => s.id === "unhedged")!;

  return {
    result: {
      hedgeRatio: ratio,
      netExposure: Math.round(analysis.exposure.netExposure),
      currency: analysis.exposure.currency,
      naturalHedge: Math.round(analysis.exposure.naturalHedge),
      spotRate: analysis.spot,
      forwardRate: Math.round(analysis.forward * 100) / 100,
      horizonDays: analysis.horizonDays,
      krwP05: Math.round(custom.krwP05),
      krwP50: Math.round(custom.krwP50),
      krwP95: Math.round(custom.krwP95),
      hedgeCostKrw: Math.round(custom.costKrw),
      cvar05Krw: Math.round(custom.cvarKrw),
      cvar05UnhedgedKrw: Math.round(unhedged.cvarKrw),
      cvarImprovementKrw: Math.round(custom.cvarKrw - unhedged.cvarKrw),
      cvarImprovementPct:
        Math.round(((custom.cvarKrw - unhedged.cvarKrw) / unhedged.cvarKrw) * 1000) / 10,
      overHedgeRiskKrw: Math.round(custom.overHedgeRisk),
      // 화면의 4안을 그대로 준다 — 사용자가 본 것과 같은 표를 설명할 수 있어야 한다
      scenarios: analysis.scenarios.map((s) => ({
        label: s.label,
        hedgeRatio: s.hedgeRatio,
        basis: s.basis,
        krwP05: Math.round(s.krwP05),
        krwP95: Math.round(s.krwP95),
        cvar: Math.round(s.cvarKrw),
        cost: Math.round(s.costKrw),
      })),
      assumptions: analysis.assumptions,
      spotAsOf: toKst(analysis.spotProvenance.asOf),
      computedAt: toKst(new Date().toISOString()),
      caution: "환율 방향을 예측하지 않으며, 실제 가격·한도는 KB 상담에서 확인해야 합니다.",
    },
    evidence: [
      await fxSpotEvidence(analysis.exposure.currency),
      await simulationEvidence(analysis.exposure.currency),
      await forwardRateEvidence(analysis.exposure.currency),
    ].filter((e): e is EvidenceEntry => Boolean(e)),
  };
}

const AXIS_LABEL: Record<string, string> = {
  fx: "환율",
  country: "국가",
  counterparty: "거래처",
  settlement: "결제",
  document: "문서",
  liquidity: "유동성",
  compliance: "준법",
};

/**
 * 위험 프로필. 판정된 축과 **보류된 축을 구분해서** 준다.
 * 보류를 0점으로 넘기면 모델이 "위험이 없습니다"라고 말한다.
 */
async function getRiskProfile(twin: DealTwin): Promise<ToolResult> {
  const risk = twin.risk;
  if (!risk) {
    return {
      result: { error: "아직 위험 분석이 실행되지 않았습니다. 거래를 재계산해 주세요." },
      evidence: [],
    };
  }

  return {
    result: {
      overallScore: risk.overallScore,
      overallLevel: risk.overallLevel,
      assessedAxes: risk.assessedAxes,
      abstainedAxes: risk.abstainedAxes,
      axes: risk.axes.map((a) => ({
        axis: AXIS_LABEL[a.axis] ?? a.axis,
        assessed: !a.abstained,
        score: a.score,
        level: a.level,
        confidence: Math.round(a.confidence * 100) / 100,
        abstainReason: a.abstainReason ?? undefined,
        topFactors: a.topFactors.map((f) => f.name),
        dataQualityNotes: a.dataQualityNotes,
        sources: a.provenance.map((p) => `${p.sourceId} (${p.asOf}, ${p.qualityFlag})`),
      })),
      hardBlocks: risk.hardBlocks.map((b) => ({
        category: b.category,
        message: b.message,
        rule: b.triggeredBy,
        escalateTo: b.escalateTo,
      })),
      computedAt: toKst(risk.computedAt),
      note:
        risk.hardBlocks.length > 0
          ? "하드블록이 있습니다. 점수와 무관하게 추천 경로가 중지되었음을 반드시 먼저 말하세요."
          : "판정 보류(abstained) 축은 '위험 없음'이 아니라 '근거 없음'입니다. 그렇게 설명하세요.",
    },
    evidence: await pick(twin, "KSURE-GRADE", "KSURE-RISK-INDEX", "OFAC-SCREEN"),
  };
}

/** 규칙 엔진 결과. 적격 후보와 **배제 사유**를 함께 준다. */
async function listCandidates(twin: DealTwin): Promise<ToolResult> {
  if ((twin.risk?.hardBlocks.length ?? 0) > 0) {
    return {
      result: {
        halted: true,
        hardBlocks: twin.risk!.hardBlocks.map((b) => b.message),
        note: "하드블록으로 추천 경로가 중지되었습니다. 상품을 제시하지 마세요.",
      },
      evidence: await pick(twin, "OFAC-SCREEN"),
    };
  }

  const facts = buildDealFacts(twin);
  const { eligible, excluded, rulesEvaluated } = await evaluateCandidates(
    facts,
    "balanced",
    twin.risk,
  );

  return {
    result: {
      rulesEvaluated,
      eligible: eligible.slice(0, 5).map((c) => ({
        name: c.productName,
        provider: c.provider,
        stage: c.stage,
        score: c.score,
        why: c.rationale,
        expectedEffect: c.expectedEffect,
        cost: c.costNote,
        unmetConditions: c.unmetConditions,
        requiredDocuments: c.requiredDocuments,
        applicationChannel: c.applicationChannel,
        finalAuthority: c.finalAuthority,
        passedGates: c.gates.filter((g) => g.passed).map((g) => g.description),
      })),
      excluded: excluded.map((c) => ({
        name: c.productName,
        reason: c.exclusionReason,
        gateId: c.gates.find((g) => !g.passed)?.gateId,
      })),
      note:
        "적격성은 결정적 규칙으로 판정했습니다. 조건·한도·가격은 설계 예시이며 " +
        "승인 가능성을 단정하지 않습니다.",
    },
    evidence: await pick(twin, "KSURE-GRADE"),
  };
}

/** pgvector 근거 검색. 근거가 부족하면 abstain 을 그대로 전달한다. */
async function searchEvidence(query: string, twin: DealTwin | null): Promise<ToolResult> {
  if (!query.trim()) {
    return { result: { error: "검색어가 비어 있습니다." }, evidence: [] };
  }

  // 거래 키워드는 검색 재순위에 쓰인다. 거래가 없으면 키워드 없이 검색한다.
  const dealKeywords = twin
    ? [
        twin.commercial.paymentMethod ?? "",
        twin.identity.destinationCountry
          ? isoToKorean(twin.identity.destinationCountry)
          : "",
        twin.commercial.contractAmount.currency,
      ].filter(Boolean)
    : [];

  const result = await retrieve(query, { dealKeywords });

  return {
    result: {
      abstain: result.abstain,
      guidance: result.guidance,
      rounds: result.rounds,
      // 보류일 때는 근거를 넘기지 않는다.
      // 관련성 낮은 chunk 를 함께 주면 모델이 "근거 없음"이라 말하면서도
      // 그 내용을 인용하는 모순된 답을 만든다.
      chunks: (result.abstain ? [] : result.chunks.slice(0, 5)).map((c) => ({
        title: c.title,
        text: c.text,
        clauseRef: c.clauseRef,
        // 모델에게도 라벨을 준다 — 원문 코드를 주면 답변에 그대로 인용한다.
        source: sourceLabel(c.sourceId),
        effectiveFrom: c.effectiveFrom,
        score: Math.round(c.score * 1000) / 1000,
      })),
      note: result.abstain
        ? "근거를 충분히 찾지 못했습니다. 추측하지 말고 확인이 필요하다고 답하세요."
        : undefined,
    },
    evidence: (result.abstain ? [] : result.chunks.slice(0, 3)).map((c) => ({
      id: c.chunkId,
      kind: "corpus" as const,
      source: sourceLabel(c.sourceId),
      sourceId: c.sourceId,
      title: c.title,
      summary: c.clauseRef ?? c.docGroup,
      asOf: `시행 ${c.effectiveFrom}`,
      quality: `유사도 ${(c.score * 100).toFixed(0)}%`,
      live: true,
      snippet: c.text,
      clauseRef: c.clauseRef ?? undefined,
    })),
  };
}

async function getDiscrepancies(twin: DealTwin): Promise<ToolResult> {
  const docs = twin.documents ?? [];
  const discrepancies = twin.discrepancies ?? [];

  if (docs.length === 0) {
    return {
      result: {
        discrepancies: [],
        note: "업로드된 서류가 없습니다. 계약서·신용장을 올리면 교차검증 12종이 실행됩니다.",
      },
      evidence: [],
    };
  }

  return {
    result: {
      documentCount: docs.length,
      documents: docs.map((d) => ({ type: d.docType, filename: d.filename })),
      discrepancies: discrepancies.map((d) => ({
        id: d.discrepancyId,
        severity: d.severity,
        rule: d.ruleId,
        checkType: d.checkType,
        title: d.title,
        detail: d.detail,
        where: d.docRefs.map((r) => `${r.documentId}:${r.fieldName}=${r.value}`),
        action: d.suggestedFix,
        regulationRefs: d.regulationRefs,
      })),
      note:
        discrepancies.length === 0
          ? "교차검증에서 불일치가 발견되지 않았습니다. 개설은행의 최종 서류심사를 대체하지 않습니다."
          : "사전점검 결과이며 개설은행의 최종 서류심사를 대체하지 않습니다.",
    },
    evidence: [],
  };
}

async function getTimeline(twin: DealTwin): Promise<ToolResult> {
  // 화면과 같은 조립 경로를 쓴다 — 챗이 화면과 다른 기한을 말하면 안 된다
  const currency = twin.commercial.contractAmount.currency;
  const exposure =
    (twin.cashflows ?? []).length > 0 ? buildExposure(twin.cashflows, currency) : null;

  const timeline = assembleTimeline({
    twin,
    netExposure: exposure ? { amount: exposure.netExposure, currency: exposure.currency } : null,
  });

  return {
    result: {
      items: timeline.items.map((t) => ({
        dueDate: t.dueDate,
        dDay: t.dDayLabel,
        title: t.title,
        detail: t.detail,
        owner: t.ownerChannel,
        status: t.status,
        blocking: t.blocking,
      })),
      // 기한을 만들지 못한 항목도 숨기지 않는다
      omitted: timeline.omitted,
      assumptions: timeline.assumptions,
      source: timeline.source === "uploaded_documents" ? "업로드된 서류" : "거래 등록 정보",
    },
    evidence: [],
  };
}
