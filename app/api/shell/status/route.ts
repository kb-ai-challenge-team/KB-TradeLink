import { NextResponse } from "next/server";

import { listDealSummaryRows } from "@/lib/deal/repository";
import { rankAttention } from "@/lib/deal/summary";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 상단바 상태 — 알림 벨과 기준시각.
 *
 * 두 값이 **한 번의 조회**에서 나오는 것이 이 라우트의 존재 이유다.
 * 벨이 주의 목록 API 를, 기준시각이 다른 API 를 각각 읽으면 두 응답 사이의
 * 시차만큼 화면이 어긋난다 — 벨은 3건이라 하는데 눌러서 열린 목록은 1건인
 * 상태가 생기고, 사용자는 어느 쪽이 맞는지 알 수 없다. 같은 rows 한 벌에서
 * 둘 다 계산하면 그 어긋남이 원천적으로 불가능하다.
 *
 * 근거 없는 값은 렌더링하지 않는다: 거래가 하나도 없으면 기준시각이란 것이
 * 존재하지 않는다. 그때 지금 시각을 넣으면 "방금 갱신됨"이라는 거짓말이 되므로
 * asOf 는 빈 문자열로 두고 hasData 로 "표시할 근거가 없음"을 알린다.
 */
export async function GET() {
  const rows = await listDealSummaryRows();

  // rows 는 updated_at DESC 정렬이라 첫 행이 가장 최근이다 (repository.listDealSummaryRows)
  const asOf = rows[0]?.updatedAt ?? "";

  return NextResponse.json(
    { asOf, hasData: rows.length > 0, attention: rankAttention(rows) },
    { headers: { "Cache-Control": "no-store" } },
  );
}
