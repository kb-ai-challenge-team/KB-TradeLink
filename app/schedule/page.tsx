import { listDeals } from "@/lib/deal/repository";

import { ScheduleBoard } from "./ScheduleBoard";

// 기한은 기준시각에 따라 달라진다. 빌드 타임에 굳으면 화면이 지난 D-n 을 말한다.
export const dynamic = "force-dynamic";

/**
 * 수출입 일정.
 *
 * 옛 워크스페이스의 "실행 일정"은 거래 하나만 볼 수 있었다. 실무에서는 거래가
 * 여럿이고 "이번 주에 무엇이 터지는가"가 먼저이므로 기본값을 전 거래로 두고
 * 거래 필터로 좁힌다 — 거래를 고르면 준비도·담당자·인계 패키지가 돌아온다.
 *
 * 목록 자체는 클라이언트에서 /api/timeline 을 읽는다. D-n 은 서버 렌더 시각이
 * 아니라 보는 시각 기준이어야 하고, 필터를 바꿀 때마다 페이지를 통째로 다시
 * 받을 이유가 없기 때문이다.
 */
export default async function SchedulePage() {
  const deals = await listDeals();
  return (
    <ScheduleBoard
      deals={deals.map((deal) => ({
        dealId: deal.dealId,
        companyName: deal.companyName || deal.dealId,
      }))}
    />
  );
}
