"use client";

import { FileSearch, X } from "lucide-react";
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";

import type { EvidenceEntry } from "@/lib/evidence/types";

/**
 * "화면의 모든 숫자를 클릭하면 출처와 기준시각이 나온다"
 * — 기획의 핵심 주장을 말이 아니라 동작으로 증명하는 장치.
 */

interface EvidenceContextValue {
  entries: EvidenceEntry[];
  /** 특정 근거만 강조해서 연다. 비우면 전체를 연다. */
  open: (ids?: string[]) => void;
  close: () => void;
  /** 챗이 런타임에 만든 근거를 추가 등록 */
  register: (entries: EvidenceEntry[]) => void;
  has: (id: string) => boolean;
}

const EvidenceContext = createContext<EvidenceContextValue | null>(null);

export function useEvidence(): EvidenceContextValue {
  const ctx = useContext(EvidenceContext);
  if (!ctx) throw new Error("useEvidence 는 EvidenceProvider 안에서만 쓸 수 있습니다.");
  return ctx;
}

export function EvidenceProvider({
  initial,
  children,
}: {
  initial: EvidenceEntry[];
  children: ReactNode;
}) {
  const [entries, setEntries] = useState<EvidenceEntry[]>(initial);
  const [focusIds, setFocusIds] = useState<string[] | null>(null);
  const [isOpen, setIsOpen] = useState(false);

  const open = useCallback((ids?: string[]) => {
    setFocusIds(ids && ids.length ? ids : null);
    setIsOpen(true);
  }, []);

  const close = useCallback(() => setIsOpen(false), []);

  const register = useCallback((incoming: EvidenceEntry[]) => {
    if (!incoming.length) return;
    setEntries((current) => {
      const merged = new Map(current.map((e) => [e.id, e]));
      for (const e of incoming) merged.set(e.id, e);
      return [...merged.values()];
    });
  }, []);

  const value = useMemo<EvidenceContextValue>(
    () => ({
      entries,
      open,
      close,
      register,
      has: (id: string) => entries.some((e) => e.id === id),
    }),
    [entries, open, close, register],
  );

  return (
    <EvidenceContext.Provider value={value}>
      {children}
      {isOpen ? <Drawer entries={entries} focusIds={focusIds} onClose={close} /> : null}
    </EvidenceContext.Provider>
  );
}

/**
 * 값을 근거에 연결한다.
 *   <Cite ids={["FX-SPOT"]}>1,433.10</Cite>
 *   <Cite ids={["SIM-HEDGE"]} />           ← 값 없이 버튼만
 *
 * 근거가 등록되지 않은 값은 클릭 가능하게 만들지 않는다 —
 * "클릭했는데 근거가 없다"가 가장 나쁜 경험이다.
 *
 * 칩은 실제 버튼처럼 보여야 한다. 회색 11px 글자에 점선만 그어두면
 * "누를 수 있는 것"으로 읽히지 않아 근거 자체가 없는 화면과 구분되지 않는다.
 */
export function Cite({
  ids,
  children,
  label,
}: {
  ids: string[];
  /** 없으면 칩만 단독 버튼으로 렌더링한다 */
  children?: ReactNode;
  label?: string;
}) {
  const { open, has } = useEvidence();
  const available = ids.filter(has);

  // 값 없이 쓰는 경우(<Cite ids={...} />)엔 근거가 없으면 아무것도 남기지 않는다
  if (available.length === 0) return <>{children}</>;

  const solo = children === undefined || children === null;

  return (
    <button
      type="button"
      className={solo ? "cite cite-solo" : "cite"}
      onClick={() => open(available)}
      aria-label={label ?? "이 값의 근거 보기"}
      title="근거 보기"
    >
      {children}
      <span className="cite-ref">
        <FileSearch size={13} aria-hidden="true" />
        {solo ? "근거 보기" : "근거"}
      </span>
    </button>
  );
}

function Drawer({
  entries,
  focusIds,
  onClose,
}: {
  entries: EvidenceEntry[];
  focusIds: string[] | null;
  onClose: () => void;
}) {
  const focused = focusIds ? entries.filter((e) => focusIds.includes(e.id)) : [];
  const rest = focusIds ? entries.filter((e) => !focusIds.includes(e.id)) : entries;

  const liveCount = entries.filter((e) => e.live).length;
  const fixtureCount = entries.length - liveCount;

  return (
    <div
      className="drawer-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <aside
        className="evidence-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby="evidence-title"
      >
        <div className="drawer-header">
          <h2 id="evidence-title">근거</h2>
          <span className="count">{entries.length}건</span>
          <button className="icon-button" onClick={onClose} aria-label="근거 패널 닫기">
            <X size={19} />
          </button>
        </div>

        <div className="evidence-status">
          <i className={`dot ${fixtureCount ? "caution" : "ok"}`} />
          <span>
            <strong>실데이터 {liveCount}건</strong>
            {fixtureCount ? ` · ${fixtureCount}건은 아직 시연 데이터입니다` : " · 모든 근거가 실데이터입니다"}
          </span>
        </div>

        <div className="evidence-list">
          {focused.map((item) => (
            <EvidenceCard key={item.id} item={item} highlighted />
          ))}
          {focused.length > 0 && rest.length > 0 ? (
            <p className="evidence-divider">다른 근거 {rest.length}건</p>
          ) : null}
          {rest.map((item) => (
            <EvidenceCard key={item.id} item={item} />
          ))}
        </div>

        <p className="evidence-footnote">
          근거가 없는 수치는 화면에 표시하지 않습니다. 상품 적격성·가격·승인은 각 근거에
          표시된 최종 확인기관의 판단 대상입니다.
        </p>
      </aside>
    </div>
  );
}

/**
 * 입력값 표시.
 * seed·연도처럼 식별자 성격의 정수는 천단위 구분을 넣으면 안 되고(20,260,803),
 * 스케일 계수는 소수를 잘라내면 안 된다(1.0052 → 1.005).
 */
function formatInput(key: string, value: string | number): string {
  if (typeof value === "string") return value;
  if (/시드|seed|연도|year/i.test(key)) return String(value);
  if (!Number.isInteger(value)) {
    return value.toLocaleString("en-US", { maximumFractionDigits: 4 });
  }
  return value.toLocaleString("en-US");
}

function EvidenceCard({
  item,
  highlighted = false,
}: {
  item: EvidenceEntry;
  highlighted?: boolean;
}) {
  const stale = !item.quality.includes("정상");

  return (
    <article className={highlighted ? "evidence-card focused" : "evidence-card"}>
      {/*
        내부 식별자(FX-SPOT·SIM-HEDGE…)는 화면에 쓰지 않는다.
        근거를 읽는 사람에게는 의미가 없고, 내부 구조만 드러낸다.
        데이터에는 남겨 두고(테스트·단건 조회가 쓴다) 표기에서만 뺀다.
      */}
      <div className="evidence-top">
        <span className="evidence-source">{item.source}</span>
        <span className="evidence-asof">{item.asOf}</span>
      </div>

      <strong className="claim">{item.title}</strong>
      <p>{item.summary}</p>

      {item.formula ? (
        <pre className="evidence-formula">
          <span className="formula-label">계산식</span>
          {item.formula}
        </pre>
      ) : null}

      {item.snippet ? <pre className="evidence-snippet">{item.snippet}</pre> : null}

      {item.inputs ? (
        <dl className="evidence-inputs">
          {Object.entries(item.inputs).map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{formatInput(k, v)}</dd>
            </div>
          ))}
        </dl>
      ) : null}

      {item.clauseRef ? <p className="evidence-clause">{item.clauseRef}</p> : null}

      <div className="evidence-meta">
        <i className={`dot ${stale ? "caution" : "ok"}`} />
        <span className={stale ? "stale" : undefined}>{item.quality}</span>
        <span>· {item.live ? "실데이터" : "시연 데이터"}</span>
      </div>

      {item.finalAuthority ? (
        <p className="evidence-authority">최종 확인 · {item.finalAuthority}</p>
      ) : null}
    </article>
  );
}
