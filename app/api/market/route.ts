import { getMarketSnapshot } from "@/lib/sources/market";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 공개 시장데이터 스냅샷.
 *
 * `?refresh=1` 은 캐시를 건너뛴다 — 화면의 수동 새로고침 버튼이 쓴다.
 * 응답 헤더에 출처 모드와 공표 기준일을 실어, 브라우저 네트워크 탭만 봐도
 * 지금 화면의 환율이 공식값인지 폴백인지 판별할 수 있게 한다.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const snapshot = await getMarketSnapshot(url.searchParams.get("refresh") === "1");

  return Response.json(snapshot, {
    headers: {
      "Cache-Control": "no-store",
      "X-Data-Mode": snapshot.mode,
      "X-FX-Source": snapshot.fx.provenance.sourceId,
      "X-FX-As-Of": snapshot.fx.asOf,
    },
  });
}
