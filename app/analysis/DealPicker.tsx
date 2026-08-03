"use client";

import { Check, ChevronDown, Plus, Search, ShieldAlert } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";

import { stateLabel } from "@/lib/deal/state-labels";
import type { DealTwin } from "@/lib/models/deal-twin";
import { amountLabel } from "@/lib/view/deal-view";

/**
 * 거래 전환기.
 *
 * 사이드바가 사라지면서 거래를 바꾸는 유일한 입구가 됐다. AI분석 탭 머리에 앉아
 * `/api/deals` 를 읽어 실제 거래 목록을 띄우고 그 거래의 분석 화면으로 이동한다.
 * 목록은 열 때 한 번만 가져온다 — 머리글이 매 렌더마다 API 를 때리면 안 된다.
 */

interface DealRow {
  dealId: string;
  companyName: string;
  direction: string;
  state: string;
  country: string;
  /** 계약금액을 아직 넣지 않은 거래는 null */
  amount: number | null;
  currency: string;
  updatedAt: string;
}

export function DealPicker({ current }: { current: DealTwin }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [open, setOpen] = useState(false);
  const [deals, setDeals] = useState<DealRow[] | null>(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const wrapRef = useRef<HTMLDivElement>(null);

  const currentId = current.identity.dealId;
  const companyName = current.identity.companyName || "거래";
  // 수출이면 도착국, 수입이면 출발국이 상대국이다
  const countryCode =
    current.identity.direction === "export"
      ? current.identity.destinationCountry
      : current.identity.originCountry;

  // 열릴 때 한 번만 목록을 읽는다
  useEffect(() => {
    if (!open || deals !== null) return;
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch("/api/deals", { cache: "no-store" });
        if (!response.ok) throw new Error("목록을 불러오지 못했습니다.");
        const data = (await response.json()) as { deals: DealRow[] };
        if (!cancelled) setDeals(data.deals ?? []);
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : "목록을 불러오지 못했습니다.");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, deals]);

  // 바깥 클릭·ESC 로 닫는다
  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (!wrapRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const filtered = useMemo(() => {
    const list = deals ?? [];
    const q = query.trim().toLowerCase();
    if (!q) return list;
    return list.filter((d) =>
      [d.companyName, d.dealId, d.country].join(" ").toLowerCase().includes(q),
    );
  }, [deals, query]);

  function go(dealId: string) {
    setOpen(false);
    if (dealId === currentId) return;
    // 보던 서브탭을 유지한다 — 리스크를 보다가 거래를 바꿨는데 요약으로 튕기면
    // 같은 비교를 하려고 매번 탭을 다시 눌러야 한다 (명세: 서브탭은 URL 이 정본).
    const view = searchParams.get("view");
    router.push(view ? `/analysis/${dealId}?view=${encodeURIComponent(view)}` : `/analysis/${dealId}`);
  }

  return (
    <div className="workspace-wrap analysis-picker" ref={wrapRef}>
      <button
        className="workspace-switch"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
      >
        <span className="avatar">{companyName.slice(0, 1)}</span>
        <span>
          <strong>{companyName}</strong>
          <small>
            {countryCode ? `${countryCode} · ` : ""}
            {currentId}
          </small>
        </span>
        <ChevronDown size={15} className={open ? "flip" : ""} />
      </button>

      {open ? (
        <div className="workspace-menu" role="listbox" aria-label="거래 선택">
          <div className="ws-search">
            <Search size={13} />
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="기업명·거래번호·국가"
              aria-label="거래 검색"
            />
          </div>

          <div className="ws-list">
            {deals === null && !error ? <p className="ws-note">불러오는 중…</p> : null}
            {error ? <p className="ws-note danger">{error}</p> : null}
            {deals !== null && filtered.length === 0 ? (
              <p className="ws-note">일치하는 거래가 없습니다.</p>
            ) : null}

            {filtered.map((deal) => (
              <button
                key={deal.dealId}
                role="option"
                aria-selected={deal.dealId === currentId}
                className={`ws-item ${deal.dealId === currentId ? "current" : ""}`}
                onClick={() => go(deal.dealId)}
              >
                <span className="ws-item-main">
                  <strong>{deal.companyName}</strong>
                  <small>
                    {deal.country || "국가 미입력"} · {amountLabel(deal.currency, deal.amount)} ·{" "}
                    {deal.dealId}
                  </small>
                </span>
                {deal.state === "HALTED" ? (
                  <span className="ws-state halted">
                    <ShieldAlert size={11} /> 중지
                  </span>
                ) : (
                  // 상태 사전은 lib/deal/state-labels 하나뿐이다 — 여기서 따로 들면
                  // 같은 상태가 목록·대시보드·이 메뉴에서 서로 다른 말로 보인다
                  <span className="ws-state">{stateLabel(deal.state)}</span>
                )}
                {deal.dealId === currentId ? <Check size={14} className="ws-check" /> : null}
              </button>
            ))}
          </div>

          <button className="ws-foot" onClick={() => router.push("/trades?new=1")}>
            <Plus size={14} /> 새 거래 등록
          </button>
        </div>
      ) : null}
    </div>
  );
}
