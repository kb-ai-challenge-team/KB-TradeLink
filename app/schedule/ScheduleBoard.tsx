"use client";

import { Check, Download } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";

import { ownerSummary, readiness, type TimelineEntry } from "@/lib/timeline/build";
import type { MergedTimelineItem } from "@/lib/timeline/merge";

import {
  ScheduleCalendar,
  dayLabel,
  isIsoDate,
  monthLabel,
  monthOf,
  todayIso,
} from "./ScheduleCalendar";

/**
 * 수출입 일정 보드.
 *
 * 옛 워크스페이스의 "실행 일정"이 여기로 옮겨왔고, 리스트가 정확해진 뒤에 달력을
 * 얹었다. 화면은 두 층이다 — 위의 월 그리드가 범위를 정하고, 아래 리스트가 그
 * 범위의 항목을 행동 가능한 형태로 편다. 날짜를 고르면 그 날, 고르지 않으면 그 달.
 *
 * 기간(7일/31일/전체) 선택은 없앴다. 달 이동이 같은 일을 더 정확하게 한다 —
 * "31일 이내"는 달 경계를 넘나들어 화면에 보이는 격자와 목록이 어긋났다.
 *
 * 거래를 고르면 그 거래만 남으면서 준비도·담당자·인계 패키지가 함께 돌아온다.
 * 이 세 가지는 "이 거래를 넘길 준비가 됐는가"에 답하는 장치라 전 거래 모드에서는
 * 아무 뜻이 없다. 그래서 그 모드에서는 그리지 않는다.
 */

interface DealOption {
  dealId: string;
  companyName: string;
}

/** 전 거래 응답 — /api/timeline (dealId 없음) */
interface AllScopeResponse {
  scope: "all";
  items: MergedTimelineItem[];
  dealCount: number;
  truncated: boolean;
  /** 사유별로 접은 생략 목록 — 같은 사유가 거래 수만큼 반복되지 않는다 */
  omitted: { reason: string; dealCount: number; deals: string[] }[];
  /** 중복 제거된 설계 가정 (UCP 600 제시기간 등) */
  assumptions: string[];
  /** 지난 기한이라 목록에서 뺀 항목 수 (includePassed 를 켜면 0 이다) */
  passedCount: number;
}

/** 단일 거래 응답 — /api/timeline?dealId=... (항목에 dealId·companyName·key 가 없다) */
interface DealScopeResponse {
  dealId: string;
  items: TimelineEntry[];
  omitted: { category: string; reason: string }[];
  assumptions: string[];
  generatedAt: string;
}

/**
 * 기한 항목 → 거래 워크스페이스의 어느 탭으로 보낼 것인가.
 * 옛 실행 일정의 매핑을 그대로 옮겼다 — 서류 기한은 서류 점검, 결제는 환헤지,
 * 나머지는 금융 후보에서 이어서 처리한다.
 */
function viewFor(category: TimelineEntry["category"]): string {
  if (category === "document_amendment" || category === "shipment") return "documents";
  if (category === "payment") return "hedge";
  return "finance";
}

/**
 * 생략 사유 한 줄. 몇 건인지가 사유만큼 중요하다 — "결제예정일이 없습니다"가
 * 1건인지 40건인지에 따라 이 화면을 얼마나 믿을지가 갈린다.
 * 거래 이름은 몇 건 안 될 때만 붙인다. 50건을 나열하면 사유가 파묻힌다.
 */
function omissionNote(o: { reason: string; dealCount: number; deals: string[] }): string {
  const named = o.deals.join(" · ");
  if (o.dealCount <= o.deals.length) return `${o.reason} (${named})`;
  return `${o.reason} (${o.dealCount}건: ${named} 외)`;
}

/**
 * 한 번의 조회 결과. 어느 필터로 받은 것인지를 함께 들고 있어야, 필터를 바꾼
 * 직후에 옛 목록이 잠깐 남아 "다른 거래의 기한"으로 읽히는 일이 없다.
 */
interface Loaded {
  dealId: string;
  items: MergedTimelineItem[];
  /** 잘림·생략·가정처럼 화면이 반드시 밝혀야 하는 사실. 조용한 누락은 금지다. */
  notes: string[];
  error: string;
}

export function ScheduleBoard({ deals }: { deals: DealOption[] }) {
  /** 빈 문자열 = 전체 거래 */
  const [dealId, setDealId] = useState("");
  /**
   * 오늘은 렌더 시점에 한 번만 고정한다. 매 렌더 new Date() 를 읽으면 자정을 넘길 때
   * 격자와 D-n 이 서로 다른 날을 오늘이라 부른다. KST 고정 계산이라 서버 렌더와
   * 브라우저가 같은 값을 내므로 하이드레이션도 어긋나지 않는다.
   */
  const [today] = useState(() => todayIso());
  /** 표시 중인 달 "YYYY-MM". 기본값은 이번 달이다. */
  const [month, setMonth] = useState(() => monthOf(todayIso()));
  /** 선택한 날 "YYYY-MM-DD". 빈 문자열이면 달 전체를 본다. */
  const [selectedDay, setSelectedDay] = useState("");
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  /** 완료 체크 — 아직 서버에 저장하지 않는다. key(`거래:항목`) 로 잡아야 거래 간에 겹치지 않는다. */
  const [completed, setCompleted] = useState<string[]>([]);

  useEffect(() => {
    let cancelled = false;

    void (async () => {
      try {
        // 달력은 지난 기한도 받아야 한다. 지난 달로 넘겼을 때 격자가 비어 있으면
        // "그때는 아무 일도 없었다"로 읽히는데 사실은 서버가 걸러낸 것이다.
        const url = dealId
          ? `/api/timeline?dealId=${encodeURIComponent(dealId)}`
          : "/api/timeline?includePassed=1";
        const response = await fetch(url, { cache: "no-store" });
        if (!response.ok) throw new Error(String(response.status));
        const body = (await response.json()) as AllScopeResponse | DealScopeResponse;
        if (cancelled) return;

        // scope 는 전 거래 응답에만 있다 — 두 모양을 가르는 유일한 표식이다
        if ("scope" in body) {
          setLoaded({
            dealId,
            items: body.items ?? [],
            // 전 거래가 기본 화면이다. 생략·가정을 단일 거래 모드에서만 밝히면
            // 정작 대부분의 사용자가 보는 화면에서 그 사실이 사라진다.
            notes: [
              `거래 ${body.dealCount}건의 기한을 병합했습니다.`,
              ...(body.truncated ? ["최근 50건까지만 조회했습니다."] : []),
              ...(body.omitted ?? []).map(omissionNote),
              ...(body.assumptions ?? []),
            ],
            error: "",
          });
          return;
        }

        // 단일 거래 응답은 dealId·companyName·key 를 항목에 달아주지 않는다.
        // 선택값에서 만들어 붙여 전 거래 모드와 같은 한 가지 타입으로 맞춘다.
        // 지난 기한도 그대로 둔다 — 전 거래 모드가 includePassed 로 받는 것과 같은 범위여야
        // 거래를 골랐다 풀 때 달력에서 항목이 나타났다 사라진다.
        const companyName = deals.find((d) => d.dealId === dealId)?.companyName ?? dealId;

        setLoaded({
          dealId,
          items: (body.items ?? []).map((item) => ({
            ...item,
            dealId,
            companyName,
            key: `${dealId}:${item.itemId}`,
          })),
          notes: [...(body.omitted ?? []).map((o) => o.reason), ...(body.assumptions ?? [])],
          error: "",
        });
      } catch {
        if (cancelled) return;
        // 실패를 빈 목록으로 뭉개면 "할 일이 없다"로 읽힌다. 사실은 확인하지 못한 것이다.
        setLoaded({
          dealId,
          items: [],
          notes: [],
          error: "기한을 불러오지 못했습니다. 새로고침해 주세요.",
        });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [dealId, deals]);

  // 필터가 바뀐 직후에는 아직 이 필터의 결과가 없다 — 그 상태가 곧 "불러오는 중"이다.
  const current = loaded && loaded.dealId === dealId ? loaded : null;
  const loading = current === null;
  const error = current?.error ?? "";
  const items = current?.items ?? [];

  // 목록은 많아야 수십 건이라 매 렌더 걸러도 비용이 없다 — 메모이제이션을 두면
  // items 가 매번 새 배열이라 어차피 다시 계산된다.
  //
  // 날짜를 해석하지 못한 항목은 격자에도 목록에도 놓을 수 없다. 조용히 버리면
  // 건수가 맞지 않으므로 고지로 밝힌다.
  const undated = items.filter((item) => !isIsoDate(item.dueDate));
  const dated = items.filter((item) => isIsoDate(item.dueDate));

  const scope = selectedDay || month;
  const visible = dated.filter((item) => item.dueDate.startsWith(scope));
  const scopeLabel = selectedDay ? dayLabel(selectedDay) : monthLabel(month);

  const passedInScope = visible.filter((item) => item.daysRemaining < 0).length;

  const notes = [
    ...(current?.notes ?? []),
    ...(undated.length > 0
      ? [`근거 날짜를 해석하지 못해 달력에 놓지 못한 기한 ${undated.length}건이 있습니다.`]
      : []),
  ];
  const selected = dealId ? (deals.find((d) => d.dealId === dealId) ?? null) : null;
  const total = items.length;
  const withinWeek = items.filter(
    (item) => item.daysRemaining >= 0 && item.daysRemaining <= 7,
  ).length;

  // 준비도·담당자 집계는 표시 범위가 아니라 거래 전체를 본다 — 달을 넘겼다고
  // 준비도가 올라가면 그 숫자는 아무 뜻이 없다.
  //
  // ownerSummary·readiness 는 itemId 로 센다. 화면 키는 `거래:항목` 이고 itemId
  // 자체는 거래마다 반복되므로(TL-SHIPMENT 등), 선택한 거래의 체크만 골라
  // 되돌린다 — 그러지 않으면 A거래에서 체크한 선적이 B거래에서도 완료로 보인다.
  const prefix = `${dealId}:`;
  const completedItemIds = completed
    .filter((key) => key.startsWith(prefix))
    .map((key) => key.slice(prefix.length));
  const percent = readiness(items, completedItemIds);
  const owners = ownerSummary(items, completedItemIds);

  // "다음 할 일" 표식. 목록에 지난 기한이 섞이면서 정렬상 맨 앞이 이미 지난 항목일 수
  // 있게 됐다 — 지난 것을 다음이라 부를 수는 없으므로 도래하지 않은 것 중에서 고른다.
  const nextKey = visible.find(
    (item) => !completed.includes(item.key) && item.daysRemaining >= 0,
  )?.key;

  function toggle(key: string) {
    setCompleted((current) =>
      current.includes(key) ? current.filter((k) => k !== key) : [...current, key],
    );
  }

  const calendar = (
    <ScheduleCalendar
      items={dated}
      month={month}
      selectedDay={selectedDay}
      today={today}
      onMonthChange={(next) => {
        setMonth(next);
        // 다른 달로 넘어가면 선택한 날은 화면에 없다. 남겨두면 목록이 보이지 않는 날을 말한다.
        setSelectedDay("");
      }}
      onSelectDay={setSelectedDay}
      onToday={() => {
        setMonth(monthOf(today));
        setSelectedDay("");
      }}
    />
  );

  const list = (
    <article className="card">
      <div className="card-head">
        <h3>{loading ? scopeLabel : `${scopeLabel} · ${visible.length}건`}</h3>
        <span className="cal-scope-note">
          <span className="foot-note">{selected ? selected.companyName : "전 거래"}</span>
          {selectedDay ? (
            <button type="button" className="btn-ghost btn-sm" onClick={() => setSelectedDay("")}>
              {monthLabel(month)} 전체
            </button>
          ) : null}
        </span>
      </div>

      {notes.length > 0 ? (
        <ul className="foot-note timeline-notes">
          {notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      ) : null}

      <div className="timeline">
        {error ? <p className="empty-note">{error}</p> : null}

        {loading ? <p className="empty-note">불러오는 중…</p> : null}

        {!loading && !error && total === 0 ? (
          <p className="empty-note">
            기한을 계산할 근거 날짜가 없습니다. 거래의 서류 점검에서 선적일·유효기일을 먼저
            확인하세요.
          </p>
        ) : null}

        {!loading && !error && total > 0 && visible.length === 0 ? (
          <p className="empty-note">
            {scopeLabel}에 도래하는 기한이 없습니다. 달을 옮기면 남은 {dated.length}건이 보입니다.
          </p>
        ) : null}

        {visible.map((item) => {
          const done = completed.includes(item.key);
          const passed = item.daysRemaining < 0;
          return (
            <div className={`tl-row ${done ? "done" : ""} ${passed ? "passed" : ""}`} key={item.key}>
              <div
                className={`tl-date ${item.daysRemaining >= 0 && item.daysRemaining <= 3 && !done ? "near" : ""}`}
              >
                <strong>{item.dateLabel}</strong>
                <span>{item.dDayLabel}</span>
              </div>
              <span
                className={`tl-node ${done ? "done" : item.key === nextKey ? "next" : ""}`}
                aria-hidden="true"
              />
              {/* 체크는 링크 밖의 형제 요소다 — 앵커 안에 넣으면 누를 때마다 화면이 넘어간다 */}
              <button
                type="button"
                className={`tl-check ${done ? "done" : ""}`}
                onClick={() => toggle(item.key)}
                aria-pressed={done}
                aria-label={`${item.title} ${done ? "미완료로 변경" : "완료로 변경"}`}
              >
                <Check size={12} />
              </button>
              <div className="tl-body">
                <strong>
                  <Link href={`/analysis/${item.dealId}?view=summary`}>{item.title}</Link>
                  {item.blocking ? <span className="tl-flag">선행</span> : null}
                </strong>
                <p>
                  {item.companyName} · {item.detail}
                </p>
                <span className="owner-chip">{item.ownerChannel}</span>
              </div>
              <Link
                className="btn-ghost btn-sm"
                href={`/analysis/${item.dealId}?view=${viewFor(item.category)}`}
              >
                {item.actionLabel}
              </Link>
            </div>
          );
        })}
      </div>

      {passedInScope > 0 ? (
        <p className="card-foot">이 범위에는 이미 지난 기한 {passedInScope}건이 포함돼 있습니다.</p>
      ) : null}
    </article>
  );

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>수출입 일정</h1>
          <p>
            거래·보험·금융 기한을 하나의 일정으로 병합합니다. 근거 날짜가 없는 항목은 만들지 않으므로,
            비어 있다는 것은 기한이 없다는 뜻이 아니라 아직 확인된 날짜가 없다는 뜻입니다.
          </p>
        </div>
        {selected ? (
          <a className="btn-secondary" href={`/api/deals/${selected.dealId}/handoff.pdf`}>
            <Download size={15} /> 인계 패키지 내려받기
          </a>
        ) : null}
      </div>

      <div className="filter-row">
        <label className="field">
          <span>거래</span>
          <select value={dealId} onChange={(e) => setDealId(e.target.value)}>
            <option value="">전체 거래</option>
            {deals.map((deal) => (
              <option key={deal.dealId} value={deal.dealId}>
                {deal.companyName}
              </option>
            ))}
          </select>
        </label>
      </div>

      {selected ? (
        <>
          <section className="card progress-strip">
            <span className="k">실행 준비도</span>
            <strong>{percent}%</strong>
            <div className="track">
              <i style={{ width: `${percent}%` }} />
            </div>
            <span className="note">
              {total === 0
                ? "문서에서 확인된 기한이 아직 없습니다"
                : `기한 ${total}개 중 ${withinWeek}개가 이번 주에 예정`}
            </span>
          </section>

          {calendar}

          <div className="split-wide">
            {list}

            <aside className="side-stack">
              <article className="card">
                <div className="card-head">
                  <h3>담당자별 할 일</h3>
                </div>
                <div className="owner-rows">
                  {owners.map((owner) => (
                    <div key={owner.owner}>
                      <span className="avatar">{owner.owner.slice(0, 1)}</span>
                      <span>
                        <strong>{owner.owner}</strong>
                        <small>
                          {owner.done}/{owner.total}
                        </small>
                      </span>
                      <div className="track">
                        <i style={{ width: `${Math.round((owner.done / owner.total) * 100)}%` }} />
                      </div>
                    </div>
                  ))}
                  {owners.length === 0 ? (
                    <p className="foot-note" style={{ padding: "16px 0" }}>
                      배정된 기한이 없습니다.
                    </p>
                  ) : null}
                </div>
                <p className="foot-note timeline-notes">
                  완료 체크는 아직 저장되지 않습니다 — 새로고침하면 초기화됩니다.
                </p>
              </article>

              <article className="card card-pad handoff">
                <h3>KB 상담 인계 패키지</h3>
                <p>거래 조건, 리스크, 추천·배제 사유, 문서 이슈, 준비서류를 한 번에 전달합니다.</p>
                <ul>
                  <li>
                    <Check size={13} /> 거래 요약·현금흐름
                  </li>
                  <li>
                    <Check size={13} /> 헤지 시나리오·가정
                  </li>
                  <li>
                    <Check size={13} /> 상품 후보·미충족조건
                  </li>
                  <li>
                    <Check size={13} /> L/C 이슈·원문 위치
                  </li>
                </ul>
                <a className="btn-secondary" href={`/api/deals/${selected.dealId}/handoff.pdf`}>
                  패키지 내려받기 (PDF)
                </a>
              </article>
            </aside>
          </div>
        </>
      ) : (
        <>
          {calendar}
          {list}
        </>
      )}
    </div>
  );
}
