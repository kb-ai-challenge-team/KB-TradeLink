"use client";

import Link from "next/link";
import { useEffect } from "react";

/**
 * 서버 오류 — 화면 단위 폴백.
 *
 * /dashboard · /trades · /schedule · /analysis/[dealId] 는 force-dynamic 이고
 * 요청마다 원격 DB 를 읽는다. 연결이 한 번 흔들리면 기본값인 영어
 * "Application error: a server-side exception has occurred" 가 한글 셸 안에 뜬다.
 *
 * 무엇이 왜 실패했는지 지어내지 않는다. 클라이언트가 아는 것은 "불러오지 못했다"와
 * (있다면) Next 가 붙인 digest 뿐이다. 원인을 추측해 적으면 그 자체가 근거 없는 값이다.
 */
export default function Error({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    // 서버 로그와 화면을 잇는 유일한 끈이 digest 다 — 콘솔에는 남겨 둔다
    console.error(error);
  }, [error]);

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>화면을 불러오지 못했습니다</h1>
          <p>데이터를 읽는 중 오류가 발생했습니다.</p>
        </div>
      </div>

      <section className="card">
        <div className="card-pad">
          <p className="signal-empty">
            일시적인 문제일 수 있습니다. 다시 시도해도 같은 화면이 나오면 잠시 후 다시 열어
            주세요. 표시하지 못한 값은 비워 둔 것이 아니라 아직 읽지 못한 것입니다.
          </p>
          <div className="chip-row" style={{ marginTop: 16, gap: 8 }}>
            <button className="btn-primary" onClick={reset}>
              다시 시도
            </button>
            <Link className="btn-secondary" href="/dashboard">
              대시보드로
            </Link>
            <Link className="btn-secondary" href="/trades">
              거래 목록으로
            </Link>
          </div>
          {error.digest ? (
            <p className="foot-note" style={{ marginTop: 12 }}>
              오류 참조 코드 {error.digest}
            </p>
          ) : null}
        </div>
      </section>
    </div>
  );
}
