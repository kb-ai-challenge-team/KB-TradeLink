"use client";

import { ArrowDownRight, ArrowUpRight, Minus } from "lucide-react";

/**
 * 위험 변화 배지 — 직전 재계산 대비.
 *
 * null 이면 **아무것도 렌더하지 않는다.** 비교할 이전 값이 없거나 어느 한쪽이
 * 보류였다는 뜻인데, 그 자리에 "0"을 찍으면 "변화 없음"으로 읽힌다.
 * 이 서비스의 abstain 원칙이 화면에서도 그대로 지켜져야 한다.
 */
export function DeltaBadge({
  delta,
  previousAt,
}: {
  delta: number | null;
  previousAt?: string | null;
}) {
  if (delta === null || !Number.isFinite(delta)) return null;

  const rounded = Math.round(delta * 10) / 10;
  const direction = rounded > 0.05 ? "up" : rounded < -0.05 ? "down" : "flat";
  const Icon = direction === "up" ? ArrowUpRight : direction === "down" ? ArrowDownRight : Minus;
  const when = previousAt
    ? new Date(previousAt).toLocaleString("ko-KR", { month: "numeric", day: "numeric" })
    : null;

  return (
    <span
      className={`delta-badge delta-${direction}`}
      title={when ? `${when} 재계산 대비` : "직전 재계산 대비"}
    >
      <Icon size={12} aria-hidden />
      {rounded > 0 ? "+" : ""}
      {rounded}
    </span>
  );
}
