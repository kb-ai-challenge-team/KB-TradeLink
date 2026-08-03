import { NextResponse } from "next/server";

import { getDeal, listDealTwins } from "@/lib/deal/repository";
import { assembleTimeline, type AssembledTimeline } from "@/lib/timeline/assemble";
import { mergeTimelines, type DealTimeline } from "@/lib/timeline/merge";
import { buildExposure } from "@/lib/quant/exposure";
import type { DealTwin } from "@/lib/models/deal-twin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 전 거래 일정 화면이 "최근 50건 중"인지 "전체 중"인지 모르면 몇 건이 빠졌는지
 * 알 수 없다. listDeals() 의 기본 limit 과 반드시 같아야 한다 — 여기서만 50을
 * 바꾸면 화면이 실제로 몇 건을 봤는지 거짓말하게 된다.
 */
const ALL_LIMIT = 50;

/** 생략 사유 한 줄에 이름을 몇 개까지 붙일지. 50건이면 사유가 이름 목록에 파묻힌다. */
const OMISSION_NAME_LIMIT = 3;

interface OmissionGroup {
  reason: string;
  /** 같은 사유로 항목을 만들지 못한 거래 수 */
  dealCount: number;
  /** 그중 앞의 몇 건 (OMISSION_NAME_LIMIT) */
  deals: string[];
}

/** twin 하나로 타임라인을 조립한다. 단일/전체 조회 두 경로가 같은 계산을 쓴다. */
function timelineOf(twin: DealTwin): AssembledTimeline {
  const currency = twin.commercial.contractAmount.currency;
  const exposure =
    (twin.cashflows ?? []).length > 0 ? buildExposure(twin.cashflows, currency) : null;

  return assembleTimeline({
    twin,
    netExposure: exposure ? { amount: exposure.netExposure, currency: exposure.currency } : null,
  });
}

/**
 * 실행 일정.
 *   GET /api/timeline?dealId=TP-...   단일 거래
 *   GET /api/timeline                 전 거래 병합 (수출입 일정 탭)
 *   GET /api/timeline?includePassed=1 전 거래 병합 + 지난 기한 포함 (달력 전용)
 *
 * 기한은 전부 파생값이다 — 근거 날짜가 없는 항목은 만들지 않고 `omitted` 로 알린다
 * (design/01 §2: 근거 없는 값은 화면에 렌더링하지 않는다).
 *
 * D-n 은 서버 기준시각에서 계산한다. 이전 구현은 "내일"·"D-4" 가 문자열 상수라
 * 날짜가 지나면 화면이 거짓말을 했다.
 */
export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const dealId = params.get("dealId");
  /**
   * 지난 기한을 포함할지. **기본은 꺼짐** — 대시보드의 "이번 주 기한"은 할 일 목록이라
   * 지난 항목이 섞이면 안 된다. 켜는 쪽은 수출입 일정 탭의 달력뿐이다: 지난 달로
   * 넘겼을 때 격자가 비어 있으면 "그때는 아무 일도 없었다"로 읽히는데 사실은
   * 서버가 걸러낸 것이다. 달력에서 그 침묵은 거짓말이 된다.
   */
  const includePassed = params.get("includePassed") === "1";

  if (!dealId) {
    // 거래 목록 + 거래마다 getDeal() 이면 51번을 왕복한다. 이 경로는 대시보드 진입과
    // 일정 필터 변경마다 no-store 로 다시 탄다. assembleTimeline 은 twin 만 있으면
    // 되는 순수 함수이므로 한 번에 읽는다.
    const rows = await listDealTwins(ALL_LIMIT);
    const assembled = rows
      // twin 이 비어 있는 행은 조립할 수 없다 (asJson 이 null 을 돌려준 경우)
      .filter((row) => Boolean(row.twin))
      .map((row) => ({
        dealId: row.dealId,
        companyName: row.twin.identity.companyName || row.dealId,
        result: timelineOf(row.twin),
      }));

    const timelines: DealTimeline[] = assembled.map((a) => ({
      dealId: a.dealId,
      companyName: a.companyName,
      items: a.result.items,
    }));
    const items = mergeTimelines(timelines, { includePassed });

    /**
     * 단일 조회가 밝히는 것을 전 거래 조회도 밝힌다.
     *
     * 전 거래가 기본 화면이므로, 여기서 빠뜨리면 "기한이 없다"와 "기한을 만들 근거가
     * 없다"의 차이가 대부분의 경우에 화면에서 사라진다. 다만 그대로 이어붙이면
     * 같은 UCP 600 가정이 50번 반복되므로 사유 단위로 접고 거래에 귀속시킨다.
     */
    const omittedMap = new Map<string, OmissionGroup>();
    for (const a of assembled) {
      for (const o of a.result.omitted) {
        const group = omittedMap.get(o.reason) ?? { reason: o.reason, dealCount: 0, deals: [] };
        group.dealCount += 1;
        // 같은 기업명이 여러 거래를 가질 수 있다 — 같은 이름을 세 번 늘어놓으면
        // 사유는 안 보이고 이름만 보인다
        if (group.deals.length < OMISSION_NAME_LIMIT && !group.deals.includes(a.companyName)) {
          group.deals.push(a.companyName);
        }
        omittedMap.set(o.reason, group);
      }
    }
    const assumptions = [...new Set(assembled.flatMap((a) => a.result.assumptions))];

    // mergeTimelines 는 (includePassed 가 꺼져 있으면) 지난 기한을 뺀다.
    // 몇 건을 뺐는지는 여기서만 알 수 있다 — 켜져 있으면 뺀 것이 없으므로 0 이다.
    const totalItems = assembled.reduce((sum, a) => sum + a.result.items.length, 0);

    return NextResponse.json(
      {
        scope: "all",
        items,
        dealCount: timelines.length,
        // 조용한 잘림은 금지 — 화면이 "최근 50건" 이라고 말할 수 있어야 한다
        truncated: rows.length >= ALL_LIMIT,
        omitted: [...omittedMap.values()].sort((a, b) => b.dealCount - a.dealCount),
        assumptions,
        passedCount: totalItems - items.length,
        // 응답만 보고도 어느 범위를 받은 것인지 알 수 있어야 한다
        includePassed,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  }

  const record = await getDeal(dealId);
  if (!record) return NextResponse.json({ error: "거래를 찾을 수 없습니다." }, { status: 404 });

  const result = timelineOf(record.twin);

  return NextResponse.json({ dealId, ...result }, { headers: { "Cache-Control": "no-store" } });
}
