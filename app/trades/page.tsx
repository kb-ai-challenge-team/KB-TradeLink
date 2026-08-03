import { listDeals } from "@/lib/deal/repository";

import DealList from "./DealList";

export const dynamic = "force-dynamic";

/**
 * 수출입관리 탭 — 거래 목록.
 *
 * 서비스의 진입점은 `/dashboard` 다. 여기는 거래를 고르거나 새로 만드는 곳이다 —
 * 이전에는 `/` 가 곧 워크스페이스였고 거래는 fixture 상수 하나였지만, 이제 거래는
 * DB 의 행이다.
 */
export default async function Home() {
  const deals = await listDeals();
  return <DealList deals={deals} />;
}
