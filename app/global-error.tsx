"use client";

import "./globals.css";

/**
 * 루트 레이아웃 자체가 실패했을 때의 최후 폴백.
 *
 * app/error.tsx 는 레이아웃 **안쪽**에서 그려지므로, 레이아웃이 던지면
 * (generateMetadata 가 headers() 를 읽는다) 그 화면은 뜨지 않고 Next 의 영어
 * 기본 화면이 나온다. 여기서는 셸이 없다고 가정하고 html·body 를 직접 그린다.
 *
 * 여기까지 왔다는 것은 앱 골격이 서지 않았다는 뜻이다. 아무 수치도 말하지 않는다.
 */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="ko">
      <body>
        <div className="app-shell">
          <main id="main-content">
            <div className="stack">
              <div className="page-head">
                <div>
                  <h1>서비스를 불러오지 못했습니다</h1>
                  <p>화면을 구성하는 중 오류가 발생했습니다.</p>
                </div>
              </div>
              <section className="card">
                <div className="card-pad">
                  <p className="signal-empty">
                    잠시 후 다시 시도해 주세요. 데이터가 없는 것이 아니라 화면을 띄우지 못한
                    상태입니다.
                  </p>
                  <div className="chip-row" style={{ marginTop: 16, gap: 8 }}>
                    <button className="btn-primary" onClick={reset}>
                      다시 시도
                    </button>
                    <a className="btn-secondary" href="/dashboard">
                      대시보드로
                    </a>
                  </div>
                  {error.digest ? (
                    <p className="foot-note" style={{ marginTop: 12 }}>
                      오류 참조 코드 {error.digest}
                    </p>
                  ) : null}
                </div>
              </section>
            </div>
          </main>
        </div>
      </body>
    </html>
  );
}
