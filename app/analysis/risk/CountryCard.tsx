"use client";

import { pillTone } from "../format";
import type { ViewContext } from "../types";

export function CountryCard({
  deal,
  country,
  countryAxis,
}: Pick<ViewContext, "deal" | "country" | "countryAxis">) {
  return (
    <article className="card">
      {/*
        GDP 6.8% · 물가 3.5% · 수출증가율 +8.2% 는 어떤 소스에서도 오지 않는
        고정 출력이었다. 거래 국가가 바뀌어도 그대로였다.
        적재된 것(K-SURE 국가등급 · 신용위험지수 · 제재 기준일)만 남기고,
        World Bank·무역통계 지표는 연동 전이라 아예 표시하지 않는다.
      */}
      <div className="country-head">
        <span className="deal-code">{country?.iso2 ?? deal.countryCode}</span>
        <h3>{country?.nameKo ?? deal.country}</h3>
        {countryAxis && !countryAxis.abstained ? (
          <span className={`pill ${pillTone(countryAxis.color)}`}>{countryAxis.level}</span>
        ) : (
          <span className="pill neutral">판정 보류</span>
        )}
      </div>
      <div className="indicator-grid">
        <div>
          <span>OECD 국가위험</span>
          <strong>{country?.grade === null || !country ? "미수록" : `${country.grade} / 7`}</strong>
          <small>{country?.asOf ? `평가 ${country.asOf.slice(0, 10)}` : "분류 목적"}</small>
        </div>
        <div>
          <span>바이어 신용불량률</span>
          <strong>
            {country?.riskIndex === null || !country ? "미수록" : `${country.riskIndex}%`}
          </strong>
          <small>{country?.riskIndexYear ? `${country.riskIndexYear} 기준` : "26개국만 집계"}</small>
        </div>
      </div>
      <div className="country-factors">
        <span>판정 근거</span>
        <ul>
          {countryAxis ? <li>{countryAxis.detail}</li> : <li>국가 축이 판정되지 않았습니다</li>}
          {countryAxis?.notes.slice(0, 2).map((note) => <li key={note}>{note}</li>)}
          {country?.sanctionsAsOf ? (
            <li>제재 명단 기준일 {country.sanctionsAsOf.slice(0, 10)}</li>
          ) : null}
        </ul>
      </div>
    </article>
  );
}
