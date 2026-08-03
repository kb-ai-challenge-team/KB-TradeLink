/**
 * 전 거래 기한 병합 — 수출입 일정 탭이 여러 거래의 TimelineEntry 를 한 줄로 보여줄 때 쓴다.
 *
 * 순수 함수다. 어느 거래의 twin 을 읽어 TimelineEntry[] 를 만들었는지는 이미
 * assembleTimeline() 이 끝낸 일이고, 여기서는 그 결과들을 하나로 겹치기만 한다.
 *
 * 항목마다 dealId·companyName 을 반드시 들고 다닌다: "선적 D-3" 한 줄만 보고는
 * 어느 거래인지 몰라 아무 행동도 못 한다 — 화면에서 눌러 들어갈 곳이 없다.
 */
import type { TimelineEntry } from "./build";

export interface DealTimeline {
  dealId: string;
  companyName: string;
  items: TimelineEntry[];
}

export interface MergedTimelineItem extends TimelineEntry {
  dealId: string;
  companyName: string;
  /** `${dealId}:${itemId}` — itemId 는 거래마다 같은 값("TL-SHIPMENT" 등)이
   *  반복되므로 itemId 그대로는 React key 로 쓰면 거래 간에 충돌한다. */
  key: string;
}

export interface MergeTimelinesOptions {
  /** 지난 기한도 포함할지. 기본은 제외 — 일정 화면은 "할 일"이지 이력이 아니다. */
  includePassed?: boolean;
}

export function mergeTimelines(
  timelines: DealTimeline[],
  options: MergeTimelinesOptions = {},
): MergedTimelineItem[] {
  const includePassed = options.includePassed ?? false;

  const merged = timelines.flatMap((deal) =>
    deal.items
      .filter((item) => includePassed || item.daysRemaining >= 0)
      .map((item): MergedTimelineItem => ({
        ...item,
        dealId: deal.dealId,
        companyName: deal.companyName,
        key: `${deal.dealId}:${item.itemId}`,
      })),
  );

  return merged.sort(
    (a, b) => a.daysRemaining - b.daysRemaining || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
  );
}
