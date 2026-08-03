import { SignalDigest } from "../components/SignalDigest";
import { listDeals } from "@/lib/deal/repository";

// 신호는 조회 시점의 값이다. 빌드 타임에 굳으면 화면이 옛 목록을 말한다.
export const dynamic = "force-dynamic";

/**
 * 시장 신호.
 *
 * 이 화면은 **관측**이지 예측이 아니다. 신호 목록은 공식 발표가 검증을 통과한
 * 것만 올라온다. 그래서 부제에서 그 성격을 먼저 밝힌다.
 *
 * 환율 차트는 여기 없다 — 대시보드가 같은 FxChart 로 이미 답한다. 한 숫자를 두
 * 화면이 각자 그리면 새로고침 시점이 어긋나 서로 다른 값을 말하게 된다.
 *
 * 신호 목록은 대시보드와 같은 SignalDigest 를 쓴다. 거래 단위의 6구획 카드
 * (사실·해석·위험 구간·조기경보·영향·권고)는 SignalFeed 의 몫이고, 그건 어느
 * 거래인지 아는 화면에서만 뜻이 있다 — 여기서는 "어느 거래로 가서 볼 것인가"까지만
 * 답한다.
 */
export default async function MarketPage() {
  const deals = await listDeals();

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>시장 신호</h1>
          <p>
            거래 판단의 배경이 되는 관측값입니다. 시장의 방향을 예측하지 않으며, 공식 발표가
            검증을 통과한 신호만 목록에 올립니다.
          </p>
        </div>
      </div>

      <SignalDigest deals={deals} />
    </div>
  );
}
