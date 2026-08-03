"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";

import type { TimelineStatus } from "@/lib/timeline/build";

/**
 * 수출입 일정 — 월 그리드.
 *
 * 표시 전용이다. 조회도 필터도 ScheduleBoard 가 소유하고, 여기서는 받은 항목을
 * 날짜 칸에 놓기만 한다. 달력이 스스로 데이터를 읽으면 아래 리스트와 다른 결과를
 * 그릴 수 있고, 그 순간 "달력엔 있는데 목록엔 없다"가 된다.
 *
 * 규칙 하나가 이 화면의 전부다 — **근거 없는 값은 렌더링하지 않는다.**
 * 기한이 없는 날은 비어 있다. 0 을 쓰지 않는다. 0 은 "0건임을 확인했다"는 주장인데
 * 실제로는 "이 날짜를 만들 근거가 없었다"인 경우가 섞여 있고, 그 차이는 달력에서
 * 특히 위험하다 — 빈 격자는 리스트의 빈 목록보다 훨씬 더 "할 일 없음"으로 읽힌다.
 * 그래서 생략·가정 고지는 달력이 비어 있어도 아래 카드에 그대로 남는다.
 */

export interface CalendarItem {
  key: string;
  title: string;
  /**
   * ISO(YYYY-MM-DD). 화면 라벨 dateLabel("09.18")에는 연도가 없어 칸에 놓을 수 없다.
   * TimelineEntry 는 TimelineItem 의 dueDate 를 그대로 물려받으므로 API 응답에
   * 이미 실려 온다 — 표시 문자열을 되파싱해 연도를 추측하는 일은 하지 않는다.
   */
  dueDate: string;
  status: TimelineStatus;
}

interface Props {
  items: CalendarItem[];
  /** 표시 중인 달 "YYYY-MM" */
  month: string;
  /** 선택한 날 "YYYY-MM-DD", 없으면 빈 문자열 */
  selectedDay: string;
  /** 오늘(KST) "YYYY-MM-DD" */
  today: string;
  onMonthChange: (month: string) => void;
  onSelectDay: (day: string) => void;
  /** 이번 달로 돌아가며 선택을 푼다 */
  onToday: () => void;
}

const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];

/** 한 칸에 세우는 칩 수. 넘치면 "+N건"으로 접는다 — 칸이 늘어나면 격자가 한 화면을 벗어난다. */
const MAX_CHIPS = 2;

/** ISO 날짜인지. 아니면 칸에 놓지 않는다 — 날짜를 추측해 놓느니 고지로 밝힌다. */
export function isIsoDate(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

/**
 * 오늘(KST). lib/timeline/build.ts 의 todayIso 와 같은 계산이다 — D-n 과 달력이
 * 서로 다른 날을 "오늘"이라 부르면 D-0 항목이 어제 칸에 놓인다.
 *
 * UTC 에폭에서만 계산하므로 서버 렌더와 브라우저가 같은 값을 낸다. 로컬 타임존을
 * 읽으면 서버(UTC)와 브라우저(KST)가 갈라져 하이드레이션이 깨진다.
 */
export function todayIso(now: Date = new Date()): string {
  return new Date(now.getTime() + 9 * 3_600_000).toISOString().slice(0, 10);
}

export function monthOf(isoDate: string): string {
  return isoDate.slice(0, 7);
}

/** 달 이동. Date 를 거치지 않고 정수로만 계산해 타임존·DST 를 타지 않는다. */
export function shiftMonth(month: string, delta: number): string {
  const index = Number(month.slice(0, 4)) * 12 + (Number(month.slice(5, 7)) - 1) + delta;
  const year = Math.floor(index / 12);
  const zeroBased = index - year * 12;
  return `${year}-${String(zeroBased + 1).padStart(2, "0")}`;
}

export function monthLabel(month: string): string {
  return `${Number(month.slice(0, 4))}년 ${Number(month.slice(5, 7))}월`;
}

export function dayLabel(isoDate: string): string {
  return `${Number(isoDate.slice(5, 7))}월 ${Number(isoDate.slice(8, 10))}일`;
}

/** 그 달의 날짜를 ISO 로 전부. Date.UTC(y, m, 0) 은 m월의 마지막 날이다. */
function daysOfMonth(month: string): string[] {
  const year = Number(month.slice(0, 4));
  const m = Number(month.slice(5, 7));
  const last = new Date(Date.UTC(year, m, 0)).getUTCDate();
  return Array.from({ length: last }, (_, i) => `${month}-${String(i + 1).padStart(2, "0")}`);
}

/**
 * 앞뒤로 빈 칸을 채워 7칸씩 끊는다.
 *
 * 인접한 달의 날짜는 **그리지 않는다**. 숫자만 흐리게 넣으면 그 칸도 "이 날은
 * 기한이 없다"로 읽히는데, 실제로는 그 달을 조회하지도 않았다. 빈 칸은 아무것도
 * 주장하지 않는다.
 */
function weeksOf(month: string): (string | null)[][] {
  const days = daysOfMonth(month);
  const lead = new Date(`${month}-01T00:00:00Z`).getUTCDay();
  const cells: (string | null)[] = [...Array<null>(lead).fill(null), ...days];
  while (cells.length % 7 !== 0) cells.push(null);

  return Array.from({ length: cells.length / 7 }, (_, i) => cells.slice(i * 7, i * 7 + 7));
}

export function ScheduleCalendar({
  items,
  month,
  selectedDay,
  today,
  onMonthChange,
  onSelectDay,
  onToday,
}: Props) {
  // 날짜별로 모은다. 항목은 수십 건이라 매 렌더 다시 모아도 비용이 없다.
  const byDay = new Map<string, CalendarItem[]>();
  for (const item of items) {
    // 날짜를 해석하지 못한 항목은 칸에 놓지 않는다. 어느 칸에 놓아도 거짓이 된다.
    if (!isIsoDate(item.dueDate)) continue;
    const bucket = byDay.get(item.dueDate);
    if (bucket) bucket.push(item);
    else byDay.set(item.dueDate, [item]);
  }

  const weeks = weeksOf(month);
  const hasPassed = [...byDay.entries()].some(
    ([day, list]) => day.startsWith(month) && list.some((item) => item.status === "passed"),
  );

  return (
    <section className="card cal">
      <div className="card-head">
        <h2 className="cal-title">{monthLabel(month)}</h2>
        <div className="cal-nav">
          <button
            type="button"
            className="btn-ghost btn-sm cal-arrow"
            onClick={() => onMonthChange(shiftMonth(month, -1))}
            aria-label="이전 달"
          >
            <ChevronLeft size={16} />
          </button>
          <button
            type="button"
            className="btn-ghost btn-sm cal-arrow"
            onClick={() => onMonthChange(shiftMonth(month, 1))}
            aria-label="다음 달"
          >
            <ChevronRight size={16} />
          </button>
          <button type="button" className="btn-ghost btn-sm" onClick={onToday}>
            오늘
          </button>
        </div>
      </div>

      {/* div 격자가 아니라 표다 — 스크린리더가 "몇 행 몇 열, 무슨 요일"을 읽어야 달력이 된다 */}
      <table className="cal-grid" aria-label={`${monthLabel(month)} 기한 달력`}>
        <thead>
          <tr>
            {WEEKDAYS.map((label) => (
              <th key={label} scope="col">
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {weeks.map((week) => (
            <tr key={week.find(Boolean) ?? `${month}-pad`}>
              {week.map((day, index) => {
                if (!day) return <td key={index} className="cal-cell cal-blank" />;

                const dayItems = byDay.get(day) ?? [];
                const shown = dayItems.slice(0, MAX_CHIPS);
                const rest = dayItems.length - shown.length;
                const isSelected = day === selectedDay;

                return (
                  <td key={day} className="cal-cell">
                    <button
                      type="button"
                      className={`cal-day${day === today ? " is-today" : ""}`}
                      // 같은 날을 다시 누르면 선택이 풀린다 — 달력이 소유한 상호작용이므로 여기서 뒤집는다
                      onClick={() => onSelectDay(isSelected ? "" : day)}
                      aria-pressed={isSelected}
                      /*
                        빈 칸은 "기한이 없다"고 말하지 않는다 — 화면이 0 을 쓰지 않는
                        것과 같은 이유다(아래 주석 참조). 근거가 없어 항목을 만들지
                        못한 거래는 서버가 omitted 로 따로 알리므로, 빈 칸을 "없음"
                        으로 읽어 주면 스크린리더 사용자에게만 없는 단정을 주게 된다.
                        날짜만 부르고 건수는 있을 때만 붙인다.
                      */
                      aria-label={
                        dayItems.length > 0
                          ? `${dayLabel(day)} · 기한 ${dayItems.length}건`
                          : dayLabel(day)
                      }
                    >
                      <span className="cal-num">{Number(day.slice(8, 10))}</span>
                      {/* 기한이 없는 날은 여기가 통째로 비어 있다. 0 을 쓰지 않는다. */}
                      <span className="cal-chips">
                        {shown.map((item) => (
                          <span key={item.key} className={`cal-chip ${item.status}`}>
                            {item.title}
                          </span>
                        ))}
                        {rest > 0 ? <span className="cal-more">+{rest}건</span> : null}
                      </span>
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>

      {hasPassed ? (
        <p className="foot-note cal-legend">지난 기한은 취소선과 점선으로 표시합니다.</p>
      ) : null}
    </section>
  );
}
