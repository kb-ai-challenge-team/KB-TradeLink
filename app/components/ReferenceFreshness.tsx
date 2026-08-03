import { AlertTriangle, Check, CircleHelp, Minus } from "lucide-react";

import type { FreshnessEntry, ReferenceFreshness } from "@/lib/models/deal-twin";

/**
 * 이 판정이 어느 판본의 참조 데이터로 이뤄졌는지.
 *
 * 화면에 이미 "국가등급 2026-02-06" 같은 기준일은 있었다. 없던 것은 **그게 최신인지**다.
 * 기준일만 적으면 사용자는 그것을 "최신 기준일"로 읽는다 — 실제로는 상류가 이미
 * 다음 판본을 배포했을 수 있고, 실측에서 제재명단이 정확히 그런 상태였다.
 *
 * 그래서 세 가지를 서로 다르게 그린다:
 *  · 확인함     — 방금 상류에 물어봤고 최신본과 같다
 *  · 갱신 필요  — 상류가 더 새 판본을 배포 중이다. 이 심사는 이전 판본으로 이뤄졌다
 *  · 확인 불가  — 물어볼 수단이 없었다. 값은 썼지만 최신인지는 모른다
 */
const ICON = {
  live: <Check size={12} strokeWidth={3} />,
  behind: <AlertTriangle size={12} strokeWidth={2.5} />,
  unverified: <CircleHelp size={12} strokeWidth={2.5} />,
  missing: <Minus size={12} strokeWidth={3} />,
} as const;

const STATUS_LABEL = {
  live: "확인함",
  behind: "갱신 필요",
  unverified: "확인 불가",
  missing: "미적재",
} as const;

export function ReferenceFreshnessCard({ freshness }: { freshness?: ReferenceFreshness | null }) {
  if (!freshness) {
    /*
     * 분석 전이거나 확인 자체에 실패한 거래. 빈 카드를 그리지 않고 그 사실을 쓴다 —
     * 카드가 없으면 "확인했는데 문제가 없었다"로 읽힌다.
     */
    return (
      <article className="card ref-fresh">
        <div className="card-head">
          <h3>참조 데이터 최신성</h3>
        </div>
        <p className="empty-note" style={{ padding: "0 20px 18px" }}>
          아직 확인하지 않았습니다. AI분석을 실행하면 OFAC 배포 서버와 한국은행에 직접 물어
          적재된 사본이 최신 판본인지 대조합니다.
        </p>
      </article>
    );
  }

  const behind = freshness.entries.filter((e) => e.status === "behind");

  return (
    <article className="card ref-fresh">
      <div className="card-head">
        <h3>참조 데이터 최신성</h3>
        <span className="foot-note">
          {freshness.checkedAt.slice(0, 10)} 확인 · {(freshness.elapsedMs / 1000).toFixed(1)}초
        </span>
      </div>

      {behind.length > 0 ? (
        <p className="ref-fresh-warn">
          <AlertTriangle size={13} /> 이 판정은 최신이 아닌 참조 데이터로 이뤄졌습니다 —{" "}
          {behind.map((e) => e.label).join(" · ")}
        </p>
      ) : null}

      <ul className="ref-fresh-list">
        {freshness.entries.map((entry) => (
          <FreshnessRow key={entry.sourceId} entry={entry} />
        ))}
      </ul>
    </article>
  );
}

function FreshnessRow({ entry }: { entry: FreshnessEntry }) {
  return (
    <li className={`ref-fresh-row ${entry.status}`}>
      <span className="ref-fresh-head">
        <i className="ref-fresh-icon" aria-hidden="true">
          {ICON[entry.status]}
        </i>
        <strong>{entry.label}</strong>
        <em className="ref-fresh-status">{STATUS_LABEL[entry.status]}</em>
      </span>
      <span className="ref-fresh-dates">
        {/* 두 날짜를 나란히 둔다 — 다르다는 사실 자체가 이 카드의 존재 이유다 */}
        판정에 쓴 사본 {entry.loadedAsOf ?? "없음"}
        {entry.liveAsOf && entry.liveAsOf !== entry.loadedAsOf ? (
          <> · 상류 최신 {entry.liveAsOf}</>
        ) : null}
        {entry.ageDays !== null ? <> · {entry.ageDays}일 경과</> : null}
      </span>
      <span className="ref-fresh-detail">{entry.detail}</span>
    </li>
  );
}
