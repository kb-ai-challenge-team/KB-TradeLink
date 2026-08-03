"use client";

import { X } from "lucide-react";
import type { ReactNode } from "react";

export function Modal({
  title,
  description,
  onClose,
  children,
  width = "wide",
}: {
  title: string;
  description?: string;
  onClose: () => void;
  children: ReactNode;
  width?: "narrow" | "wide" | "xwide";
}) {
  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        className={`modal-card ${width === "narrow" ? "modal-narrow" : width === "xwide" ? "modal-wide" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="modal-title"
      >
        <div className="modal-header">
          <div>
            <h2 id="modal-title">{title}</h2>
            {description ? <p>{description}</p> : null}
          </div>
          <button className="icon-button" onClick={onClose} aria-label="닫기">
            <X size={19} />
          </button>
        </div>
        {children}
      </section>
    </div>
  );
}
