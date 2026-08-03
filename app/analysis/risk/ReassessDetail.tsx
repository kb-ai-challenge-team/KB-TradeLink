"use client";

import { HarnessTrace } from "./HarnessTrace";
import { StageAnalogs } from "./StageAnalogs";
import { StageEvent } from "./StageEvent";
import { StageImpact } from "./StageImpact";
import type { DealReassessment } from "@/lib/tradegraph/types";

export function ReassessDetail({
  record,
  loading,
  error,
}: {
  record: DealReassessment | null;
  loading: boolean;
  error: string;
}) {
  if (error) return <p className="signal-empty">{error}</p>;
  if (loading) return <p className="signal-empty">재평가 상세를 불러오는 중입니다.</p>;
  if (!record) return null;

  /*
    ①②③ 은 읽는 순서다. 드로어 폭(880px)에서 가로 3분할을 하면 열 하나가
    280px 이 되어 문장이 다섯 줄로 접힌다 — 서사는 세로로 쌓고 폭을 다 준다.
  */
  return (
    <div className="reassess-detail">
      <StageEvent record={record} />
      <StageAnalogs record={record} />
      <StageImpact record={record} />
      <HarnessTrace record={record} />
    </div>
  );
}
