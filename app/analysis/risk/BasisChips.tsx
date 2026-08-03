"use client";

import { AlertTriangle, ChevronRight } from "lucide-react";
import { useState } from "react";

import { SideDrawer } from "../../components/SideDrawer";
import { ReferenceFreshnessCard } from "../../components/ReferenceFreshness";
import { CountryCard } from "./CountryCard";
import { DataQualityCard } from "./DataQualityCard";
import type { ViewContext } from "../types";

/**
 * 판정의 재료 — 국가 등급 · 데이터 신뢰도 · 참조 데이터 최신성.
 *
 * 세 장을 다 펼치면 1,000px 이라 화면 밖으로 밀리고, 밀린 카드는 "없는 것"으로
 * 읽힌다. 그래서 **결론만** 칩 한 줄로 남기고 카드는 눌렀을 때 원래 크기로 연다.
 *
 * 접되 경고는 접지 않는다: 참조 데이터가 상류보다 뒤처져 있으면 칩 자체가
 * 경고색으로 뜬다. 제재명단이 실제로 한 판본 뒤처져 있던 것이 이 규칙을 만든
 * 이유다 — 기준일만 보이면 사용자는 그것을 최신으로 읽는다.
 */
export function BasisChips(
  ctx: Pick<
    ViewContext,
    "twin" | "deal" | "country" | "countryAxis" | "fx" | "abstainedAxes" | "dataConfidence"
  >,
) {
  const [open, setOpen] = useState(false);
  const { twin, country, deal, countryAxis, dataConfidence } = ctx;

  const freshness = twin.referenceFreshness;
  const behind = freshness ? freshness.entries.filter((e) => e.status === "behind") : [];
  const unverified = freshness ? freshness.entries.filter((e) => e.status === "unverified") : [];

  const gradeText =
    !country || country.grade === null ? "국가등급 미수록" : `국가등급 ${country.grade}/7`;

  const freshnessText = !freshness
    ? "참조 최신성 미확인"
    : behind.length > 0
      ? `참조 ${behind.length}종 갱신 필요`
      : unverified.length > 0
        ? `참조 ${unverified.length}종 확인 불가`
        : `참조 ${freshness.entries.length}종 최신 확인`;

  return (
    <>
      <div className="basis-chips">
        <span className="basis-chips-cap">판정 재료</span>

        <button className="basis-chip" onClick={() => setOpen(true)}>
          <strong>{country?.nameKo ?? deal.country}</strong>
          <span>{gradeText}</span>
          {countryAxis && !countryAxis.abstained ? null : <em>준법·국가 축 보류</em>}
        </button>

        <button className="basis-chip" onClick={() => setOpen(true)}>
          <strong>데이터 신뢰도</strong>
          <span>{dataConfidence === null ? "판정 보류" : `${dataConfidence}%`}</span>
        </button>

        <button
          className={`basis-chip ${behind.length > 0 ? "warn" : ""}`}
          onClick={() => setOpen(true)}
        >
          {behind.length > 0 ? <AlertTriangle size={13} aria-hidden /> : null}
          <strong>참조 데이터</strong>
          <span>{freshnessText}</span>
        </button>

        <button className="link-dotted basis-more" onClick={() => setOpen(true)}>
          자세히 <ChevronRight size={13} />
        </button>
      </div>

      {open ? (
        <SideDrawer title="판정 재료" width={520} onClose={() => setOpen(false)}>
          <CountryCard deal={deal} country={country} countryAxis={countryAxis} />
          <DataQualityCard
            fx={ctx.fx}
            country={country}
            abstainedAxes={ctx.abstainedAxes}
            dataConfidence={dataConfidence}
          />
          <ReferenceFreshnessCard freshness={freshness} />
        </SideDrawer>
      ) : null}
    </>
  );
}
