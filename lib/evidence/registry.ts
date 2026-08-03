/**
 * 근거 레지스트리 — 화면의 모든 수치가 참조하는 단일 출처.
 *
 * 핵심 원칙: 근거는 **실제 Provenance 에서 생성**한다.
 * 정적 목록을 그대로 보여주면 값의 출처가 바뀌어도 근거가 그대로 남아 거짓말이 된다.
 * (첫 구현에서 환율이 토스에서 왔는데 근거는 "한국은행 ECOS"로 표시되던 버그의 원인)
 */
import { cached } from "@/lib/cache";
import { env } from "@/lib/env";
import { isLiveSource, sourceLabel, toKst } from "@/lib/evidence/source-labels";
import type { EvidenceEntry } from "@/lib/evidence/types";
import { referenceEvidence } from "@/lib/evidence/reference";
import { evidenceCurrency, fxPair } from "@/lib/fx/currencies";
import type { DealTwin } from "@/lib/models/deal-twin";
import { simulatePaths } from "@/lib/quant/simulate";
import { getDailySeries, getSpot } from "@/lib/sources/fx";

const QUALITY_LABELS: Record<string, string> = {
  ok: "정상",
  stale: "지연",
  missing: "미연동",
  revised: "정정",
  low_confidence: "신뢰도 낮음",
};

export { toKst } from "@/lib/evidence/source-labels";

export { sourceLabel } from "@/lib/evidence/source-labels";
import { tradeGraphEvidence } from "@/lib/evidence/tradegraph";

/**
 * 환율 현물 — 실제 Provenance 그대로 (ECOS 공식고시 -> 토스 적재분 -> 시연)
 *
 * `currency` 는 거래의 계약통화다. 기본값 USD 는 거래 맥락이 없는 호출부(대시보드 등)용이다.
 */
export async function fxSpotEvidence(currency = "USD"): Promise<EvidenceEntry> {
  const spot = await getSpot(fxPair(currency));
  const p = spot.provenance;
  return {
    id: "FX-SPOT",
    kind: "api",
    source: sourceLabel(p.sourceId),
    sourceId: p.sourceId,
    title: `${spot.pair} 현물환율 ${spot.rate.toLocaleString("en-US")}`,
    summary: "환노출 환산·헤지 시뮬레이션의 기준 환율",
    asOf: toKst(p.asOf),
    quality: QUALITY_LABELS[p.qualityFlag] ?? p.qualityFlag,
    live: isLiveSource(p.sourceId),
    license: p.license,
    finalAuthority: "실거래 환율은 KB 외환거래 시점 고시가 적용",
    // 스니펫은 '어떻게 얻은 값인가'를 설명한다.
    // 호출 경로·테이블명 같은 내부 구조는 근거로서 아무 값도 없고 노출만 된다.
    snippet:
      `${spot.pair} 시세를 조회 시점 그대로 받은 값입니다.\n` +
      `적용 환율 ${spot.rate.toLocaleString("en-US")}` +
      (spot.midRate ? ` · 중간환율 ${spot.midRate.toLocaleString("en-US")}` : ""),
  };
}

/** 일별 시계열 — 시뮬레이션 입력의 커버리지 */
export async function fxSeriesEvidence(currency = "USD"): Promise<EvidenceEntry> {
  const series = await getDailySeries(fxPair(currency));
  return {
    id: "FX-SERIES",
    kind: "api",
    source: sourceLabel(series.provenance.sourceId),
    sourceId: series.provenance.sourceId,
    title: `${currency}/KRW 일별 시계열 ${series.rates.length}건`,
    summary: "부트스트랩 시뮬레이션의 재샘플링 모집단",
    asOf: series.dates.length
      ? `${series.dates[0]} ~ ${series.dates.at(-1)}`
      : "미적재",
    quality:
      QUALITY_LABELS[series.provenance.qualityFlag] ?? series.provenance.qualityFlag,
    live: isLiveSource(series.provenance.sourceId),
    license: series.provenance.license,
    snippet:
      `영업일별 종가를 조회해 일별 시계열로 적재했습니다.\n` +
      `관측 ${series.rates.length}건 · 로그수익률 ${series.logReturns.length}건`,
  };
}

/** 시뮬레이션 — 수식과 입력을 그대로 노출한다 (숫자를 지어내지 않았음의 증거) */
export async function simulationEvidence(currency = "USD"): Promise<EvidenceEntry | null> {
  const pair = fxPair(currency);
  const [spot, series] = await Promise.all([getSpot(pair), getDailySeries(pair)]);
  if (series.logReturns.length < 250 || spot.rate <= 0) return null;

  const sim = simulatePaths(
    {
      spot: spot.rate,
      logReturns: series.logReturns,
      horizonDays: 90,
      nSims: env.quant.nSimulations,
      blockSize: env.quant.blockSize,
      seed: env.quant.seed,
      ewmaLambda: env.quant.ewmaLambda,
    },
    [90],
  );

  return {
    id: "SIM-HEDGE",
    kind: "computation",
    source: "TradeLink 정량모델",
    sourceId: "TRADELINK_QUANT",
    title: `${currency}/KRW 이동블록 부트스트랩 ${sim.nSims.toLocaleString("en-US")}회`,
    summary: "원화 수취 구간(90%)·CVaR·헤지비용 산출",
    asOf: toKst(new Date().toISOString()),
    quality: `관측 ${sim.observations}일 · 난수 시드 고정`,
    live: true,
    // 수식은 근거의 핵심이라 그대로 두되, 변수명은 코드가 아니라
    // 읽어서 검산할 수 있는 이름으로 쓴다.
    formula:
      `만기환율 = 현재환율 × exp( 일별 로그수익률의 합 × 변동성 스케일 )\n` +
      `  일별 로그수익률 — 실측 시계열에서 연속 ${env.quant.blockSize}일 구간을 무작위로 이어붙여 사용\n` +
      "  변동성 스케일 — 최근 변동성(EWMA, λ=0.94) ÷ 전체 표본 변동성\n" +
      "최악 5% 평균(CVaR) = 하위 5% 시나리오의 원화 수취액 평균",
    inputs: {
      "기준 환율": spot.rate,
      "관측 일수": sim.observations,
      "시뮬레이션 횟수": sim.nSims,
      "블록 길이": env.quant.blockSize,
      "예측 구간(일)": 90,
      "연율 변동성(%)": Math.round(sim.volAnnualized * 10000) / 100,
      "변동성 스케일": Math.round(sim.volScale * 10000) / 10000,
      "난수 시드": sim.seed,
    },
    finalAuthority: "실제 헤지 가격·한도는 KB 외환 상담에서 확인",
  };
}

/** 선도환율 — 아직 시연 가정임을 명시한다 */
export async function forwardRateEvidence(currency = "USD"): Promise<EvidenceEntry> {
  const spot = await getSpot(fxPair(currency));
  const forward = spot.rate * (1 - 0.0041);
  return {
    id: "FX-FORWARD",
    kind: "computation",
    source: "TradeLink 정량모델 (시연 가정)",
    sourceId: "FIXTURE",
    // 값이 작은 통화(엔·동)는 소수 2자리로 자르면 0.05 처럼 뭉개진다 — 유효숫자로 쓴다
    title: `${currency}/KRW 90일 선도환율 ${forward.toPrecision(6)}`,
    summary: "헤지 구간의 원화 환산에 사용",
    asOf: toKst(new Date().toISOString()),
    quality:
      currency === "USD"
        ? "시연 가정 — 금리 미연동"
        : `시연 가정 — 금리 미연동. 캐리는 USD 기준값을 ${currency} 에 그대로 적용한 값입니다`,
    live: false,
    formula:
      `정식 산식 — 선도환율 = 현물환율 × (1 + 원화금리 × 일수/365) ÷ (1 + ${currency}금리 × 일수/365)\n` +
      "현재 적용 — 선도환율 = 현물환율 × (1 − 0.41%)   ← 한국은행 ECOS 금리 연동 전 시연 캐리",
    inputs: {
      "현물(S)": spot.rate,
      "적용 캐리": -0.0041,
      "선도(F)": Number(forward.toPrecision(6)),
    },
    finalAuthority: "실제 선물환율은 KB 외환거래 고시가 적용",
  };
}

/** 헤지 4안 — 각 비율이 어떻게 정해졌는지가 근거다 */
export async function hedgeScenarioEvidence(twin: DealTwin): Promise<EvidenceEntry | null> {
  const { analyzeHedge } = await import("@/lib/hedge/analysis");
  const analysis = await analyzeHedge({ twin });
  if (!analysis.available) return null;

  const inputs: Record<string, string | number> = {
    "순노출": Math.round(analysis.exposure.netExposure),
    "자연헤지 상계": Math.round(analysis.exposure.naturalHedge),
    "만기 불일치(일)": Math.round(analysis.exposure.maturityMismatchDays),
  };
  for (const s of analysis.scenarios) {
    inputs[`${s.label} 비율(%)`] = Math.round(s.hedgeRatio * 100);
  }

  return {
    id: "HEDGE-SCENARIOS",
    kind: "computation",
    source: "TradeLink 정량모델",
    sourceId: "TRADELINK_QUANT",
    title: `헤지 4안 (기준안 ${Math.round((analysis.scenarios.find((s) => s.id === "base")?.hedgeRatio ?? 0) * 100)}%)`,
    summary: "각 비율의 선정 기준과 원화 수취 구간",
    asOf: toKst(new Date().toISOString()),
    quality: analysis.scenariosDistinct ? "4안 구분됨" : "일부 비율 동일",
    live: true,
    formula: analysis.scenarios.map((s) => `${s.label} ${Math.round(s.hedgeRatio * 100)}% — ${s.basis}`).join("\n"),
    inputs,
    finalAuthority: "실제 헤지 가격·한도는 KB 외환 상담에서 확인",
  };
}

/**
 * 화면 로드 시 내려보낼 전체 근거.
 *
 * ★ 거래별이다. 국가등급·신용위험지수·관세율은 **이 거래를 판정하는 데 실제로
 *   조회된 행**에서 생성되므로, 거래가 다르면 근거 목록도 다르다.
 */
export async function getEvidenceList(twin: DealTwin): Promise<EvidenceEntry[]> {
  // 시뮬레이션이 포함되므로 짧게 캐시한다.
  // 캐시가 없으면 단건 조회(getEvidenceById)마다 전체가 재계산된다.
  const key = `evidence:list:${twin.identity.dealId}:${twin.governance.updatedAt}`;
  return cached(key, 10_000, () => buildEvidenceList(twin));
}

async function buildEvidenceList(twin: DealTwin): Promise<EvidenceEntry[]> {
  // 환율 근거는 **거래의 계약통화**를 따라간다. 고정하면 엔화 거래의 환율 축이 엔으로
  // 채점되는데 근거 카드에는 달러 시계열이 뜬다 — 이 파일 상단이 경계하는 그 상태다.
  const currency = evidenceCurrency(twin.commercial?.contractAmount?.currency);

  const [spot, series, sim, forward, hedge, reference, graph] = await Promise.all([
    fxSpotEvidence(currency),
    fxSeriesEvidence(currency),
    simulationEvidence(currency),
    forwardRateEvidence(currency),
    hedgeScenarioEvidence(twin).catch(() => null),
    referenceEvidence(twin).catch(() => []),
    // TradeGraph 근거가 없으면 빈 배열이다. 여기서 실패해도 나머지 근거는 살아야 한다 —
    // 지식그래프가 죽었다고 환율 근거까지 사라지면 안 된다.
    tradeGraphEvidence(twin).catch(() => []),
  ]);

  return [
    spot,
    series,
    ...(sim ? [sim] : []),
    forward,
    ...(hedge ? [hedge] : []),
    ...reference,
    ...graph,
  ];
}

export async function getEvidenceById(twin: DealTwin, id: string): Promise<EvidenceEntry | null> {
  const all = await getEvidenceList(twin);
  return all.find((e) => e.id === id) ?? null;
}
