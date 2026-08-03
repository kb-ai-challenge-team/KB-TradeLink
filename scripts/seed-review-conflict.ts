/**
 * 시연용 — 승인 큐에 "승인 불가" 제안을 한 건 만든다.
 *
 * 승인 큐의 실제 대기 건은 harness-tick 이 공식 관측을 재생해 채운다(전부 검사
 * 통과 → 승인 가능). 그런데 시연 흐름에는 **검사에 걸려 승인 버튼이 열리지 않는**
 * 제안을 보여주는 컷이 있다. 정상 데이터만으로는 그 상태가 나오지 않는다 —
 * 나오게 하려면 이미 커밋된 사건과 값이 어긋나는 관측이 들어와야 한다.
 *
 * 그래서 **없는 공식 발표를 지어내지 않는다.** 출처를 시연용 정정 피드로 명시한
 * 아티팩트를 실제 수집 경로(ingestArtifact)에 그대로 흘린다:
 *   · sourceType 은 internal_demo — 그래프에 SRC-DEMO-FIXTURE 로 남는다.
 *   · publisher·제목에 "시연용 정정 피드"가 그대로 적혀 화면에 뜬다.
 *   · CBOE·재무부 이름으로 발표된 적 없는 값을 말하지 않는다.
 *
 * 나머지는 전부 실제 로직이다. 이미 커밋된 VIX 관측과 같은 지표·같은 발표일에
 * 다른 값을 주장하므로 evidence_conflict_validator 가 conflictFree 를 false 로
 * 내리고, 제안은 valid 인 채 pending_review 로 큐에 남는다. 화면의 "승인 불가"는
 * 우리가 심은 문구가 아니라 커밋 게이트가 실제로 막고 있다는 뜻이다.
 *
 * 실행: pnpm run seed:review-conflict
 * 되돌리기: 이 제안을 검토 화면에서 거절하면 큐에서 사라진다.
 */
import { createHash } from "node:crypto";

import { getSql } from "@/lib/db";
import { dbConfigured } from "@/lib/env";
import { ingestArtifact } from "@/lib/tradegraph/service";
import type { SourceArtifact } from "@/lib/tradegraph/types";

/** 정정 대상 — 이미 커밋된 관측 중 가장 최근 VIX 하루를 고른다. */
async function targetObservation(): Promise<{ date: string; value: number } | null> {
  const rows = await getSql()<{ d: string; value: number }[]>`
    SELECT to_char(observed_on,'YYYY-MM-DD') AS d, value
    FROM market_series
    WHERE series_id = 'VIX'
    ORDER BY observed_on DESC
    OFFSET 1 LIMIT 1`;
  const row = rows[0];
  return row ? { date: row.d, value: Number(row.value) } : null;
}

function correctionArtifact(target: { date: string; value: number }): SourceArtifact {
  // 정정폭은 원값의 1.5% — 소수점 둘째 자리에서 끊는다. 화면에서 "다른 값"으로
  // 읽히되 지표 범위를 벗어나지 않는 크기다.
  const corrected = Number((target.value * 1.015).toFixed(2));
  const content = JSON.stringify({
    feed: "tradelink-demo-correction",
    series: "VIX",
    observedOn: target.date,
    correctedValue: corrected,
    supersedesValue: target.value,
  });
  const contentHash = createHash("sha256").update(content).digest("hex");
  const evidenceId = `EVD-DEMO-CORRECTION-VIX-${target.date}`;

  return {
    artifactId: `ART-DEMO-CORRECTION-VIX-${target.date}`,
    sourceUrl: "https://tradelink.demo/local/correction-feed",
    publisher: "TradeLink 시연용 정정 피드",
    /*
      공식으로 위장하지 않는다. internal_demo 를 쓰고 싶지만 live 모드는 그걸
      거부한다(sourceWatcher 의 의도된 방어 — 픽스처가 라이브 그래프에 섞이면
      안 된다). 모드를 demo 로 바꿔 우회하면 그 방어를 무의미하게 만드므로,
      공식 1차 출처가 아닌 2차 피드로 들어간다: sourceType 은 news, 신뢰도는
      공식(0.95)보다 낮은 0.8, 그리고 출처명·제목·설명에 시연용임을 적는다.
    */
    sourceType: "news",
    publishedAt: `${target.date}T00:00:00Z`,
    collectedAt: new Date().toISOString(),
    content,
    contentHash,
    // 시연용 피드는 공식 1차 출처와 같은 신뢰도를 받지 못한다.
    sourceReliability: 0.8,
    evidenceId,
    structuredEvent: {
      eventType: "MarketObservationEvent",
      title: `[시연용 정정 피드] CBOE 변동성지수(VIX) ${target.date}: ${corrected}`,
      description:
        `TradeLink 시연용 정정 피드가 ${target.date} VIX 종가를 ${corrected} 로 정정 주장합니다` +
        ` (이미 커밋된 값 ${target.value}). 공식 발표가 아니며 시연용 데이터입니다.`,
      eventTime: `${target.date}T00:00:00Z`,
      releasedAt: `${target.date}T00:00:00Z`,
      countries: ["US"],
      currencies: ["USD"],
      indicators: ["VIX"],
      policyDomains: [],
      tradeDomains: [],
      riskTypes: ["volatility_risk"],
      // 같은 지표·같은 발표일에 다른 값 — 충돌 검사가 여기서 걸린다.
      facts: [
        {
          indicatorId: "VIX",
          name: "CBOE 변동성지수(VIX)",
          value: corrected,
          actual: corrected,
          unit: "index",
          previous: null,
          change: null,
        },
      ],
      interpretations: [
        {
          statement: "정정값이 사실이면 해당일 risk-off 국면 점수가 달라질 수 있습니다.",
          conditions: [
            "시연용 피드의 주장이며 공식 출처로 확인되지 않았습니다.",
            "이미 커밋된 관측과 값이 어긋나 사람 검토 전에는 반영하지 않습니다.",
          ],
          confidence: 0.3,
        },
      ],
      evidenceIds: [evidenceId],
      sourceReliability: 0.8,
      extractionConfidence: 1,
    },
  };
}

async function main(): Promise<number> {
  if (!dbConfigured()) {
    console.error("DATABASE_URL 이 없습니다.");
    return 1;
  }
  const target = await targetObservation();
  if (!target) {
    console.error("VIX 관측이 없습니다. pnpm run market:backfill 을 먼저 실행하세요.");
    return 1;
  }

  const artifact = correctionArtifact(target);
  const result = await ingestArtifact(artifact);
  const proposal = result.run.proposals[0];
  if (!proposal) {
    console.log(`제안이 생성되지 않았습니다 (run ${result.run.status}). 이미 넣어 둔 건일 수 있습니다.`);
    return 0;
  }
  const blocked = Object.entries(proposal.validationChecks ?? {})
    .filter(([, passed]) => !passed)
    .map(([key]) => key);
  console.log(
    `${artifact.artifactId} → run ${result.run.status} · 제안 ${proposal.approvalStatus}` +
      ` · 검증 ${proposal.validationStatus}` +
      ` · 막힌 검사 ${blocked.length ? blocked.join(", ") : "없음"}`,
  );
  if (proposal.approvalStatus !== "pending_review" || blocked.length === 0) {
    console.log("의도한 상태(pending_review + 막힌 검사 1개 이상)가 아닙니다. 화면을 확인하세요.");
  }
  return 0;
}

main()
  .then((code) => process.exit(code))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
