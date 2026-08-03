/**
 * 재계산 오케스트레이터 — 파이프라인의 심장.
 *
 * 입력(폼·문서)이 바뀌면 여기를 한 번 호출한다. 그러면 노출·위험·헤지·후보·일정이
 * 전부 같은 twin 에서 다시 계산되어 저장된다. 화면과 챗은 그 결과만 읽는다.
 *
 * 순서에 의미가 있다.
 *   신선도 확인 → 노출 → 위험 → (하드블록이면 중지) → 헤지 → 후보 → 일정
 *
 * 신선도 확인이 맨 앞인 이유: 위험 판정이 **어떤 판본의 참조 데이터로 이뤄졌는지**는
 * 판정 결과의 일부다. 판정을 끝낸 뒤에 확인하면, 뒤처진 명단으로 심사했다는 사실을
 * 결과 옆에 덧붙이는 꼴이 된다.
 *
 * 하드블록에서 멈추는 이유: 제재 대상 거래에 상품을 추천하고 나서
 * "그런데 제재 대상입니다"를 덧붙이는 화면은 만들면 안 된다.
 *
 * 멱등이다. 같은 twin 이면 같은 결과가 나온다 (헤지 seed 는 dealId 해시로 고정).
 */
import { createHash } from "node:crypto";

import type { StepEmitter } from "@/lib/agent/progress";
import { buildRationale } from "@/lib/analysis/rationale";
import { env } from "@/lib/env";
import { analyzeHedge, type HedgeAnalysisResult } from "@/lib/hedge/analysis";
import type { DealState, DealTwin, HedgeAnalysis } from "@/lib/models/deal-twin";
import { buildExposure, type ExposureLedger } from "@/lib/quant/exposure";
import { checkReferenceFreshness, freshnessNote } from "@/lib/reference/freshness";
import { computeRiskProfileByTeam } from "@/lib/risk/agents/team";
import { saveRiskSnapshot } from "@/lib/risk/snapshots";
import { riskRuleVersion } from "@/lib/risk/weights";
import { buildDealFacts, evaluateCandidates } from "@/lib/rules/eligibility";
import { assembleTimeline } from "@/lib/timeline/assemble";
import { getDeal, recordAudit, saveDeal, type DealRecord } from "@/lib/deal/repository";
import { getDealContext } from "@/lib/tradegraph/repository";

export interface RecomputeOptions {
  now?: Date;
  preference?: "cost" | "speed" | "stability" | "balanced";
  /** 저장하지 않고 결과만 본다 (미리보기·테스트) */
  dryRun?: boolean;
  /**
   * 단계 진행 알림. 화면의 진행 표시가 실제 실행과 어긋나지 않도록,
   * 각 단계를 **시작하기 직전**과 **끝난 직후**에 호출한다.
   */
  onStep?: StepEmitter;
  /**
   * deal_risk_snapshots.trigger 에 남길 값.
   *
   * 재평가 경로가 `reassess:{reassessmentId}` 를 넣는다. 이게 있어야 규칙 점수
   * 궤적과 맥락 위험 궤적을 **같은 지점에서** 이을 수 있다. 없으면 시각 근사로
   * 이어야 하고 그건 어긋난다.
   */
  snapshotTrigger?: string;
}

export interface RecomputeResult {
  twin: DealTwin;
  exposure: ExposureLedger | null;
  hedge: HedgeAnalysisResult | null;
  state: DealState;
  /** 각 단계가 실제로 실행됐는지 — "왜 이 화면이 비어 있는가"를 설명한다 */
  steps: { step: string; ran: boolean; note?: string }[];
  elapsedMs: number;
}

/** 같은 거래는 항상 같은 난수열을 쓴다. 거래마다는 다르다. */
function seedFor(dealId: string): number {
  const hash = createHash("sha256").update(dealId).digest();
  return hash.readUInt32BE(0);
}

export async function recomputeTwin(
  input: DealTwin,
  options: RecomputeOptions = {},
): Promise<RecomputeResult> {
  const started = Date.now();
  const now = options.now ?? new Date();
  const steps: RecomputeResult["steps"] = [];
  const twin: DealTwin = structuredClone(input);
  const currency = twin.commercial.contractAmount.currency;

  // 진행 알림. onStep 이 없으면 아무 일도 하지 않는다.
  const emit: StepEmitter = options.onStep ?? (() => {});
  /** steps 배열에 남기는 것과 화면으로 흘리는 것을 한 번에 처리한다 */
  const finish = (step: string, ran: boolean, note?: string) => {
    steps.push({ step, ran, note });
    emit({ key: step, status: ran ? "done" : "skipped", note });
  };

  /*
   * --- 0. 참조 데이터 최신성 -------------------------------------------------
   *
   * 유일하게 외부 서버를 직접 두드리는 단계다. 실패해도 분석은 적재분으로 완주하고,
   * "확인하지 못했다"만 남는다 — 확인 실패가 분석 실패가 되면 안 된다.
   */
  emit({ key: "freshness", status: "running" });
  const freshness = await checkReferenceFreshness().catch(() => null);
  twin.referenceFreshness = freshness;
  finish(
    "freshness",
    freshness !== null,
    freshness ? freshnessNote(freshness) : "참조 데이터 상태를 확인하지 못했습니다",
  );

  // --- 1. 노출 장부 ----------------------------------------------------------
  emit({ key: "exposure", status: "running" });
  let exposure: ExposureLedger | null = null;
  if ((twin.cashflows ?? []).length > 0) {
    exposure = buildExposure(twin.cashflows, currency, { now });
    finish("exposure", true, `현금흐름 ${twin.cashflows.length}건 상계`);
  } else {
    finish("exposure", false, "캐시플로가 없습니다 (결제예정일 미입력).");
  }

  // 검증·저장된 TradeGraph snapshot만 소비한다. 재계산 경로에서 수집이나
  // Chronos 네트워크 추론을 직접 실행하지 않아 기존 DealTwin 파이프라인을 안정적으로 유지한다.
  // 프로세스 재시작 뒤 memory context가 비어도 DealTwin에 저장된 마지막 snapshot은
  // 유지하되, risk engine이 신선도와 abstain 상태를 다시 검사한다.
  const freshContext = await getDealContext(twin.identity.dealId).catch(() => null);
  const contextual = freshContext ?? twin.tradeGraph ?? null;
  if (freshContext) twin.tradeGraph = structuredClone(freshContext);
  if (contextual) {
    twin.governance.modelVersions = {
      ...twin.governance.modelVersions,
      tradeGraph: contextual.forecastDistributionId,
    };
  }

  // --- 2. 위험 7축 — 애널리스트 7명 병렬 + 리드 종합 -------------------------
  const RISK_AXES = [
    "fx",
    "country",
    "counterparty",
    "settlement",
    "document",
    "liquidity",
    "compliance",
  ] as const;

  RISK_AXES.forEach((axis) => emit({ key: `risk:${axis}`, status: "running" }));

  // 이미 결론이 난 축은 아래 정리 단계에서 건드리지 않는다 —
  // 덮어쓰면 "판정 실패" 축이 초록불로 바뀐다 (클라이언트는 마지막 상태를 쓴다)
  const settledAxes = new Set<string>();

  twin.risk = await computeRiskProfileByTeam(twin, {
    now,
    discrepancies: twin.discrepancies,
    netExposureUsd: exposure?.netExposure ?? null,
    tradeGraphContext: contextual,
    onAxisDone: (axis, ok) => {
      settledAxes.add(axis);
      emit({
        key: `risk:${axis}`,
        status: ok ? "done" : "skipped",
        note: ok ? undefined : "판정 실패 — 규칙 점수로 대체",
      });
    },
    onLeadStart: () => emit({ key: "risk:lead", status: "running" }),
  });

  // 키가 없어 규칙 경로로 떨어졌으면 애널리스트 단계가 열린 채 남는다 — 그것만 닫는다
  RISK_AXES.filter((axis) => !settledAxes.has(axis)).forEach((axis) =>
    emit({ key: `risk:${axis}`, status: "done", note: "규칙 판정" }),
  );
  emit({
    key: "risk:lead",
    status: "done",
    note: twin.risk.leadSummary ? undefined : "규칙 가중평균으로 종합",
  });

  // 위험 이력을 append 한다. 이게 없으면 "전일 대비" 를 말할 수 없다.
  // dryRun(미리보기)에서는 남기지 않는다 — 이력이 미리보기로 오염되면 안 된다.
  if (!options.dryRun) {
    await saveRiskSnapshot(
      twin.identity.dealId,
      twin.risk,
      options.snapshotTrigger ?? (contextual ? `event:${contextual.eventId}` : "input"),
    ).catch(() => {});
  }

  // --- 3. 하드블록이면 여기서 멈춘다 ------------------------------------------
  if (twin.risk.hardBlocks.length > 0) {
    twin.hedge = null;
    twin.candidates = [];
    twin.timeline = assembleTimeline({ twin, netExposure: null, now }).items;
    twin.governance.state = "HALTED";
    twin.governance.haltedReason = twin.risk.hardBlocks.map((b) => b.message).join(" / ");
    twin.governance.updatedAt = now.toISOString();

    finish("hedge", false, "하드블록으로 중지");
    finish("candidates", false, "하드블록으로 중지");
    finish("timeline", true, `${twin.timeline.length}건`);

    /*
     * 중지된 거래일수록 해설이 필요하다 — 화면에 남는 것이 "중지" 한 단어와
     * 규칙 메시지뿐이기 때문이다. 왜 막혔고 다음에 누가 무엇을 하는지를 옮긴다.
     */
    await explain(twin, emit, finish);

    return { twin, exposure, hedge: null, state: "HALTED", steps, elapsedMs: Date.now() - started };
  }

  // --- 4. 헤지 --------------------------------------------------------------
  emit({ key: "hedge", status: "running" });
  let hedge: HedgeAnalysisResult | null = null;
  try {
    hedge = await analyzeHedge({ twin, updatedAt: twin.governance.updatedAt, now });
    finish(
      "hedge",
      hedge.available,
      hedge.available ? `시나리오 ${hedge.scenarios.length}안 비교` : hedge.reason,
    );
  } catch (error) {
    finish("hedge", false, `분석 실패: ${error instanceof Error ? error.message : String(error)}`);
  }

  twin.hedge = hedge?.available ? toHedgeAnalysis(hedge, seedFor(twin.identity.dealId)) : null;

  // --- 5. 금융 후보 ----------------------------------------------------------
  emit({ key: "candidates", status: "running" });
  try {
    const facts = buildDealFacts(twin);
    const result = await evaluateCandidates(facts, options.preference ?? "balanced", twin.risk);
    // 배제 후보도 twin 에 남긴다. "왜 이건 안 되는가"가 화면의 핵심 기능이다.
    twin.candidates = [...result.eligible, ...result.excluded];
    finish(
      "candidates",
      true,
      `규칙 ${result.rulesEvaluated}개 · 적격 ${result.eligible.length} · 배제 ${result.excluded.length}`,
    );
  } catch (error) {
    twin.candidates = [];
    finish("candidates", false, `평가 실패: ${error instanceof Error ? error.message : String(error)}`);
  }

  // --- 6. 일정 --------------------------------------------------------------
  emit({ key: "timeline", status: "running" });
  const timeline = assembleTimeline({
    twin,
    netExposure: exposure ? { amount: exposure.netExposure, currency: exposure.currency } : null,
    now,
  });
  const contextualAction =
    contextual && contextual.assessment.evidenceIds.length > 0
      ? {
          itemId: `TG-MONITOR-${contextual.contextRunId}`,
          dueDate: new Date(now.getTime() + 86_400_000).toISOString().slice(0, 10),
          daysRemaining: 1,
          category: "payment" as const,
          title:
            contextual.assessment.status === "abstained"
              ? "TradeGraph 판단 보류 근거 재확인"
              : "TradeGraph 조건부 환위험·헤지 비용 재비교",
          ownerChannel: "KB 외환 상담",
          actionLabel:
            contextual.assessment.status === "abstained"
              ? "추가 공식 근거와 시장 확인 신호 점검"
              : "결제일까지 헤지비율별 현금흐름 비교",
          blocking: false,
          evidenceIds: contextual.assessment.evidenceIds,
        }
      : null;
  twin.timeline = [
    ...timeline.items,
    ...(contextualAction ? [contextualAction] : []),
  ].sort(
    (left, right) =>
      left.dueDate.localeCompare(right.dueDate) ||
      left.itemId.localeCompare(right.itemId),
  );
  finish(
    "timeline",
    true,
    `${twin.timeline.length}건 (근거 없어 생략 ${timeline.omitted.length}건 · 출처 ${timeline.source})`,
  );

  // --- 7. 상태 전이 ----------------------------------------------------------
  twin.governance.state = nextState(twin);
  twin.governance.haltedReason = null;
  twin.governance.updatedAt = now.toISOString();
  twin.governance.modelVersions = {
    ...twin.governance.modelVersions,
    risk: riskRuleVersion(),
  };

  /*
   * --- 8. 해설 -------------------------------------------------------------
   *
   * 맨 마지막이다. 앞의 결과를 전부 읽어야 하고, **판정에 영향을 주지 않는다** —
   * 여기서 실패해도 위의 값들은 이미 완성돼 있다. 상태 전이보다 뒤에 두어
   * 해설이 state 를 바꿀 수 없게 한다.
   */
  await explain(twin, emit, finish);

  return {
    twin,
    exposure,
    hedge,
    state: twin.governance.state,
    steps,
    elapsedMs: Date.now() - started,
  };
}

/**
 * 판정 해설 — 두 종료 경로(정상·하드블록)가 같은 방식으로 부른다.
 *
 * 실패해도 조용히 넘어가지 않는다. `buildRationale` 이 이유를 `unavailable` 에 담아
 * 돌려주고, 화면은 "해설을 만들지 못했다"를 그대로 쓴다. 다만 그 실패가 분석 실패로
 * 번지지는 않는다 — 판정은 이미 끝나 있다.
 */
async function explain(
  twin: DealTwin,
  emit: StepEmitter,
  finish: (step: string, ran: boolean, note?: string) => void,
): Promise<void> {
  emit({ key: "rationale", status: "running" });
  const rationale = await buildRationale(twin).catch(() => null);
  twin.rationale = rationale;

  if (!rationale || rationale.unavailable) {
    finish("rationale", false, rationale?.unavailable ?? "해설을 생성하지 못했습니다");
    return;
  }
  finish(
    "rationale",
    true,
    `${rationale.sections.length}개 문단 · ${rationale.model}` +
      (rationale.droppedSections ? ` · 근거 검증 탈락 ${rationale.droppedSections}건` : ""),
  );
}

/**
 * 상태 전이.
 *   INTAKE      조건만 입력됨
 *   STRUCTURE   서류가 붙음
 *   ANALYZE     위험·헤지·후보가 계산됨
 *   VERIFY      사용자 확인이 필요한 항목이 남음
 */
function nextState(twin: DealTwin): DealState {
  const needsConfirmation = (twin.documents ?? []).some((d) =>
    d.fields.some((f) => f.confidence < env.doc.lowConfidenceThreshold && !f.userConfirmed),
  );
  const hasBlockingDiscrepancy = (twin.discrepancies ?? []).some(
    (d) => d.severity === "critical" || d.severity === "high",
  );

  if (needsConfirmation || hasBlockingDiscrepancy) return "VERIFY";
  if (twin.candidates.length > 0 || twin.hedge) return "ANALYZE";
  if ((twin.documents ?? []).length > 0) return "STRUCTURE";
  return "INTAKE";
}

/** 화면용 분석 결과 → twin 에 저장할 요약형 */
function toHedgeAnalysis(result: HedgeAnalysisResult, seed: number): HedgeAnalysis {
  return {
    baseRate: result.spot,
    baseRateProvenance: result.spotProvenance,
    horizonDays: result.horizonDays,
    nSimulations: result.simulation.nSimulations,
    coverageTarget: env.quant.coverageTarget,
    exposureBuckets: result.exposure.buckets,
    scenarios: result.scenarios.map((s) => ({
      scenarioId: s.id,
      label: s.label,
      hedgeRatio: s.hedgeRatio,
      instruments: [],
      krwP05: s.krwP05,
      krwP50: s.krwP50,
      krwP95: s.krwP95,
      cvar05: s.cvarKrw,
      variance: s.variance ?? 0,
      totalCostKrw: s.costKrw,
      liquidityPenalty: s.liquidityPenalty ?? 0,
      maturityMismatchDays: result.exposure.maturityMismatchDays,
      suitedFor: s.suitedFor,
      evidenceIds: ["HEDGE-SIM"],
    })),
    stressResults: Object.fromEntries(result.stress.map((s) => [s.id, s.krw])),
    assumptions: [...result.assumptions, `시뮬레이션 난수 시드 ${seed} (거래 ID 해시 — 재실행 시 동일)`],
    computedAt: new Date().toISOString(),
  };
}

/**
 * 저장까지 하는 진입점. API 라우트가 이걸 쓴다.
 * 낙관적 잠금으로 저장하며, 충돌하면 다시 읽어 한 번 재시도한다.
 */
export async function recomputeDeal(
  dealId: string,
  options: RecomputeOptions = {},
): Promise<{ record: DealRecord; result: RecomputeResult } | null> {
  const existing = await getDeal(dealId);
  if (!existing) return null;

  const result = await recomputeTwin(existing.twin, options);
  if (options.dryRun) {
    return { record: { ...existing, twin: result.twin }, result };
  }

  let record: DealRecord;
  try {
    record = await saveDeal(result.twin, existing.lockToken);
  } catch {
    // 그 사이 다른 요청이 저장했다. 최신을 다시 읽어 한 번만 재계산한다.
    const fresh = await getDeal(dealId);
    if (!fresh) return null;
    const retry = await recomputeTwin(fresh.twin, options);
    record = await saveDeal(retry.twin);
    return { record, result: retry };
  }

  await recordAudit(dealId, {
    actor: "system",
    action: "deal.recompute",
    node: result.state,
    toolCalls: result.steps.filter((s) => s.ran).map((s) => s.step),
  });

  return { record, result };
}
