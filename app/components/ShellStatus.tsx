"use client";

import { Bell } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";

import type { AttentionRanking } from "@/lib/deal/summary";
import { toKst } from "@/lib/evidence/source-labels";

/**
 * 상단바의 살아있는 상태 — 기준시각 칩과 알림 벨.
 *
 * 두 표시는 `/api/shell/status` **한 번**에서 나온다. 서로 다른 소스를 읽으면
 * 벨의 건수와 화면의 목록이 갈라진다 (라우트 주석 참조).
 *
 * 근거 없는 값은 렌더링하지 않는다:
 *  · 조회 실패나 데이터 없음이면 칩 자리에 "—" 같은 자리표시를 넣지 않고 아예 비운다.
 *    시각 표시가 하나라도 떠 있으면 사용자는 그 시각을 믿는다.
 *  · 주의 거래가 0건이면 벨도 렌더하지 않는다. 배지 없는 벨은 "알림 없음"이 아니라
 *    "누르면 무언가 있을지도"로 읽혀 헛클릭을 만든다.
 *  · 벨의 건수는 팝오버 목록의 길이가 아니라 랭킹의 전체 건수(total)다. 목록은
 *    상위 몇 건만 담으므로, 목록 길이를 건수로 쓰면 12건이 걸린 날에도 "5건"이라고
 *    말하게 된다. 잘린 건수는 팝오버 안에서 따로 밝힌다.
 */
interface ShellStatusPayload {
  asOf: string;
  hasData: boolean;
  attention: AttentionRanking;
}

export function ShellStatus() {
  const [status, setStatus] = useState<ShellStatusPayload | null>(null);
  const [open, setOpen] = useState(false);

  // 마운트 시 1회. 폴링하지 않는다 — 상단바가 스스로 갱신되는 척하면
  // 화면 본문(서버 렌더 결과)과 기준시각이 어긋난다.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch("/api/shell/status", { cache: "no-store" });
        if (!response.ok) throw new Error(String(response.status));
        const body = (await response.json()) as ShellStatusPayload;
        if (!cancelled) setStatus(body);
      } catch {
        // 실패하면 아무것도 그리지 않는다. 여기서 빈 시각·빈 벨을 그리면
        // "지금 이상 없음"으로 읽힌다 — 사실은 확인하지 못한 것이다.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const attention: AttentionRanking = status?.attention ?? { items: [], total: 0, hidden: 0 };

  return (
    <>
      {status?.hasData ? (
        <span className="freshness" title={`가장 최근 거래 갱신 ${toKst(status.asOf)}`}>
          {/* 날짜까지 다 쓰면 상단바가 좁아진다. 전체 시각은 title 로 남긴다. */}
          기준 {toKst(status.asOf).slice(11)}
        </span>
      ) : null}

      {attention.total > 0 ? (
        <div className="popover-wrap">
          <button
            type="button"
            className="icon-button notif"
            aria-label={`주의가 필요한 거래 ${attention.total}건`}
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
          >
            <Bell size={16} aria-hidden />
            <span className="badge" />
          </button>

          {open ? (
            <div className="popover" role="dialog" aria-label="주의가 필요한 거래">
              <p className="popover-title">
                주의가 필요한 거래<span>{attention.total}건</span>
              </p>
              {attention.items.map((item) => (
                <Link key={item.dealId} href={item.href} onClick={() => setOpen(false)}>
                  <span className={`dot ${item.severity === "critical" ? "danger" : "caution"}`} />
                  <span>
                    <strong>{item.companyName}</strong>
                    <small>
                      {item.reason} · {item.dealId}
                    </small>
                  </span>
                </Link>
              ))}
              {attention.hidden > 0 ? (
                <Link href="/dashboard" onClick={() => setOpen(false)}>
                  {/* 색 없는 점 — 이 줄은 특정 거래가 아니라 "더 있다"는 사실이다 */}
                  <span className="dot" />
                  <span>
                    <strong>외 {attention.hidden}건</strong>
                    <small>우선순위 상위 {attention.items.length}건만 표시했습니다</small>
                  </span>
                </Link>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
