"use client";

import { X } from "lucide-react";
import { useEffect, type ReactNode } from "react";

/**
 * 오른쪽에서 열리는 상세 패널.
 *
 * 근거 드로어(EvidenceDrawer)가 이미 쓰던 동작을 그대로 따른다 — 배경을 누르면
 * 닫히고, Esc 로도 닫힌다. 이 앱에서 "더 보기"는 항상 오른쪽에서 나온다.
 *
 * 화면을 접어 넣을 때 지켜야 할 것: 사용자가 **직접 누른** 뒤에 생기는 스크롤은
 * 숨은 스크롤이 아니다. 반대로 누르지도 않았는데 잘려 있는 화면은 그 정보가
 * 없는 것으로 읽힌다. 그래서 본문은 한 화면에 두고 상세만 여기로 보낸다.
 */
export function SideDrawer({
  title,
  meta,
  onClose,
  width = 480,
  children,
}: {
  title: string;
  /** 제목 옆 작은 회색 글씨 (건수 등) */
  meta?: string;
  onClose: () => void;
  width?: number;
  children: ReactNode;
}) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      className="drawer-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <aside
        className="side-drawer"
        style={{ width }}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <div className="drawer-header">
          <h2>{title}</h2>
          {meta ? <span className="count">{meta}</span> : null}
          <button className="icon-button" onClick={onClose} aria-label="패널 닫기">
            <X size={19} />
          </button>
        </div>
        <div className="side-drawer-body">{children}</div>
      </aside>
    </div>
  );
}
