"use client";

import { LockKeyhole } from "lucide-react";

import { useEvidence } from "../../components/EvidenceDrawer";
import { FinanceNavigator } from "../../components/FinanceNavigator";
import { SupportPrograms } from "../../components/SupportPrograms";
import type { ViewContext } from "../types";

/** 금융 추천 */
export function FinanceView(ctx: ViewContext) {
  const { twin, candidates, hardBlocks, locked, openConsult } = ctx;
  // 근거 드로어는 Provider 가 이미 트리 위에 있다 — 값을 뷰까지 흘려보낼 이유가 없다
  const { open: openEvidence } = useEvidence();

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>금융 추천</h1>
          <p>적격 후보와 배제된 후보를 사유와 함께 보여줍니다. 승인 가능성을 단정하지 않습니다.</p>
        </div>
        <button className="btn-secondary" onClick={() => openConsult()}>
          전문가에게 묻기
        </button>
      </div>
      {/* 하드블록 상태에서는 후보를 화면에서 물리적으로 잠근다 */}
      {locked ? (
        <section className="lock-overlay-wrap">
          <div className="lock-ghost" aria-hidden="true">
            <FinanceNavigator dealId={twin.identity.dealId} initial={candidates} />
          </div>
          <div className="lock-card">
            <LockKeyhole size={20} strokeWidth={1.5} />
            <strong>확인 항목이 발견되어 상품 추천을 잠갔습니다</strong>
            <p>{hardBlocks.map((b) => b.message).join(" · ")}</p>
            <div className="lock-actions">
              <button className="btn-primary" onClick={() => openConsult()}>
                확인 절차 안내
              </button>
              <button className="link-dotted" onClick={() => openEvidence()}>
                일치 근거 보기
              </button>
            </div>
          </div>
        </section>
      ) : (
        <FinanceNavigator
          dealId={twin.identity.dealId}
          initial={candidates}
          onConsult={() => openConsult()}
          onEvidence={() => openEvidence()}
        />
      )}
      {/* 하드블록으로 상품 추천이 잠겨도 정책자금은 별도 트랙이라 그대로 보여준다 */}
      <SupportPrograms />
    </div>
  );
}
