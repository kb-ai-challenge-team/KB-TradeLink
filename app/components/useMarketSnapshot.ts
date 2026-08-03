"use client";

import { useCallback, useEffect, useState } from "react";

import type { MarketSnapshot } from "@/lib/sources/market";

/**
 * `/api/market` 스냅샷 구독.
 *
 * 상태 스트립과 지원사업 목록이 같은 응답을 본다 — 한쪽만 갱신되면
 * "공고 5건"이라 써놓고 목록은 비어 있는 상태가 생긴다.
 * 서버가 5분 캐시를 들고 있으므로 컴포넌트별 호출은 사실상 캐시 조회다.
 */
export function useMarketSnapshot() {
  const [snapshot, setSnapshot] = useState<MarketSnapshot | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);

  const request = useCallback(async (force: boolean) => {
    const response = await fetch(`/api/market${force ? "?refresh=1" : ""}`);
    if (!response.ok) throw new Error(String(response.status));
    return (await response.json()) as MarketSnapshot;
  }, []);

  // 최초 조회는 마운트 후 비동기로만 상태를 건드린다.
  // 이 때문에 서버 렌더가 Comtrade·기업마당 응답을 기다리게 두지 않는다.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const next = await request(false);
        if (!cancelled) setSnapshot(next);
      } catch {
        // 실패해도 화면 본문은 그대로다 — 지어낸 값을 채우지 않는다
        if (!cancelled) setFailed(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [request]);

  const reload = useCallback(async () => {
    setBusy(true);
    try {
      setSnapshot(await request(true));
      setFailed(false);
      return true;
    } catch {
      setFailed(true);
      return false;
    } finally {
      setBusy(false);
    }
  }, [request]);

  return { snapshot, failed, busy, reload };
}
