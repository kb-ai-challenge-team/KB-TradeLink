"use client";

import { ExternalLink } from "lucide-react";

import { useMarketSnapshot } from "./useMarketSnapshot";

/**
 * 기업마당 수출·무역 지원사업 공고.
 *
 * ★ KB 상품 후보와 **같은 목록에 섞지 않는다.**
 *   정책자금은 거래와 병행되는 별도 트랙이라 직접 비교 대상이 아니다
 *   (lib/rules/engine.ts §랭킹 참고). 한 표에 넣으면 비용 가중치가 큰 정책자금이
 *   무역금융 후보를 밀어내고 1위로 올라오는 왜곡이 생긴다.
 *
 * 적격 판정도 하지 않는다. 여기 있는 것은 "지금 열려 있는 공고"일 뿐이고,
 * 이 거래가 요건을 충족하는지는 공고문에서 확인해야 한다.
 */
export function SupportPrograms() {
  const { snapshot, failed } = useMarketSnapshot();

  if (failed && !snapshot) return null;

  const programs = snapshot?.programs ?? [];
  if (snapshot && programs.length === 0) return null;

  return (
    <section className="card programs-card">
      <div className="card-head">
        <h3>진행 중인 수출·무역 지원사업</h3>
        {snapshot ? <span className="pill outline">기업마당 {programs.length}건</span> : null}
      </div>

      {!snapshot ? (
        <p className="programs-empty">공고를 불러오는 중입니다.</p>
      ) : (
        <>
          <ul className="programs-list">
            {programs.map((program) => (
              <li key={program.id} className="program-row">
                <div className="program-main">
                  <a
                    className="program-title"
                    href={program.url}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {program.title}
                    <ExternalLink size={12} aria-hidden="true" />
                  </a>
                  <span className="program-meta">
                    {program.agency} · {program.category}
                  </span>
                </div>
                <span className="program-period">{program.applicationPeriod}</span>
              </li>
            ))}
          </ul>
          <p className="programs-note">
            기업마당 공고 원문입니다. 이 거래의 신청 자격·한도는 판정하지 않았으며,
            접수기간과 요건은 공고문에서 확인해야 합니다.
          </p>
        </>
      )}
    </section>
  );
}
