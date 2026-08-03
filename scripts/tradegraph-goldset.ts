/**
 * 지식그래프 Ablation — "그래프가 사건의 영향을 설명하는가"를 처음으로 측정한다.
 *
 * 예측 정확도를 재는 것과 이 서비스의 주장을 재는 것은 다르다. 주장은
 * **"새로운 사건이 내 거래 위험분포를 어떻게 바꿨는지 설명한다"** 이고,
 * 그 주장을 뒷받침하려면 그래프 계층 자체를 재야 한다.
 *
 * 측정 대상:
 *   Base Graph v0.2 의 사건 중 USD/KRW 시계열 구간 안에 있는 것을 **사건 원점**으로
 *   잡고, 각 원점에서 그래프가 만들어내는 신호가 사후 실현값을 설명하는지 본다.
 *
 * 두 가지를 잰다.
 *
 *  A. 변동성 급등 탐지 (AUROC)
 *     그래프가 "이 사건 뒤 변동성이 커질 것"이라고 말한 정도와, 실제로 커졌는지의
 *     판별력. 방향 예측이 아니라 **위험 확대 조기경보**가 요약본 3장이 재정의한
 *     목표이므로 이게 핵심 지표다.
 *
 *  B. 유사사건 분포 vs 무조건부 분포 (Pinball)
 *     같은 원점에서 유사사건 기반 분포가 전체 이력 기반 분포보다 나은가.
 *     이게 그래프의 직접적인 기여분이다.
 *
 * 지키는 것:
 *   · 각 원점에서 **그 시점 이전 사건만** 유사사례로 쓴다 (findHistoricalAnalogs 가
 *     시간 제약을 갖지만, 여기서도 원점 이후 사건을 후보에서 뺀다).
 *   · 표본이 적으면 점수를 만들지 않고 적다고 쓴다. 28건은 작은 표본이다.
 *
 * 실행: pnpm run tradegraph:goldset
 */
import { getSql } from "@/lib/db";
import {
  writeVerificationArtifact,
  type VerificationClaim,
  type VerificationMetricRow,
} from "@/lib/tradegraph/verification";
import { dbConfigured, env } from "@/lib/env";
import { getDailySeries } from "@/lib/sources/fx";
import { quantileSorted, sampleStdev } from "@/lib/quant/simulate";
import { assessNovelty, findHistoricalAnalogs } from "@/lib/tradegraph/analog";
import { loadBaseGraph } from "@/lib/tradegraph/base-loader";
import { graphState } from "@/lib/tradegraph/repository";
import type { DomainEvent } from "@/lib/tradegraph/types";

const POST_WINDOW = 10; // 사후 실현변동성 측정 구간(영업일)
const PRE_WINDOW = 60; // 사건 직전 변동성 기준선

type Point = { date: string; rate: number };

function logReturns(points: Point[]): number[] {
  return points
    .slice(1)
    .map((point, index) => Math.log(point.rate / points[index].rate))
    .filter(Number.isFinite);
}

/** 사건일 이후 첫 거래일의 인덱스. 없으면 -1. */
function originIndex(points: Point[], eventDate: string): number {
  return points.findIndex((point) => point.date >= eventDate);
}

/**
 * AUROC — 순위 기반이라 점수의 스케일에 영향받지 않는다.
 * 양성(급등)과 음성 쌍을 모두 비교해 점수가 큰 쪽이 양성인 비율.
 */
function auroc(scores: number[], labels: number[]): number | null {
  const positives = scores.filter((_, index) => labels[index] === 1);
  const negatives = scores.filter((_, index) => labels[index] === 0);
  if (positives.length < 3 || negatives.length < 3) return null;
  let wins = 0;
  for (const p of positives) {
    for (const n of negatives) wins += p > n ? 1 : p === n ? 0.5 : 0;
  }
  return wins / (positives.length * negatives.length);
}

function pinball(actual: number, predicted: number, q: number): number {
  const error = actual - predicted;
  return Math.max(q * error, (q - 1) * error);
}

async function main(): Promise<number> {
  if (!dbConfigured()) {
    console.error("DATABASE_URL 이 없습니다.");
    return 1;
  }

  const series = await getDailySeries();
  const points: Point[] = series.dates.map((date, index) => ({
    date,
    rate: series.rates[index],
  }));
  const first = points[0]?.date ?? "";
  const last = points.at(-1)?.date ?? "";

  const base = await loadBaseGraph();
  const state = await graphState();
  const events = [...state.events.values()]
    .filter((event): event is DomainEvent => Boolean(event.eventTime))
    .filter((event) => {
      const date = event.eventTime.slice(0, 10);
      return date >= first && date <= last && (event.currencies ?? []).includes("USD");
    })
    .sort((a, b) => a.eventTime.localeCompare(b.eventTime));

  console.log(`\n▸ Gold set`);
  console.log(`  Base Graph  v${base.version} (${env.tradeGraph.baseGraphPath})`);
  console.log(`  환율 구간   ${first} ~ ${last} (${points.length}행)`);
  console.log(`  사건 원점   ${events.length}건 (USD 관련, 구간 내)`);

  interface Row {
    event: DomainEvent;
    postVol: number;
    preVol: number;
    volRatio: number;
    analogScore: number | null;
    analogQuantiles: { p10: number; p50: number; p90: number } | null;
    actualReturn: number;
  }
  const rows: Row[] = [];

  for (const event of events) {
    const date = event.eventTime.slice(0, 10);
    const index = originIndex(points, date);
    if (index < PRE_WINDOW || index + POST_WINDOW >= points.length) continue;

    const pre = points.slice(index - PRE_WINDOW, index + 1);
    const post = points.slice(index, index + POST_WINDOW + 1);
    const preVol = sampleStdev(logReturns(pre));
    const postVol = sampleStdev(logReturns(post));
    const actualReturn = Math.log(post.at(-1)!.rate / post[0].rate);

    // ── 그래프 신호 ──────────────────────────────────────────────────────
    // 원점 이후 사건을 후보에서 빼기 위해 그 시점까지의 이벤트만 남긴 상태로 조회한다.
    let analogScore: number | null = null;
    let analogQuantiles: Row["analogQuantiles"] = null;
    try {
      const analogs = (await findHistoricalAnalogs(event)).filter(
        (analog) => (analog.eventTime ?? "").slice(0, 10) < date,
      );
      if (analogs.length > 0) {
        const novelty = assessNovelty(event, analogs);
        // 유사사건들의 사후 실현변동성 분포로 "이 사건 뒤 변동성" 을 추정한다.
        const analogVols: number[] = [];
        const analogReturns: number[] = [];
        for (const analog of analogs.slice(0, 5)) {
          const aIndex = originIndex(points, (analog.eventTime ?? "").slice(0, 10));
          if (aIndex < 1 || aIndex + POST_WINDOW >= points.length) continue;
          const aPost = points.slice(aIndex, aIndex + POST_WINDOW + 1);
          analogVols.push(sampleStdev(logReturns(aPost)));
          analogReturns.push(Math.log(aPost.at(-1)!.rate / aPost[0].rate));
        }
        if (analogVols.length >= 2) {
          const mean = analogVols.reduce((a, b) => a + b, 0) / analogVols.length;
          // 신규성이 높으면 그래프가 스스로 확신을 낮춘다 — 점수에 반영한다.
          const confidence = 1 - (novelty.status === "novel" ? 0.5 : novelty.status === "partially_covered" ? 0.2 : 0);
          analogScore = (mean / Math.max(preVol, 1e-9)) * confidence;
        }
        if (analogReturns.length >= 3) {
          const sorted = [...analogReturns].sort((a, b) => a - b);
          analogQuantiles = {
            p10: quantileSorted(sorted, 0.1),
            p50: quantileSorted(sorted, 0.5),
            p90: quantileSorted(sorted, 0.9),
          };
        }
      }
    } catch {
      // 유사사건 조회 실패는 그 원점을 제외할 뿐 전체를 죽이지 않는다.
    }

    rows.push({
      event,
      postVol,
      preVol,
      volRatio: postVol / Math.max(preVol, 1e-9),
      analogScore,
      analogQuantiles,
      actualReturn,
    });
  }

  console.log(`  측정 가능   ${rows.length}건 (사전 ${PRE_WINDOW}일·사후 ${POST_WINDOW}일 확보)`);
  const scored = rows.filter((row) => row.analogScore !== null);
  console.log(`  그래프 신호 ${scored.length}건 (유사사건 2건 이상 확보)`);

  if (rows.length < 8) {
    console.error(
      "\n✗ 표본이 8건 미만이라 판별력을 측정하지 않습니다. 점수를 만들어내지 않습니다.\n",
    );
    return 1;
  }

  // ── A. 변동성 급등 탐지 ────────────────────────────────────────────────
  // 급등 기준은 사건 전 대비 사후 변동성 배수의 중앙값. 절대 임계치를 임의로
  // 정하지 않고 표본 안에서 정의한다.
  const ratios = rows.map((row) => row.volRatio).sort((a, b) => a - b);
  const threshold = quantileSorted(ratios, 0.5);
  const labels = scored.map((row) => (row.volRatio > threshold ? 1 : 0));
  const graphAuroc = auroc(
    scored.map((row) => row.analogScore as number),
    labels,
  );
  // 대조군: 사건 직전 변동성만 보고 예측 (그래프 없음)
  const baselineAuroc = auroc(
    scored.map((row) => row.preVol),
    labels,
  );

  console.log(`\n▸ A. 변동성 급등 탐지 (급등 기준: 사후/사전 변동성 배수 > ${threshold.toFixed(2)})`);
  console.log(`  양성 ${labels.filter((l) => l === 1).length}건 · 음성 ${labels.filter((l) => l === 0).length}건`);
  console.log(
    `  그래프(유사사건+신규성) AUROC   ${graphAuroc === null ? "표본 부족" : graphAuroc.toFixed(3)}`,
  );
  console.log(
    `  대조군(직전 변동성만)   AUROC   ${baselineAuroc === null ? "표본 부족" : baselineAuroc.toFixed(3)}`,
  );
  // ★ AUROC 가 0.5 **미만**이면 그 신호는 반대 방향으로 판별력이 있다는 뜻이다.
  //   부호를 뒤집은 값이 진짜 대조군 성능이다. 이걸 안 보면 약한 대조군을 세워두고
  //   "그래프가 이겼다"고 말하게 된다.
  const baselineFair =
    baselineAuroc === null ? null : Math.max(baselineAuroc, 1 - baselineAuroc);
  if (baselineFair !== null && baselineAuroc !== null && baselineAuroc < 0.5) {
    console.log(
      `  ↳ 대조군은 방향이 반대일 뿐 판별력이 있습니다. 부호를 뒤집으면 ${baselineFair.toFixed(3)} 입니다` +
        " (사건 전 변동성이 낮을수록 사후 급등 — 평균회귀).",
    );
  }
  if (graphAuroc !== null) {
    console.log(
      graphAuroc <= 0.6
        ? "  → 무작위와 구분되지 않습니다. 그래프의 조기경보 기여를 주장할 수 없습니다."
        : baselineFair !== null && graphAuroc <= baselineFair
          ? "  → 무작위보다는 낫지만 **공정한 대조군을 이기지 못했습니다.** 기여를 주장할 수 없습니다."
          : "  → 판별력이 있고 공정한 대조군도 앞섭니다.",
    );
  }

  // ── B. 유사사건 분포 vs 무조건부 분포 ──────────────────────────────────
  const withQuantiles = rows.filter((row) => row.analogQuantiles !== null);
  // 아티팩트에 실으려면 else 블록 밖에서도 보여야 한다. 못 재면 null 로 남긴다.
  let sectionB: {
    graphLoss: number;
    uncondLoss: number;
    graphCover: number;
    uncondCover: number;
    gain: number;
  } | null = null;
  console.log(`\n▸ B. 유사사건 분포 vs 무조건부 분포 (${withQuantiles.length}건)`);
  if (withQuantiles.length < 8) {
    console.log("  표본 8건 미만 — 비교하지 않습니다.");
  } else {
    // 무조건부: 전체 구간의 10영업일 수익률 분포
    const allWindows: number[] = [];
    for (let i = 0; i + POST_WINDOW < points.length; i += 1) {
      allWindows.push(Math.log(points[i + POST_WINDOW].rate / points[i].rate));
    }
    allWindows.sort((a, b) => a - b);
    const uncond = {
      p10: quantileSorted(allWindows, 0.1),
      p50: quantileSorted(allWindows, 0.5),
      p90: quantileSorted(allWindows, 0.9),
    };

    const score = (q: { p10: number; p50: number; p90: number }, actual: number) =>
      (pinball(actual, q.p10, 0.1) + pinball(actual, q.p50, 0.5) + pinball(actual, q.p90, 0.9)) / 3;

    const graphLoss =
      withQuantiles.reduce((sum, row) => sum + score(row.analogQuantiles!, row.actualReturn), 0) /
      withQuantiles.length;
    const uncondLoss =
      withQuantiles.reduce((sum, row) => sum + score(uncond, row.actualReturn), 0) /
      withQuantiles.length;
    const cover = (q: { p10: number; p90: number }, actual: number) =>
      actual >= q.p10 && actual <= q.p90 ? 1 : 0;
    const graphCover =
      withQuantiles.reduce((sum, row) => sum + cover(row.analogQuantiles!, row.actualReturn), 0) /
      withQuantiles.length;
    const uncondCover =
      withQuantiles.reduce((sum, row) => sum + cover(uncond, row.actualReturn), 0) /
      withQuantiles.length;

    console.log(`  유사사건 분포   Pinball ${graphLoss.toFixed(5)} · Coverage ${graphCover.toFixed(2)}`);
    console.log(`  무조건부 분포   Pinball ${uncondLoss.toFixed(5)} · Coverage ${uncondCover.toFixed(2)}`);
    const gain = ((uncondLoss - graphLoss) / uncondLoss) * 100;
    console.log(
      `  → 그래프 조건화 ${gain >= 0 ? "개선" : "악화"} ${Math.abs(gain).toFixed(1)}%` +
        ` (표본 ${withQuantiles.length}건 — 유의성을 주장하기엔 작습니다)`,
    );
    sectionB = { graphLoss, uncondLoss, graphCover, uncondCover, gain };
  }

  const limits = [
    // 화면에 그대로 나가는 문장이라 마크다운 강조를 쓰지 않는다.
    `원점 ${rows.length}건 규모에서는 어떤 결론도 신뢰구간이 넓습니다. 이 측정의 목적은 ` +
      "결론을 내는 게 아니라 측정 경로를 만드는 것입니다.",
    "B 항목은 짝지은 유의성 검정을 하지 않았습니다. 개선/악화 폭만 보고 우위를 주장하지 않습니다.",
  ];
  console.log(`\n  한계: ${limits[0]}\n`);

  /** A 항목 판정 — 콘솔에 찍은 것과 같은 규칙을 그대로 쓴다. */
  const earlyWarning: VerificationClaim = (() => {
    const question = "그래프(유사사건+신규성)가 변동성 급등의 조기경보가 되는가?";
    if (graphAuroc === null) {
      return {
        id: "analog-early-warning",
        question,
        verdict: "undetermined" as const,
        detail: "표본 부족으로 AUROC 를 계산하지 못했습니다.",
        appliedAs: "조기경보 기여를 주장하지 않습니다.",
      };
    }
    const beatsRandom = graphAuroc > 0.6;
    const beatsFair = baselineFair !== null && graphAuroc > baselineFair;
    const detail =
      `그래프 AUROC ${graphAuroc.toFixed(3)} · 공정 대조군 ` +
      `${baselineFair === null ? "—" : baselineFair.toFixed(3)}` +
      (baselineFair !== null && baselineAuroc !== null && baselineAuroc < 0.5
        ? ` (대조군 원값 ${baselineAuroc.toFixed(3)} 의 부호를 뒤집은 값)`
        : "");
    return {
      id: "analog-early-warning",
      question,
      verdict: beatsRandom && beatsFair ? ("supported" as const) : ("undetermined" as const),
      detail:
        detail +
        (beatsRandom && beatsFair
          ? " · 무작위와 공정 대조군을 모두 앞섭니다."
          : beatsRandom
            ? " · 무작위보다는 낫지만 공정 대조군을 이기지 못했습니다."
            : " · 무작위와 구분되지 않습니다."),
      appliedAs:
        beatsRandom && beatsFair
          ? "조기경보 신호로 쓸 근거가 됩니다."
          : "조기경보 기여를 주장하지 않습니다. 구간 확대·보류 판정 용도로만 남겨둡니다.",
    };
  })();

  /** B 항목 판정 — 분포 기여. 이 결과가 앙상블 가중치 0 의 근거다. */
  const distributionClaim: VerificationClaim = sectionB
    ? {
        id: "analog-distribution",
        question: "유사사건 조건부 분포가 무조건부 분포보다 나은가?",
        verdict: sectionB.gain < 0 ? "refuted" : "undetermined",
        detail:
          `유사사건 Pinball ${sectionB.graphLoss.toFixed(5)} / Coverage ${sectionB.graphCover.toFixed(2)} · ` +
          `무조건부 Pinball ${sectionB.uncondLoss.toFixed(5)} / Coverage ${sectionB.uncondCover.toFixed(2)} · ` +
          `${sectionB.gain >= 0 ? "개선" : "악화"} ${Math.abs(sectionB.gain).toFixed(1)}%`,
        appliedAs:
          sectionB.gain < 0
            ? "앙상블 분포 가중치 0 (normalizeWeights). 계산은 남기되 분포에 기여시키지 않습니다."
            : "가중치를 올리려면 짝지은 유의성 검정이 먼저 필요합니다.",
      }
    : {
        id: "analog-distribution",
        question: "유사사건 조건부 분포가 무조건부 분포보다 나은가?",
        verdict: "undetermined",
        detail: `표본 ${withQuantiles.length}건 — 8건 미만이라 비교하지 않았습니다.`,
        appliedAs: "앙상블 분포 가중치 0 을 유지합니다.",
      };

  const metrics: VerificationMetricRow[] = [
    {
      label: "A. 그래프(유사사건+신규성) AUROC",
      origins: scored.length,
      pinball: null,
      crps: null,
      coverage: graphAuroc,
      mae: null,
    },
    {
      label: "A. 공정 대조군(직전 변동성) AUROC",
      origins: scored.length,
      pinball: null,
      crps: null,
      coverage: baselineFair,
      mae: null,
    },
  ];
  if (sectionB) {
    metrics.push(
      {
        label: "B. 유사사건 조건부 분포",
        origins: withQuantiles.length,
        pinball: sectionB.graphLoss,
        crps: null,
        coverage: sectionB.graphCover,
        mae: null,
      },
      {
        label: "B. 무조건부 분포",
        origins: withQuantiles.length,
        pinball: sectionB.uncondLoss,
        crps: null,
        coverage: sectionB.uncondCover,
        mae: null,
      },
    );
  }

  const artifactPath = await writeVerificationArtifact({
    kind: "goldset",
    title: "지식그래프 Ablation — 그래프가 사건의 영향을 설명하는가",
    generatedAt: new Date().toISOString(),
    inputs: [
      // ★ 어느 그래프를 잰 것인지 없으면 결과를 귀속시킬 수 없다. v0.2 와 v0.3 은
      //   표본이 5배 차이나고 결론도 뒤집힌다 — 버전 없는 측정치는 무의미하다.
      { label: "Base Graph", value: `v${base.version} (${env.tradeGraph.baseGraphPath})` },
      { label: "사건 원점", value: `${rows.length}건 (사전 ${PRE_WINDOW}일·사후 ${POST_WINDOW}일 확보)` },
      { label: "그래프 신호 확보", value: `${scored.length}건 (유사사건 2건 이상)` },
      { label: "급등 기준", value: `사후/사전 변동성 배수 > ${threshold.toFixed(2)} (표본 중앙값)` },
    ],
    metrics,
    comparisons: [],
    claims: [earlyWarning, distributionClaim],
    limits,
  });
  console.log(`  아티팩트 기록  ${artifactPath}\n`);
  await getSql().end();
  return 0;
}

main()
  .then((code) => process.exit(code))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
