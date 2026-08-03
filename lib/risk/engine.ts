/**
 * 위험 진단 7축 엔진.
 *
 * `lib/fixtures/demo-deal.ts` 의 손으로 쓴 `riskAxes` 배열을 대체한다.
 * 모든 축은 **실데이터**를 읽는다 — K-SURE 국가등급 258개국, 신용위험지수 26개국,
 * OFAC SDN 19,175건, fx_rates 782일, 문서규칙 12종 결과.
 *
 * 설계 원칙 4가지
 *
 *  1. **값이 없으면 보류한다(abstain).** 0점으로 채우면 "위험 없음"으로 읽힌다.
 *     26개국뿐인 신용위험지수에서 이건 실제로 자주 발생한다.
 *
 *  2. **하드블록은 점수에 섞지 않는다.** 제재 매칭은 종합점수를 올리는 게 아니라
 *     추천 경로를 중지시킨다. 평균에 녹이면 "제재 대상이지만 종합 낮음"이 나온다.
 *
 *  3. **모든 기여도를 노출한다.** 총점만 있는 게이지는 근거가 없는 것과 같다.
 *     각 축은 RiskFactor[] 로 무엇이 몇 점을 올렸는지 전부 반환한다.
 *
 *  4. **가중치는 데이터다.** `data/risk/weights.yaml` 에서 읽는다.
 *     규칙 변경이 코드 변경이 아니어야 감사가 가능하다.
 */
import type {
  CashFlow,
  DealTwin,
  Discrepancy,
  HardBlock,
  Provenance,
  RiskAxis,
  RiskAxisResult,
  RiskFactor,
  RiskProfile,
} from "@/lib/models/deal-twin";
import type { DealContextRecord } from "@/lib/tradegraph/types";
import { currencySpec, fxPair } from "@/lib/fx/currencies";
import { daysUntil } from "@/lib/quant/exposure";
import { ewmaVolatility } from "@/lib/quant/simulate";
import { getDailySeries } from "@/lib/sources/fx";
import {
  getCountryGrade,
  getCountryRiskIndex,
  getRiskIndexDistribution,
  getSanctionsAsOf,
  screenSanctions,
} from "@/lib/reference/queries";
import { loadRiskWeights, type RiskWeights } from "./weights";

export interface RiskContext {
  now?: Date;
  /** 문서 교차검증 결과 — document 축의 유일한 입력 */
  discrepancies?: Discrepancy[];
  /** 순노출(USD). 없으면 계약금액으로 대체하고 그 사실을 노트에 남긴다 */
  netExposureUsd?: number | null;
  /** Commit gate 이후 저장된 거래별 TradeGraph 결과만 허용한다. */
  tradeGraphContext?: DealContextRecord | null;
}

const LEVEL_CUTOFF = { low: 35, medium: 65 } as const;

function levelOf(score: number): "low" | "medium" | "high" {
  if (score < LEVEL_CUTOFF.low) return "low";
  if (score < LEVEL_CUTOFF.medium) return "medium";
  return "high";
}

function abstain(axis: RiskAxis, reason: string, notes: string[] = []): RiskAxisResult {
  return {
    axis,
    score: null,
    level: "unknown",
    topFactors: [],
    confidence: 0,
    abstained: true,
    abstainReason: reason,
    dataQualityNotes: notes,
    provenance: [],
  };
}

function assessed(
  axis: RiskAxis,
  score: number,
  factors: RiskFactor[],
  confidence: number,
  provenance: Provenance[],
  notes: string[] = [],
): RiskAxisResult {
  const clamped = Math.max(0, Math.min(100, score));
  return {
    axis,
    score: Math.round(clamped * 10) / 10,
    level: levelOf(clamped),
    topFactors: factors.sort((a, b) => b.contribution - a.contribution).slice(0, 3),
    confidence: Math.max(0, Math.min(1, confidence)),
    abstained: false,
    abstainReason: null,
    dataQualityNotes: notes,
    provenance,
  };
}

/** stale 근거가 섞이면 신뢰도를 깎는다 — 배지만 띄우고 점수는 그대로 쓰는 건 반칙이다 */
function freshnessPenalty(provenance: Provenance[]): number {
  if (provenance.length === 0) return 1;
  const stale = provenance.filter((p) => p.qualityFlag === "stale").length;
  return 1 - 0.3 * (stale / provenance.length);
}

// -----------------------------------------------------------------------------
// 1. 환율 — fx_rates 실현변동성 × 노출비중 × 잔여기간
// -----------------------------------------------------------------------------

async function fxAxis(twin: DealTwin, ctx: RiskContext, w: RiskWeights): Promise<RiskAxisResult> {
  const currency = twin.commercial.contractAmount.currency;
  const contract = twin.commercial.contractAmount.amount;

  if (currency === "KRW") {
    return assessed("fx", 0, [], 1, [], ["원화 거래라 환위험이 발생하지 않습니다."]);
  }

  // 통화별 일별 시계열은 fx_rates 에 적재되어 있다 (`pnpm run fx:backfill:ecos`).
  // ECOS 항목코드가 없는 통화는 적재 자체가 불가능하므로 여기서 기권한다.
  const spec = currencySpec(currency);
  if (!spec) {
    return abstain(
      "fx",
      `${currency} 는 환율 시계열을 확보할 수 없는 통화입니다.`,
      ["한국은행 ECOS 고시 대상 통화에 한해 판정됩니다."],
    );
  }

  let series: Awaited<ReturnType<typeof getDailySeries>>;
  try {
    series = await getDailySeries(fxPair(currency));
  } catch {
    return abstain("fx", "환율 시계열을 읽지 못했습니다.");
  }
  if (series.rates.length < 60) {
    return abstain(
      "fx",
      `${currency} 환율 관측치가 ${series.rates.length}일치뿐이라 변동성을 추정할 수 없습니다.`,
      series.rates.length === 0 ? ["`pnpm run fx:backfill:ecos` 로 적재하면 판정됩니다."] : [],
    );
  }

  const logReturns = series.logReturns;

  const dailyVol = ewmaVolatility(logReturns, w.fx.ewmaLambda);
  const annualVol = dailyVol * Math.sqrt(252);

  const payDate = twin.commercial.expectedPaymentDate;
  const horizonDays = payDate ? Math.max(daysUntil(payDate, ctx.now), 0) : w.fx.defaultHorizonDays;
  const horizonVol = dailyVol * Math.sqrt(Math.max(horizonDays, 1));

  const net = ctx.netExposureUsd ?? contract;
  const exposureRatio = contract > 0 ? Math.min(net / contract, 1) : 0;

  // 잔여기간 변동성을 점수로 옮긴다. 기준: 만기 변동성 6% ≈ 만점
  const volScore = Math.min(horizonVol / w.fx.volFullScale, 1) * 100;
  let score = volScore * (w.fx.exposureFloor + (1 - w.fx.exposureFloor) * exposureRatio);

  // 변동성의 근거는 그 변동성을 계산한 시계열이다. 예전엔 'FX-VOL' 이라는
  // 레지스트리에 없는 id 를 가리켜 근거 링크가 항상 null 로 열렸다.
  const factors: RiskFactor[] = [
    {
      name: `만기(${horizonDays}일) 환율 변동성 ${(horizonVol * 100).toFixed(1)}%`,
      contribution: volScore / 100,
      direction: "increase",
      evidenceIds: ["FX-SERIES"],
    },
    {
      name: `순노출 비중 ${(exposureRatio * 100).toFixed(0)}%`,
      contribution: exposureRatio,
      direction: exposureRatio > 0.5 ? "increase" : "decrease",
      evidenceIds: ["EXPOSURE-NET"],
    },
    {
      name: `연환산 변동성 ${(annualVol * 100).toFixed(1)}% (관측 ${logReturns.length}일)`,
      contribution: Math.min(annualVol / 0.2, 1),
      direction: "increase",
      evidenceIds: ["FX-SERIES"],
    },
  ];

  const provenance = [series.provenance];
  let confidence = freshnessPenalty(provenance) * 0.95;
  const notes: string[] = [];
  if (ctx.netExposureUsd == null) {
    notes.push("자연헤지 상계 전 계약금액 기준입니다. 수입 캐시플로가 입력되면 순노출로 재계산됩니다.");
  }
  if (!payDate) notes.push(`결제예정일이 없어 기본 ${w.fx.defaultHorizonDays}일로 계산했습니다.`);

  const contextual = ctx.tradeGraphContext;
  if (contextual) {
    const assessment = contextual.assessment;
    const contextualScore = assessment.risk.currentScore;
    const ageDays = Math.max(
      0,
      ((ctx.now ?? new Date()).getTime() - Date.parse(contextual.updatedAt)) / 86_400_000,
    );
    const applicable =
      assessment.dealId === twin.identity.dealId &&
      assessment.exposure.currency === currency &&
      assessment.status !== "abstained" &&
      assessment.evidenceIds.length > 0 &&
      typeof contextualScore === "number" &&
      Number.isFinite(contextualScore) &&
      ageDays <= 7;

    if (applicable) {
      const contextualWeight = Math.max(0, Math.min(1, w.fx.contextualWeight));
      const baselineScore = score;
      score =
        baselineScore * (1 - contextualWeight) +
        contextualScore * contextualWeight;
      factors.push({
        name:
          `TradeGraph 조건부 ${assessment.risk.tail === "lower_receipt" ? "수취 하단" : "지급 상단"} ` +
          `위험 ${contextualScore.toFixed(1)}점`,
        contribution: contextualScore / 100,
        direction:
          contextualScore >= baselineScore ? "increase" : "decrease",
        evidenceIds: assessment.evidenceIds,
      });
      provenance.push({
        sourceId: `TRADEGRAPH:${contextual.eventId}`,
        asOf: assessment.asOf,
        fetchedAt: contextual.updatedAt,
        unit: "contextual_risk_score",
        basis: `validated contextual blend weight ${contextualWeight}`,
        qualityFlag: assessment.status === "confirmed" ? "ok" : "low_confidence",
        license: "internal",
      });
      confidence = Math.min(
        confidence,
        assessment.status === "confirmed" ? 0.85 : 0.7,
      );
      notes.push(
        `TradeGraph 조건부 위험을 초기 비중 ${(contextualWeight * 100).toFixed(0)}%로 혼합했습니다. ` +
          "이 비중은 KB 내부 기준이나 최적값이 아니며 백테스트로 재보정해야 합니다.",
      );
    } else {
      notes.push(
        assessment.status === "abstained"
          ? `TradeGraph 판단 보류: ${assessment.abstainReason ?? "근거 또는 모델 합의가 부족합니다."}`
          : ageDays > 7
            ? `TradeGraph snapshot이 ${Math.floor(ageDays)}일 경과해 점수에는 혼합하지 않았습니다.`
            : "TradeGraph snapshot의 거래·통화·Evidence가 현재 DealTwin과 맞지 않아 점수에는 혼합하지 않았습니다.",
      );
    }
  }

  return assessed("fx", score, factors, confidence, provenance, notes);
}

// -----------------------------------------------------------------------------
// 2. 국가 — K-SURE 국가신용등급 (OECD 1~7)
// -----------------------------------------------------------------------------

async function countryAxis(twin: DealTwin, w: RiskWeights): Promise<RiskAxisResult> {
  const iso = twin.identity.direction === "export"
    ? twin.identity.destinationCountry
    : twin.identity.originCountry;

  if (!iso) return abstain("country", "거래 상대국이 입력되지 않았습니다.");

  const grade = await getCountryGrade(iso);
  if (!grade) {
    return abstain(
      "country",
      `${iso} 는 K-SURE 국가신용등급 명단(258개국)에 없습니다.`,
      ["소멸국·속령이거나 평가 대상이 아닙니다. 임의 등급을 부여하지 않습니다."],
    );
  }

  // grade_score 는 0~60 이다. 축 점수 0~100 으로 늘린다.
  const score = (grade.gradeScore / 60) * 100 * w.country.scale;

  const factors: RiskFactor[] = [
    {
      name: `${grade.countryNameKo} 국가신용등급 ${grade.grade}등급 (1=최우량, 7=최고위험)`,
      contribution: grade.gradeScore / 60,
      direction: "increase",
      evidenceIds: ["KSURE-GRADE"],
    },
  ];

  const notes: string[] = [];
  if (grade.provenance.qualityFlag === "stale") {
    notes.push(`평가일 ${grade.provenance.asOf} — 갱신 주기(18개월)를 초과했습니다.`);
  }

  return assessed(
    "country",
    score,
    factors,
    freshnessPenalty([grade.provenance]),
    [grade.provenance],
    notes,
  );
}

// -----------------------------------------------------------------------------
// 3. 거래처 — K-SURE 신용위험지수 + 제재 유사매칭 + 신규여부
// -----------------------------------------------------------------------------

async function counterpartyAxis(twin: DealTwin, w: RiskWeights): Promise<RiskAxisResult> {
  const name = twin.identity.counterpartyName;
  const iso = twin.identity.counterpartyCountry ?? twin.identity.destinationCountry;

  const factors: RiskFactor[] = [];
  const provenance: Provenance[] = [];
  const notes: string[] = [];
  let score = 0;
  let confidence = 1;

  // (1) 국가 신용위험지수 — 26개국만 존재한다
  const idx = iso ? await getCountryRiskIndex(iso) : null;
  if (idx) {
    const dist = await getRiskIndexDistribution();
    // 분포 안에서의 상대 위치로 환산한다. 절대 % 를 그대로 점수로 쓰면
    // 최고값 63.1%(러시아) 때문에 나머지 25개국이 전부 0 근처에 몰린다.
    const span = dist && dist.max > dist.min ? dist.max - dist.min : 1;
    const relative = dist ? Math.min(Math.max((idx.riskIndex - dist.min) / span, 0), 1) : 0;
    score += relative * 100 * w.counterparty.riskIndexWeight;
    factors.push({
      name: `${idx.countryNameKo} 바이어 신용불량 비율 ${idx.riskIndex}% (${idx.baseYear}년, ${dist?.n ?? "?"}개국 중 상대위치 ${(relative * 100).toFixed(0)}%)`,
      contribution: relative,
      direction: "increase",
      evidenceIds: ["KSURE-RISK-INDEX"],
    });
    provenance.push(idx.provenance);
    if (idx.provenance.qualityFlag === "stale") {
      notes.push(`신용위험지수 최신 기준연도가 ${idx.baseYear}년입니다. 갱신되지 않은 공개 데이터입니다.`);
    }
  } else {
    confidence -= 0.35;
    notes.push(
      `${iso ?? "상대국"} 은 K-SURE 신용위험지수 공개 대상 26개국에 없습니다. 국가 단위 부실률 보정을 적용하지 못했습니다.`,
    );
  }

  // (2) 제재 유사매칭 — 완전일치는 compliance 하드블록이 가져간다.
  //     여기서는 fuzzy 만 '확인 필요' 신호로 쓴다.
  if (name) {
    const hits = await screenSanctions(name);
    const fuzzy = hits.filter((h) => h.matchType === "fuzzy");
    if (fuzzy.length > 0) {
      score += w.counterparty.fuzzySanctionPenalty;
      factors.push({
        name: `제재명단 유사 상호 ${fuzzy.length}건 (최고 유사도 ${(fuzzy[0].similarity * 100).toFixed(0)}%) — 동일인 여부 확인 필요`,
        contribution: fuzzy[0].similarity,
        direction: "increase",
        evidenceIds: ["OFAC-FUZZY"],
      });
      provenance.push(fuzzy[0].provenance);
      notes.push("유사매칭은 하드블록이 아닙니다. 동명이인·유사상호일 수 있어 준법 확인 대상으로만 올립니다.");
    }
  } else {
    confidence -= 0.3;
    notes.push("거래처명이 없어 제재·신용 조회를 수행하지 못했습니다.");
  }

  // (3) 신규 거래처 — 신용조사 이력이 없다
  const isNew = !twin.identity.counterpartyName || twin.governance.approvals.length === 0;
  if (isNew) {
    score += w.counterparty.newCounterpartyPenalty;
    factors.push({
      name: "신규 거래처 — 신용조사 이력 없음",
      contribution: w.counterparty.newCounterpartyPenalty / 100,
      direction: "increase",
      evidenceIds: ["DEAL-INTAKE"],
    });
  }

  if (factors.length === 0) {
    return abstain("counterparty", "거래처를 판정할 입력이 하나도 없습니다.", notes);
  }

  return assessed("counterparty", score, factors, freshnessPenalty(provenance) * confidence, provenance, notes);
}

// -----------------------------------------------------------------------------
// 4. 결제 — 결제방식 위험 등급표 (결정적 룰)
// -----------------------------------------------------------------------------

function settlementAxis(twin: DealTwin, w: RiskWeights): RiskAxisResult {
  const method = twin.commercial.paymentMethod;
  if (!method) return abstain("settlement", "결제방식이 입력되지 않았습니다.");

  const base = w.settlement.methodScore[method];
  if (base === undefined) return abstain("settlement", `알 수 없는 결제방식입니다: ${method}`);

  const factors: RiskFactor[] = [
    {
      name: `${w.settlement.methodLabel[method] ?? method} — 기준 위험 ${base}점`,
      contribution: base / 100,
      direction: "increase",
      evidenceIds: ["RULE-SETTLEMENT"],
    },
  ];

  let score = base;

  // 유전스 기간이 길수록 미회수 노출이 길어진다
  const tenor = twin.commercial.tenorDays ?? 0;
  if (tenor > 0) {
    const add = Math.min(tenor / w.settlement.tenorFullScaleDays, 1) * w.settlement.tenorMaxAdd;
    score += add;
    factors.push({
      name: `유전스 ${tenor}일`,
      contribution: add / 100,
      direction: "increase",
      evidenceIds: ["DEAL-INTAKE"],
    });
  }

  return assessed("settlement", score, factors, 1, [], [
    "결제방식 등급은 무역실무 통념에 기반한 내부 룰입니다. KB 내부 기준 연동 시 대체됩니다.",
  ]);
}

// -----------------------------------------------------------------------------
// 5. 문서 — 교차검증 규칙 12종 결과
// -----------------------------------------------------------------------------

function documentAxis(twin: DealTwin, ctx: RiskContext, w: RiskWeights): RiskAxisResult {
  const docs = twin.documents ?? [];
  if (docs.length === 0) {
    return abstain("document", "업로드된 서류가 없습니다. 계약서·신용장을 올리면 교차검증이 실행됩니다.");
  }

  const discrepancies = ctx.discrepancies ?? twin.discrepancies ?? [];
  const bySeverity = {
    critical: discrepancies.filter((d) => d.severity === "critical").length,
    high: discrepancies.filter((d) => d.severity === "high").length,
    medium: discrepancies.filter((d) => d.severity === "medium").length,
    low: discrepancies.filter((d) => d.severity === "low").length,
  };

  const score =
    bySeverity.critical * w.document.severity.critical +
    bySeverity.high * w.document.severity.high +
    bySeverity.medium * w.document.severity.medium +
    bySeverity.low * w.document.severity.low;

  const factors: RiskFactor[] = (["critical", "high", "medium", "low"] as const)
    .filter((s) => bySeverity[s] > 0)
    .map((s) => ({
      name: `${s.toUpperCase()} 불일치 ${bySeverity[s]}건`,
      contribution: (bySeverity[s] * w.document.severity[s]) / 100,
      direction: "increase" as const,
      evidenceIds: discrepancies.filter((d) => d.severity === s).map((d) => d.discrepancyId),
    }));

  if (factors.length === 0) {
    factors.push({
      name: `서류 ${docs.length}건 교차검증 통과 — 불일치 없음`,
      contribution: 0,
      direction: "decrease",
      evidenceIds: ["DOC-RULES"],
    });
  }

  // 낮은 신뢰도 필드가 많으면 이 축 자체의 신뢰도가 떨어진다
  const allFields = docs.flatMap((d) => d.fields);
  const lowConf = allFields.filter((f) => f.confidence < 0.7 && !f.userConfirmed).length;
  const confidence = allFields.length ? 1 - Math.min(lowConf / allFields.length, 0.5) : 0.5;

  const notes: string[] = [];
  if (lowConf > 0) notes.push(`추출 신뢰도가 낮은 필드 ${lowConf}건은 사용자 확인 대상입니다.`);
  if (docs.length < 2) notes.push("교차검증은 서류 2건 이상에서 의미가 있습니다. 현재 1건입니다.");

  return assessed("document", score, factors, confidence, [], notes);
}

// -----------------------------------------------------------------------------
// 6. 유동성 — 선적 후 자금 공백
// -----------------------------------------------------------------------------

function liquidityAxis(twin: DealTwin, ctx: RiskContext, w: RiskWeights): RiskAxisResult {
  const ship = twin.commercial.latestShipmentDate;
  const pay = twin.commercial.expectedPaymentDate;
  if (!ship || !pay) {
    return abstain("liquidity", "선적일 또는 결제예정일이 없어 자금 공백을 계산할 수 없습니다.");
  }

  const gapDays = Math.round(
    (new Date(pay).getTime() - new Date(ship).getTime()) / 86_400_000,
  );
  if (!Number.isFinite(gapDays)) return abstain("liquidity", "날짜 형식을 해석하지 못했습니다.");

  if (gapDays < 0) {
    return assessed("liquidity", 0, [
      { name: "결제일이 선적일보다 빠릅니다(선수금 구조)", contribution: 0, direction: "decrease", evidenceIds: ["DEAL-INTAKE"] },
    ], 1, [], ["결제일이 선적일보다 이릅니다. 입력을 확인하세요."]);
  }

  const score = Math.min(gapDays / w.liquidity.gapFullScaleDays, 1) * 100;
  const factors: RiskFactor[] = [
    {
      name: `선적 후 결제까지 ${gapDays}일 자금 공백`,
      contribution: Math.min(gapDays / w.liquidity.gapFullScaleDays, 1),
      direction: "increase",
      evidenceIds: ["DEAL-INTAKE"],
    },
  ];

  const receivable = (twin.cashflows ?? []).filter((c: CashFlow) => c.direction === "receivable");
  if (receivable.length > 1) {
    factors.push({
      name: `수취 흐름 ${receivable.length}건으로 분산 — 공백이 부분적으로 완화`,
      contribution: 0.2,
      direction: "decrease",
      evidenceIds: ["EXPOSURE-LEDGER"],
    });
  }

  return assessed("liquidity", score, factors, 1, [], [
    `기준: ${w.liquidity.gapFullScaleDays}일 공백을 100점으로 환산합니다.`,
  ]);
}

// -----------------------------------------------------------------------------
// 7. 준법 — 하드블록 판정 (점수 아님)
// -----------------------------------------------------------------------------

async function complianceAxis(
  twin: DealTwin,
  w: RiskWeights,
): Promise<{ axis: RiskAxisResult; hardBlocks: HardBlock[] }> {
  const hardBlocks: HardBlock[] = [];
  const factors: RiskFactor[] = [];
  const provenance: Provenance[] = [];
  const notes: string[] = [];

  const listAsOf = await getSanctionsAsOf();
  if (listAsOf) provenance.push(listAsOf);

  const targets = [
    { label: "거래처", value: twin.identity.counterpartyName },
    { label: "기업", value: twin.identity.companyName },
  ].filter((t) => t.value);

  if (targets.length === 0) {
    return {
      axis: abstain("compliance", "조회할 상호가 없습니다.", [
        "거래처명을 입력하면 OFAC SDN 19,175건과 대조합니다.",
      ]),
      hardBlocks: [],
    };
  }

  let score = 0;
  for (const t of targets) {
    const hits = await screenSanctions(t.value!);
    const exact = hits.filter((h) => h.matchType === "exact");

    for (const hit of exact) {
      hardBlocks.push({
        blockId: `HB-SANCTION-${hit.entityId}`,
        category: "sanctions",
        message: `${t.label} "${hit.name}" 이 ${hit.listId} 제재 명단과 일치합니다 (프로그램 ${hit.program ?? "미상"}, 기준일 ${hit.provenance.asOf}).`,
        triggeredBy: "COMPLIANCE.OFAC.EXACT_MATCH",
        escalateTo: "준법 담당",
        evidenceIds: [`OFAC-${hit.entityId}`],
      });
      provenance.push(hit.provenance);
    }

    const fuzzy = hits.filter((h) => h.matchType === "fuzzy");
    if (fuzzy.length > 0 && exact.length === 0) {
      score += w.compliance.fuzzyScore;
      factors.push({
        name: `${t.label} 유사 상호 ${fuzzy.length}건 — 준법 확인 필요`,
        contribution: fuzzy[0].similarity,
        direction: "increase",
        evidenceIds: [`OFAC-${fuzzy[0].entityId}`],
      });
    }
  }

  // 제재 대상국 (OFAC 프로그램 기준으로 명단에 국가가 통째로 오르는 경우가 아니라,
  // K-SURE 최고위험 등급 7 을 별도 확인 신호로 쓴다. 하드블록으로 올리지는 않는다)
  const destGrade = await getCountryGrade(
    twin.identity.direction === "export" ? twin.identity.destinationCountry : twin.identity.originCountry,
  );
  if (destGrade && destGrade.grade >= w.compliance.highRiskGradeFrom) {
    score += w.compliance.highRiskCountryScore;
    factors.push({
      name: `${destGrade.countryNameKo} 국가등급 ${destGrade.grade} — 고위험국 추가 확인 대상`,
      contribution: 0.6,
      direction: "increase",
      evidenceIds: ["KSURE-GRADE"],
    });
    provenance.push(destGrade.provenance);
    notes.push("국가등급만으로 거래를 차단하지 않습니다. 제재 여부는 별도 판정입니다.");
  }

  if (hardBlocks.length > 0) {
    notes.push("하드블록이 발생했습니다. 위험 점수와 무관하게 추천 경로를 중지합니다.");
  }
  if (factors.length === 0 && hardBlocks.length === 0) {
    factors.push({
      name: `제재 명단 대조 완료 — 일치 없음 (${targets.length}개 상호)`,
      contribution: 0,
      direction: "decrease",
      evidenceIds: ["OFAC-SCREEN"],
    });
  }

  return {
    axis: assessed("compliance", score, factors, freshnessPenalty(provenance), provenance, notes),
    hardBlocks,
  };
}

// -----------------------------------------------------------------------------

/**
 * 축 점수 → 종합점. 리드 심사역이 실패했을 때 팀 계층이 그대로 쓴다
 * (lib/risk/agents/team.ts). 계산식이 두 곳에 있으면 조용히 갈라진다.
 */
export function aggregateOverall(
  axes: RiskAxisResult[],
  weights: RiskWeights = loadRiskWeights(),
): { overallScore: number | null; assessedAxes: number; abstainedAxes: number } {
  const scored = axes.filter((a) => !a.abstained && a.score !== null);

  // 축 가중치 × 축 신뢰도로 가중평균한다.
  // 보류 축은 분모에서도 빠진다 — 0 으로 넣으면 없는 위험을 만든다.
  let weightSum = 0;
  let acc = 0;
  for (const a of scored) {
    const weight = (weights.axisWeight[a.axis] ?? 1) * Math.max(a.confidence, 0.1);
    weightSum += weight;
    acc += (a.score as number) * weight;
  }

  return {
    overallScore: weightSum > 0 ? Math.round((acc / weightSum) * 10) / 10 : null,
    assessedAxes: scored.length,
    abstainedAxes: axes.length - scored.length,
  };
}

export async function computeRiskProfile(twin: DealTwin, ctx: RiskContext = {}): Promise<RiskProfile> {
  const w = loadRiskWeights();

  const [fx, country, counterparty, compliance] = await Promise.all([
    fxAxis(twin, ctx, w),
    countryAxis(twin, w),
    counterpartyAxis(twin, w),
    complianceAxis(twin, w),
  ]);

  const axes: RiskAxisResult[] = [
    fx,
    country,
    counterparty,
    settlementAxis(twin, w),
    documentAxis(twin, ctx, w),
    liquidityAxis(twin, ctx, w),
    compliance.axis,
  ];

  const { overallScore, assessedAxes, abstainedAxes } = aggregateOverall(axes, w);

  return {
    axes,
    overallScore,
    overallLevel: overallScore === null ? "unknown" : levelOf(overallScore),
    assessedAxes,
    abstainedAxes,
    hardBlocks: compliance.hardBlocks,
    computedAt: new Date().toISOString(),
  };
}
