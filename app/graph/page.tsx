import Link from "next/link";

import { GraphFigure } from "./GraphFigure";
import { buildGraphView } from "./model";

/**
 * 지식그래프.
 *
 * TradeGraph 의 베이스 그래프를 **파일에서 그대로** 읽어 보여준다. 런타임
 * (/api/tradegraph/health)이 내려가 있어도 이 화면은 뜬다 — 레지스트리는 디스크에
 * 있고 loadBaseGraph 가 MANIFEST 의 sha256 까지 대조한 뒤에야 값을 내주기 때문이다.
 * 대신 그 사실을 화면이 숨기지 않는다: 읽지 못하면 빈 도식 대신 사유를 적는다.
 *
 * 화면에 뜨는 개수는 전부 레지스트리 파일을 센 값이다. 그래서 이 파일에는
 * 노드 수·간선 수 상수가 하나도 없다.
 *
 * 운영자 패널(검증 현황·승인 큐)은 여기 없다 — `/review` 로 옮겼다. 이 화면은
 * "근거 그래프가 어떻게 생겼나"를 보는 곳이고, 거기에 검토 토큰 입력창을 얹으면
 * 수출입 담당자에게 운영 도구부터 들이미는 화면이 된다.
 *
 * 대신 **들어가는 문은 남긴다.** 고위험 사건은 자동 커밋되지 않고 승인 큐로 가는데,
 * 큐를 비우지 않으면 사건이 커밋되지 않고 거래 재평가도 일어나지 않는다.
 * 링크가 없으면 그 사실을 아무도 모른 채 파이프라인이 조용히 멈춘다(실제로 멈췄었다).
 */

// 그래프 파일은 배포본에서 런타임에 읽는다. 빌드 타임에 굳으면 파일을 갈아끼워도
// 화면이 옛 판본을 말한다.
export const dynamic = "force-dynamic";

interface SourceRow {
  name: string;
  detail: string;
  refresh: string;
  state: "연동" | "시드" | "조건부";
}

/**
 * 수집 경로는 package.json 스크립트와 scripts/ 에 실재하는 것만 적는다.
 *  · fx:poll / fx:backfill        → scripts/fx-poll.ts, scripts/fx-backfill.ts
 *  · market:backfill              → scripts/market-backfill.ts
 *  · seed:reference               → scripts/seed-reference.ts (CSV 스냅샷 4종)
 *  · /api/market                  → lib/sources/market.ts (요청 시 조회 + 캐시)
 * 갱신 주기는 scripts/provision/*.timer 에 적힌 실제 주기를 그대로 옮겼다.
 * 환율 공급사명은 적지 않는다 — 화면 표기는 출처 사전(sourceLabel)이 정한다.
 */
const SOURCES: SourceRow[] = [
  {
    name: "환율 시세 (USD/KRW)",
    detail:
      "현물환율과 일별 시계열. 출처 라벨과 공표기준일은 시장신호 탭의 차트 하단에 그대로 표시됩니다.",
    refresh: "5분 주기 수집 · 시계열은 백필로 적재",
    state: "연동",
  },
  {
    name: "공개 시장데이터 스냅샷",
    detail:
      "한국은행 ECOS · 한국수출입은행 · UN Comtrade · 기업마당. 인증키가 없는 소스는 값을 지어내지 않고 미연동으로 표시됩니다.",
    refresh: "요청 시 조회 · 5분 캐시",
    state: "조건부",
  },
  {
    name: "관련 시계열",
    detail: "미국 재무부 일별 수익률곡선(2년) · CBOE 변동성지수(VIX). 예측 모델의 공변량 입력입니다.",
    refresh: "매일 08:30 (KST) 백필",
    state: "연동",
  },
  {
    name: "한국무역보험공사 국가신용등급",
    detail: "국가 위험 축의 입력. 파일 스냅샷을 적재하며 행마다 기준일(as_of)을 함께 저장합니다.",
    refresh: "파일 시드 · 공표 시점에 재적재",
    state: "시드",
  },
  {
    name: "한국무역보험공사 국가별 신용위험지수",
    detail: "국가 위험 축의 보조 입력. 매핑에 실패한 국가는 추정값 없이 비워 둡니다.",
    refresh: "파일 시드 · 공표 시점에 재적재",
    state: "시드",
  },
  {
    name: "관세청 관세율표",
    detail: "HS 코드별 수입 관세율. 한국의 수입 관세율이라 수출 거래에는 적용하지 않습니다.",
    refresh: "파일 시드 · 개정 시 재적재",
    state: "시드",
  },
  {
    name: "OFAC SDN 제재목록",
    detail: "제재 대상 조회. 하드 블록 판정의 근거이며, 조회 결과가 없다고 해서 적격을 뜻하지 않습니다.",
    refresh: "파일 시드 · 목록 갱신 시 재적재",
    state: "시드",
  },
];

const STATE_NOTE: Record<SourceRow["state"], string> = {
  연동: "수집기가 붙어 있고 주기적으로 갱신됩니다.",
  시드: "파일 스냅샷을 DB 에 적재해 사용합니다. 앱은 요청 시에도 항상 DB 를 읽습니다.",
  조건부: "인증키가 설정된 소스만 응답합니다.",
};

export default async function GraphPage() {
  const load = await buildGraphView();

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>지식그래프</h1>
          <p>
            수출입 리스크 판단이 딛고 선 <strong>근거 그래프</strong>입니다. 사람이 큐레이션하고
            출처를 붙여 고정한 기록이며, 화면을 열 때마다 새로 추론하는 엔진이 아닙니다. 아래 개수는
            모두 레지스트리 파일을 센 값입니다.
          </p>
        </div>
        <Link className="btn-secondary btn-sm" href="/review">
          운영자 검토
        </Link>
      </div>

      <section className="card">
        <div className="card-head">
          <h2>관계 도식</h2>
          {load.ok ? (
            <span className="foot-note">
              베이스 그래프 v{load.view.version} · 노드 {load.view.drawn.nodes}개 · 관계{" "}
              {load.view.drawn.edges}건
            </span>
          ) : null}
        </div>

        {load.ok ? (
          <>
            <div className="card-pad tg-intro">
              <p className="foot-note">
                점 하나가 노드, 선 하나가 관계입니다. 점 크기는 연결수에 비례하고(가장 많이 연결된
                노드가 {load.view.maxDegree}건), 색은 노드 종류입니다. 자리는 힘 기반 배치로
                정합니다 — 서로 이어진 노드는 당기고 모든 노드는 밀어내, 많이 얽힌 것끼리 덩어리로
                모입니다. 시뮬레이션은 시드를 고정한 난수로 서버에서 정해진 횟수만큼 돌리므로, 같은
                파일이면 늘 같은 그림이 나옵니다. 이름은 점 위에 적지 않습니다: 노드{" "}
                {load.view.drawn.nodes}개에 이름을 붙이면 글자끼리 겹쳐 그림도 글자도 못 읽습니다.
                대신 점에 마우스를 올리거나 Tab
                으로 초점을 주면 아래 줄에 이름·타입·연결수와 실제 관계가 적힙니다.
              </p>
            </div>

            <div className="card-pad tg-figure-pad">
              <GraphFigure view={load.view} />
            </div>
          </>
        ) : (
          /*
            읽지 못했을 때 빈 도식을 그리지 않는다. 빈 캔버스는 "관계가 없다"로
            읽히는데, 사실은 파일을 못 읽은 것이라 정반대의 뜻이다.
          */
          <p className="signal-empty">
            베이스 그래프를 읽지 못해 도식을 그리지 못했습니다. 관계가 없다는 뜻이 아니라 파일을
            읽는 데 실패한 것입니다. ({load.reason})
          </p>
        )}
      </section>

      <section className="card">
        <div className="card-head">
          <h2>그래프 구성</h2>
        </div>
        {load.ok ? (
          <div className="card-pad">
            <ul className="tg-counts">
              <li>
                <span>엔티티</span>
                <strong>{load.view.counts.entities}</strong>
              </li>
              <li>
                <span>사건</span>
                <strong>{load.view.counts.events}</strong>
              </li>
              <li>
                <span>관측치</span>
                <strong>{load.view.counts.observations}</strong>
              </li>
              <li>
                <span>관계</span>
                <strong>{load.view.counts.relations}</strong>
              </li>
              <li>
                <span>근거</span>
                <strong>{load.view.counts.evidence}</strong>
              </li>
              <li>
                <span>시스템 이력</span>
                <strong>{load.view.counts.systemProvenance}</strong>
              </li>
            </ul>
          </div>
        ) : (
          <p className="signal-empty">
            구성을 세지 못했습니다. 개수가 0 이라는 뜻이 아니라 레지스트리를 읽지 못한 것입니다.
          </p>
        )}
      </section>

      <section className="card">
        <div className="card-head">
          <h2>데이터 연동</h2>
        </div>
        <div className="card-pad">
          <p className="foot-note source-lead">
            요청 경로에서 외부 API 를 직접 부르지 않습니다 — 수집기가 적재한 DB 를 읽습니다. 그래서
            각 값에는 기준일이 붙고, 기준일이 오래되면 화면이 &ldquo;지연&rdquo;이라고 말합니다.
          </p>
          <dl className="def-list source-list">
            {SOURCES.map((source) => (
              <div key={source.name}>
                <dt>
                  {source.name}
                  <span className={`pill ${source.state === "연동" ? "ok" : "neutral"}`}>
                    {source.state}
                  </span>
                </dt>
                <dd>
                  {source.detail}
                  <span className="source-refresh">
                    갱신 {source.refresh} · {STATE_NOTE[source.state]}
                  </span>
                </dd>
              </div>
            ))}
          </dl>
        </div>
      </section>
    </div>
  );
}
