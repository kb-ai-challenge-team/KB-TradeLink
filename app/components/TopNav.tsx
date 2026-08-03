"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Plus } from "lucide-react";

import { ShellStatus } from "./ShellStatus";

/**
 * 전역 탭 바.
 *
 * 탭은 "서비스 전역 메뉴"다. 거래 1건에 종속된 화면은 전부 /analysis 안에 있다.
 * (design/13 §D1·D3)
 */
const TABS = [
  { href: "/dashboard", label: "대시보드" },
  { href: "/trades", label: "수출입관리" },
  { href: "/analysis", label: "AI분석" },
  { href: "/schedule", label: "수출입 일정" },
  { href: "/market", label: "시장신호" },
  { href: "/graph", label: "그래프" },
];

export function TopNav() {
  const pathname = usePathname() ?? "";

  return (
    <header className="shellbar">
      <Link className="shell-brand" href="/dashboard" aria-label="KB TradeLink 대시보드로">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/kb-tradelink-mark.png" alt="" width={26} height={26} />
        <strong>TradeLink</strong>
      </Link>

      <nav className="tabbar" aria-label="주요 메뉴">
        {TABS.map((tab) => {
          // /analysis/TP-000123 도 AI분석 탭이 활성이어야 한다
          const active = pathname === tab.href || pathname.startsWith(`${tab.href}/`);
          return (
            <Link
              key={tab.href}
              href={tab.href}
              className={active ? "active" : ""}
              aria-current={active ? "page" : undefined}
              data-testid={`tab-${tab.href.slice(1)}`}
            >
              {tab.label}
            </Link>
          );
        })}
      </nav>

      <div className="shellbar-tools">
        <ShellStatus />
        <Link className="btn-primary btn-sm" href="/trades?new=1">
          <Plus size={14} /> 새 거래
        </Link>
        <span className="user-chip" title="KB 기업뱅킹 SSO 연동 전 데모 사용자">
          <span className="avatar">김</span>
          김하늘
        </span>
      </div>
    </header>
  );
}
