/**
 * 하네스 주기 실행 — 외부 사건을 재계산 트리거로 만든다.
 *
 * 지금까지 TradeGraph 는 "데모 시나리오를 사람이 넣어야만" 신호를 만들었다.
 * 기획서 07장이 요구하는 건 반대다 — 공식 발표를 스스로 감지해 영향 거래를
 * 다시 계산하는 것. 이 스크립트가 그 최소 형태다.
 *
 * 5분 주기 fx-poll.timer 와 같은 패턴으로 systemd 타이머가 부른다.
 *
 * 지키는 것:
 *   · **공식 소스만.** 요약본 11장 "출처 불명 크롤링 정보는 단독으로 모델 피처에
 *     사용하지 않는다". BLS(CPI·실업률), 연준 통화정책 보도자료 RSS,
 *     미국 재무부(수익률곡선), CBOE(VIX) — 모두 기관이 직접 운영하는 출처다.
 *   · **자유 텍스트는 추출 뒤 사람 승인.** FOMC 보도자료는 구조화 필드가 없어
 *     LLM 추출을 거치고, 인용 대조를 통과한 값만 남는다. 추출 신뢰도가
 *     auto-commit 임계값에 닿지 않아 항상 승인 큐로 간다.
 *   · **중복 무시.** contentHash 가 같으면 saveArtifact 가 duplicate 를 돌려주고
 *     하네스는 돌지 않는다. 5분마다 같은 발표를 다시 커밋하지 않는다.
 *   · **사람 승인 유지.** Critical mutation 은 그대로 승인 큐로 간다.
 *     이 스크립트는 게이트를 우회하지 않는다.
 *   · **판정하지 않는다.** 관측을 사실로 기록할 뿐, 방향을 단정하지 않는다.
 *
 * 실행: pnpm run tradegraph:tick
 */
import { createHash } from "node:crypto";

import { getSql } from "@/lib/db";
import { dbConfigured } from "@/lib/env";
import {
  fetchFomcReleases,
  fetchOfficialReleases,
  type FomcRelease,
} from "@/lib/sources/official-releases";
import { withExtractedEvent } from "@/lib/tradegraph/extract-llm";
import { isKnownArtifactHash } from "@/lib/tradegraph/repository";
import { ingestArtifact } from "@/lib/tradegraph/service";
import type { SourceArtifact } from "@/lib/tradegraph/types";

interface Observation {
  seriesId: string;
  date: string;
  value: number;
  previous: number | null;
  publisher: string;
  sourceUrl: string;
  label: string;
}

/**
 * 최신 관측을 읽어 "직전 대비 변화"를 만든다.
 *
 * market:backfill 이 적재한 테이블을 그대로 쓴다 — 이 스크립트가 외부 API 를
 * 직접 부르지 않는 이유는 수집 지점을 한 곳으로 유지하기 위해서다
 * (환율 수집기와 같은 원칙).
 *
 * `days` 는 시리즈당 몇 개의 관측일을 거슬러 올라갈지다. 기본 1 — 타이머가
 * 5분마다 부를 때는 최신 하루만 본다. 타이머가 멈춰 있었거나 새로 적재한
 * 시계열을 뒤늦게 흘려보낼 때는 `--days=N` 으로 밀린 날짜를 같은 경로로
 * 재생한다. 관측일마다 그 날의 직전값을 짝지으므로 변화량은 날짜별로 맞다.
 * 이미 넣은 날은 contentHash 가 같아 source_watcher 가 걸러낸다.
 */
async function latestObservations(days = 1): Promise<Observation[]> {
  const rows = await getSql()<
    { series_id: string; d: string; value: number; source_id: string; rn: number }[]
  >`
    SELECT series_id, to_char(observed_on,'YYYY-MM-DD') AS d, value, source_id,
           row_number() OVER (PARTITION BY series_id ORDER BY observed_on DESC) AS rn
    FROM market_series`;

  const meta: Record<string, { publisher: string; url: string; label: string }> = {
    UST2Y: {
      publisher: "U.S. Department of the Treasury",
      url: "https://home.treasury.gov/resource-center/data-chart-center/interest-rates",
      label: "미국 국채 2년물 금리",
    },
    VIX: {
      publisher: "Cboe Global Markets",
      url: "https://www.cboe.com/tradable_products/vix/",
      label: "CBOE 변동성지수(VIX)",
    },
  };

  const out: Observation[] = [];
  for (const seriesId of new Set(rows.map((row) => row.series_id))) {
    // 관측일 하나마다 "그 날의 직전값"이 필요하므로 요청한 날짜수보다 하나 더 읽는다.
    const series = rows
      .filter((row) => row.series_id === seriesId && Number(row.rn) <= days + 1)
      .sort((left, right) => Number(left.rn) - Number(right.rn));
    if (!meta[seriesId]) continue;
    for (let index = 0; index < Math.min(days, series.length); index += 1) {
      const current = series[index];
      const previous = series[index + 1];
      out.push({
        seriesId,
        date: current.d,
        value: Number(current.value),
        previous: previous ? Number(previous.value) : null,
        publisher: meta[seriesId].publisher,
        sourceUrl: meta[seriesId].url,
        label: meta[seriesId].label,
      });
    }
  }
  // 오래된 관측부터 넣는다. 큐에 쌓이는 순서(queuedAt)가 실제 발표 순서와 같아야
  // 검토 화면에서 위에서 아래로 읽는 순서가 시간 순서가 된다.
  return out.sort((left, right) => left.date.localeCompare(right.date));
}

/**
 * 관측을 아티팩트로 만든다.
 *
 * contentHash 에 시리즈·관측일·값만 넣는다. 수집시각을 넣으면 5분마다
 * 해시가 달라져 같은 발표가 매번 새 사건이 된다.
 */
function toArtifact(observation: Observation): SourceArtifact {
  const change =
    observation.previous === null
      ? null
      : Number((observation.value - observation.previous).toFixed(4));
  const content = JSON.stringify({
    series: observation.seriesId,
    observedOn: observation.date,
    value: observation.value,
    previous: observation.previous,
    change,
  });
  const contentHash = createHash("sha256").update(content).digest("hex");
  const now = new Date().toISOString();

  const evidenceId = `EVD-${observation.seriesId}-${observation.date}`;
  const direction = change === null ? "flat" : change > 0 ? "up" : change < 0 ? "down" : "flat";

  return {
    // 구조화 이벤트를 직접 만든다. 관측값의 의미는 확정적이라 LLM 추출이 필요 없고,
    // 하네스도 자유 텍스트 추출을 (자격증명 없이는) 정당하게 거부한다.
    // 여기서 만드는 건 **사실**뿐이다 — 방향 해석은 조건부 문장으로만 남긴다.
    structuredEvent: {
      eventType: "MarketObservationEvent",  // 온톨로지 v0.2 의 기존 클래스
      title: `${observation.label} ${observation.date}: ${observation.value}`,
      description:
        `${observation.publisher} 공표 ${observation.label} ${observation.value}` +
        (change === null ? "" : ` (직전 대비 ${change > 0 ? "+" : ""}${change})`),
      eventTime: `${observation.date}T00:00:00Z`,
      releasedAt: `${observation.date}T00:00:00Z`,
      countries: ["US"],
      currencies: ["USD"],
      indicators: [observation.seriesId],
      policyDomains: observation.seriesId === "UST2Y" ? ["monetary_policy"] : [],
      tradeDomains: [],
      riskTypes: observation.seriesId === "VIX" ? ["volatility_risk"] : ["rate_risk"],
      facts: [
        {
          indicatorId: observation.seriesId,
          name: observation.label,
          value: observation.value,
          actual: observation.value,
          unit: observation.seriesId === "UST2Y" ? "percent" : "index",
          previous: observation.previous,
          change,
        },
      ],
      // CAUSES 를 쓰지 않는다. 요약본 3장의 관계 원칙대로 조건부로만 서술한다.
      interpretations:
        direction === "flat"
          ? []
          : [
              {
                statement:
                  observation.seriesId === "UST2Y"
                    ? `미국 2년물 금리가 ${direction === "up" ? "상승" : "하락"}해 정책금리 기대의 시장 확인 신호가 변했을 수 있습니다.`
                    : `변동성지수가 ${direction === "up" ? "상승" : "하락"}해 risk-off 국면 점수가 변했을 수 있습니다.`,
                conditions: [
                  "단일 관측이며 방향을 확정하지 않습니다.",
                  "다른 시장 확인 신호와 함께 해석해야 합니다.",
                ],
                confidence: 0.4,
              },
            ],
      evidenceIds: [evidenceId],
      sourceReliability: 0.95,
      // 규칙 기반 결정적 추출이라 추출 자체의 불확실성은 없다.
      extractionConfidence: 1,
    },
    artifactId: `ART-${observation.seriesId}-${observation.date}`,
    sourceUrl: observation.sourceUrl,
    publisher: observation.publisher,
    sourceType: "official",
    publishedAt: `${observation.date}T00:00:00Z`,
    collectedAt: now,
    content,
    contentHash,
    // 공식 1차 출처. 뉴스·집계와 같은 값을 주지 않는다.
    sourceReliability: 0.95,
    evidenceId,
  };
}

/**
 * 공식 발표(BLS)를 아티팩트로. 시장 관측과 달리 **경제지표 발표**라
 * 온톨로지의 EconomicDataRelease 로 매핑한다.
 */
function releaseToArtifact(release: Awaited<ReturnType<typeof fetchOfficialReleases>>[number]): SourceArtifact {
  const change =
    release.previous === null
      ? null
      : Number((release.value - release.previous).toFixed(4));
  const content = JSON.stringify({
    series: release.seriesId,
    period: release.period,
    value: release.value,
    previous: release.previous,
    change,
  });
  const evidenceId = `EVD-${release.seriesId}-${release.period}`;
  return {
    structuredEvent: {
      eventType: "EconomicDataRelease",
      title: `${release.label} ${release.period}: ${release.value}`,
      description:
        `${release.publisher} 공표 ${release.label} ${release.value}` +
        (change === null ? "" : ` (직전 대비 ${change > 0 ? "+" : ""}${change})`) +
        ` — ${release.asOfNote}`,
      eventTime: `${release.asOfDate}T00:00:00Z`,
      releasedAt: `${release.asOfDate}T00:00:00Z`,
      countries: ["US"],
      currencies: ["USD"],
      indicators: [release.seriesId],
      policyDomains: ["monetary_policy"],
      tradeDomains: [],
      riskTypes: ["rate_risk"],
      facts: [
        {
          indicatorId: release.seriesId,
          name: release.label,
          value: release.value,
          actual: release.value,
          previous: release.previous,
          change,
          period: release.period,
        },
      ],
      // 시장 예상치(consensus)를 못 구하므로 서프라이즈를 계산하지 않는다.
      // 없는 값을 만들면 그 위에 쌓는 모든 해석이 거짓이 된다.
      interpretations:
        change === null
          ? []
          : [
              {
                statement:
                  `${release.label}가 직전 대비 ${change > 0 ? "상승" : "하락"}했습니다.`,
                conditions: [
                  "시장 예상치를 확보하지 못해 표준화 서프라이즈를 계산하지 않았습니다.",
                  "발표시각이 아니라 관측 월 말일을 기준으로 기록했습니다.",
                ],
                confidence: 0.35,
              },
            ],
      evidenceIds: [evidenceId],
      sourceReliability: 0.95,
      extractionConfidence: 1,
    },
    artifactId: `ART-${release.seriesId}-${release.period}`,
    sourceUrl: release.sourceUrl,
    publisher: release.publisher,
    sourceType: "official",
    publishedAt: `${release.asOfDate}T00:00:00Z`,
    collectedAt: new Date().toISOString(),
    content,
    contentHash: createHash("sha256").update(content).digest("hex"),
    sourceReliability: 0.95,
    evidenceId,
  };
}

/**
 * FOMC 보도자료는 구조화 필드가 없는 자유 텍스트다. structuredEvent 를 붙이지 않고
 * 넘겨서 withExtractedEvent 가 추출하게 한다 — 인용 대조를 통과한 값만 남는다.
 *
 * contentHash 는 제목이 아니라 **본문** 기준이다. 제목으로 잡으면 같은 제목의
 * 다른 성명(FOMC statement 는 매번 제목이 같다)이 중복으로 걸러진다.
 */
function fomcToArtifact(release: FomcRelease): SourceArtifact {
  const contentHash = createHash("sha256").update(release.body).digest("hex");
  const slug = contentHash.slice(0, 12);
  return {
    artifactId: `ART-FOMC-${slug}`,
    sourceUrl: release.sourceUrl,
    publisher: release.publisher,
    sourceType: "official",
    publishedAt: release.publishedAt,
    collectedAt: new Date().toISOString(),
    content: release.body,
    contentHash,
    sourceReliability: 0.95,
    evidenceId: `EVD-FOMC-${slug}`,
  };
}

/** `--days=N` — 시장 관측을 몇 개 관측일까지 거슬러 재생할지. 기본 1(최신 하루). */
function requestedDays(argv: string[]): number {
  const flag = argv.find((value) => value.startsWith("--days="));
  if (!flag) return 1;
  const parsed = Number(flag.slice("--days=".length));
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`--days 는 1 이상의 정수여야 합니다: ${flag}`);
  }
  return Math.min(parsed, 30);
}

async function main(): Promise<number> {
  if (!dbConfigured()) {
    console.error("DATABASE_URL 이 없습니다.");
    return 1;
  }
  const days = requestedDays(process.argv.slice(2));
  if (days > 1) console.log(`시장 관측 재생: 시리즈당 최근 ${days}개 관측일`);

  // ① 공식 발표 실감시 — 기관 API 를 직접 호출한다.
  const releases = await fetchOfficialReleases();
  console.log(`공식 발표 ${releases.length}건 조회 (BLS Public API v1)`);
  for (const release of releases) {
    try {
      const result = await ingestArtifact(releaseToArtifact(release));
      console.log(
        `  · ${release.label} ${release.period} = ${release.value} → run ${result.run.status}`,
      );
    } catch (error) {
      console.log(
        `  ✗ ${release.label} 실패 — ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  // ①-b FOMC 통화정책 보도자료 — 자유 텍스트 경로
  const fomc = await fetchFomcReleases();
  console.log(`FOMC 보도자료 ${fomc.length}건 조회 (연준 공식 RSS)`);
  let fomcSkipped = 0;
  for (const release of fomc) {
    try {
      const candidate = fomcToArtifact(release);
      // 이미 본 본문이면 LLM 을 부르지 않는다. 추출 뒤에 걸러내면 30분마다 같은
      // 보도자료를 다시 추출하게 되고, 실제로 rate limit 에 걸렸다.
      if (await isKnownArtifactHash(candidate.contentHash)) {
        fomcSkipped += 1;
        continue;
      }
      const { artifact, droppedFacts } = await withExtractedEvent(candidate);
      const result = await ingestArtifact(artifact);
      console.log(
        `  · ${release.title.slice(0, 52)} → run ${result.run.status}` +
          (droppedFacts > 0 ? ` · 인용 대조 실패로 폐기 ${droppedFacts}건` : ""),
      );
    } catch (error) {
      console.log(
        `  ✗ FOMC 실패 — ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  if (fomcSkipped > 0) {
    console.log(`  (이미 수집한 본문 ${fomcSkipped}건은 추출을 건너뜀)`);
  }

  // ② 시장 관측 — market:backfill 이 적재한 시계열의 최신값
  //    (--days=N 이면 밀린 관측일 N개를 오래된 것부터 같은 경로로 재생한다)
  const observations = await latestObservations(days);
  if (observations.length === 0) {
    console.log("관측이 없습니다. pnpm run market:backfill 을 먼저 실행하세요.");
    return 0;
  }

  let ingested = 0;
  let skipped = 0;
  for (const observation of observations) {
    const artifact = toArtifact(observation);
    try {
      const result = await ingestArtifact(artifact);
      // 커밋이 없으면(중복 해시·보류·승인 대기) 조용히 지나간다 — 정상 경로다.
      if (!result.analysis) {
        skipped += 1;
        continue;
      }
      ingested += 1;
      console.log(
        `  ✓ ${observation.label} ${observation.date} = ${observation.value}` +
          ` → run ${result.run.status}` +
          ` · 영향 거래 ${result.dealRefresh.recomputedDeals}/${result.dealRefresh.eligibleDeals}건 재계산`,
      );
    } catch (error) {
      // 한 시리즈가 실패해도 나머지는 진행한다. 실패는 감추지 않는다.
      console.log(
        `  ✗ ${observation.label} 실패 — ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  console.log(`\n신규 ${ingested}건 · 중복·미커밋 ${skipped}건`);
  return 0;
}

main()
  .then((code) => process.exit(code))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
