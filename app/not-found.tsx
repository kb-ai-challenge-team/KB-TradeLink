import Link from "next/link";

/**
 * 404 — 없는 주소.
 *
 * 기본값은 영어 "This page could not be found." 이고, 한글 셸 안에서 그 한 줄만
 * 영어로 뜨면 화면이 깨진 것처럼 보인다. 여기 닿는 흔한 경로는 지워졌거나 잘못된
 * 거래 식별자(`/analysis/{dealId}` 의 notFound(), `/deals/{id}` 308 리다이렉트)다.
 *
 * 원인을 지어내지 않는다 — 거래가 지워졌는지 주소가 틀렸는지 서버는 구분하지
 * 못하므로 "이 주소에 해당하는 화면이 없다"까지만 말하고 갈 곳을 준다.
 */
export default function NotFound() {
  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>페이지를 찾을 수 없습니다</h1>
          <p>요청하신 주소에 해당하는 화면이 없습니다.</p>
        </div>
      </div>

      <section className="card">
        <div className="card-pad">
          <p className="signal-empty">
            주소가 잘못되었거나, 삭제된 거래일 수 있습니다. 거래 목록에서 다시 선택해 주세요.
          </p>
          <div className="chip-row" style={{ marginTop: 16, gap: 8 }}>
            <Link className="btn-primary" href="/dashboard">
              대시보드로
            </Link>
            <Link className="btn-secondary" href="/trades">
              거래 목록으로
            </Link>
          </div>
        </div>
      </section>
    </div>
  );
}
