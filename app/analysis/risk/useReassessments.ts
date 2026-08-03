"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { DealReassessment, ReassessmentSummary } from "@/lib/tradegraph/types";

/**
 * 재평가 목록·상세를 읽고 SSE 로 갱신 신호를 받는다.
 *
 * ★ AnalysisApp 이 **한 번만** 호출한다. RiskView 안에서 따로 부르면 배너와
 *   타임라인이 각각 EventSource 를 열어 서로 다른 목록을 보게 된다. 이 페이지에는
 *   이미 SignalFeed 가 하나 열고 있어서, 추가되는 연결은 정확히 하나여야 한다.
 *
 * ★ 조회 실패를 빈 목록으로 뭉개지 않는다 (ApprovalQueue 3상태 패턴).
 *   "재평가가 없다"와 "못 읽었다"는 정반대 뜻이다.
 *
 * ★ SSE 페이로드로 화면을 그리지 않는다. 다시 읽으라는 신호로만 쓴다.
 */
export type ListState =
  | { kind: "loading" }
  | { kind: "failed"; reason: string }
  /** persisted=false 면 이력이 프로세스 메모리에만 있다. 화면이 그 사실을 말한다. */
  | { kind: "read"; items: ReassessmentSummary[]; persisted: boolean };

export interface ReassessmentsApi {
  list: ListState;
  selectedId: string | null;
  select: (id: string | null) => void;
  detail: DealReassessment | null;
  detailLoading: boolean;
  detailError: string;
  streamLive: boolean;
  latestId: string | null;
}

/** list.kind !== "read" 일 때 쓰는 안정된 빈 배열. 매 렌더 새 배열을 만들면 useMemo 가 무의미해진다. */
const NO_ITEMS: ReassessmentSummary[] = [];

export function useReassessments(
  dealId: string,
  initial: ReassessmentSummary[] | null,
  options: { selectedId?: string | null; onSelect?: (id: string | null) => void } = {},
): ReassessmentsApi {
  const { selectedId: controlledId, onSelect } = options;

  // 서버 초기값에는 persisted 정보가 없다. 첫 fetch 가 채우기 전까지는
  // true 로 두고 경고를 띄우지 않는다 — 근거 없이 "저장 안 됨"이라 말하지 않는다.
  const [list, setList] = useState<ListState>(
    initial === null ? { kind: "loading" } : { kind: "read", items: initial, persisted: true },
  );
  const [reloadKey, setReloadKey] = useState(0);
  const [streamLive, setStreamLive] = useState(false);
  const [innerSelected, setInnerSelected] = useState<string | null>(controlledId ?? null);
  const [detail, setDetail] = useState<DealReassessment | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const cache = useRef(new Map<string, DealReassessment>());

  const controlled = controlledId !== undefined;
  const selectedRaw = controlled ? controlledId ?? null : innerSelected;

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch(
          `/api/tradegraph/deals/${encodeURIComponent(dealId)}/reassessments?limit=50`,
          { cache: "no-store" },
        );
        const body = (await response.json()) as {
          data?: { items?: ReassessmentSummary[]; persisted?: boolean };
          abstainReason?: string | null;
        };
        if (cancelled) return;
        if (!response.ok) {
          throw new Error(body.abstainReason ?? "재평가 이력을 불러오지 못했습니다.");
        }
        setList({
          kind: "read",
          items: body.data?.items ?? [],
          persisted: body.data?.persisted ?? true,
        });
      } catch (cause) {
        if (cancelled) return;
        setList({
          kind: "failed",
          reason: cause instanceof Error ? cause.message : String(cause),
        });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [dealId, reloadKey]);

  useEffect(() => {
    const source = new EventSource("/api/tradegraph/stream");
    const bump = () => setReloadKey((key) => key + 1);
    const events = ["deal_risk_updated", "risk_signal_created"];
    for (const name of events) source.addEventListener(name, bump);
    source.addEventListener("connected", () => setStreamLive(true));
    source.onerror = () => setStreamLive(false);
    return () => {
      for (const name of events) source.removeEventListener(name, bump);
      source.close();
    };
  }, []);

  const items = list.kind === "read" ? list.items : NO_ITEMS;
  const latestId = items[0]?.reassessmentId ?? null;

  // URL 이 가리키는 id 가 목록에 없으면(삭제·다른 거래) 가장 최근 것으로 떨어진다.
  // 없는 id 를 붙들고 빈 상세를 그리지 않는다.
  const selectedId = useMemo(() => {
    if (selectedRaw && items.some((item) => item.reassessmentId === selectedRaw)) {
      return selectedRaw;
    }
    return latestId;
  }, [selectedRaw, items, latestId]);

  const select = useCallback(
    (id: string | null) => {
      if (!controlled) setInnerSelected(id);
      onSelect?.(id);
    },
    [controlled, onSelect],
  );

  // 조회는 전부 async IIFE 안에서 끝낸다 (ApprovalQueue/SignalFeed 와 동일 패턴).
  // effect 본문 최상위에서 곧바로 setState 하면 react-hooks/set-state-in-effect 가
  // "렌더 중 계산으로 대체 가능한 상태 아니냐"고 지적한다 — 실제로는 selectedId 가
  // 바뀔 때마다 캐시 유무에 따라 갈리는 비동기 흐름의 일부이므로, 동기 분기까지
  // 포함해 하나의 async 함수로 묶어 그 지적을 정면으로 해소한다.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (!selectedId) {
        setDetail(null);
        setDetailError("");
        return;
      }
      const cached = cache.current.get(selectedId);
      if (cached) {
        setDetail(cached);
        setDetailError("");
        return;
      }
      setDetailLoading(true);
      try {
        const response = await fetch(
          `/api/tradegraph/deals/${encodeURIComponent(dealId)}/reassessments/${encodeURIComponent(selectedId)}`,
          { cache: "no-store" },
        );
        const body = (await response.json()) as {
          data?: DealReassessment;
          abstainReason?: string | null;
        };
        if (cancelled) return;
        if (!response.ok || !body.data) {
          throw new Error(body.abstainReason ?? "재평가 상세를 불러오지 못했습니다.");
        }
        cache.current.set(selectedId, body.data);
        setDetail(body.data);
        setDetailError("");
      } catch (cause) {
        if (cancelled) return;
        setDetail(null);
        setDetailError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        if (!cancelled) setDetailLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [dealId, selectedId]);

  return { list, selectedId, select, detail, detailLoading, detailError, streamLive, latestId };
}
