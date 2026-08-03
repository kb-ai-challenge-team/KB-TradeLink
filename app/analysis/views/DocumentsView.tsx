"use client";

import { DocumentGuard } from "../../components/DocumentGuard";
import type { ViewContext } from "../types";

/** 서류 점검 */
export function DocumentsView({ twin, openConsult }: ViewContext) {
  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>서류 점검</h1>
          <p>
            규칙 기반 재계산과 문서 간 의미 비교 결과입니다. 은행의 최종 서류심사를 대체하지
            않습니다.
          </p>
        </div>
        <button className="btn-secondary" onClick={() => openConsult()}>
          전문가 검토 요청
        </button>
      </div>
      <DocumentGuard
        dealId={twin.identity.dealId}
        // 등록 때 올린 패키지가 그대로 워크벤치의 근거가 된다 (다시 올리지 않는다)
        documents={twin.documents ?? []}
        discrepancies={twin.discrepancies ?? []}
        onConsult={() => openConsult()}
      />
    </div>
  );
}
