import Link from "next/link";

import { ApprovalQueue } from "../components/ApprovalQueue";

/**
 * 운영자 화면 — 승인 큐와 검증 현황.
 *
 * 원래 그래프 탭에 얹혀 있었는데, 거기는 "근거 그래프가 어떻게 생겼나"를 보는
 * 화면이라 수출입 담당자에게 검토 토큰 입력창부터 들이미는 꼴이었다. 그래서
 * 걷어낸 판단은 옳았다. 다만 **옮길 곳을 만들지 않아 파이프라인이 막혔다.**
 *
 * 고위험 사건(중앙은행 발표 등)은 자동 커밋되지 않고 이 큐로 온다. 큐가 비워지지
 * 않으면 사건이 커밋되지 않고, 사건이 없으면 거래 재평가도 일어나지 않는다.
 * 승인 API 는 살아 있었지만 화면이 없어서 10건이 그대로 쌓여 있었다.
 *
 * 전역 탭에는 넣지 않는다. 수출입 담당자가 일상적으로 올 화면이 아니고,
 * 탭에 걸면 "내가 눌러야 하는 것"으로 읽힌다. 그래프 탭에서 링크로만 들어온다.
 */
export const dynamic = "force-dynamic";

export default function ReviewPage() {
  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>운영자 검토</h1>
          <p>
            자동 커밋을 막아둔 변경 제안을 사람이 확정하는 자리입니다. 수출입 담당자용
            화면이 아닙니다. 승인해야 사건이 지식그래프에 반영되고 거래 위험이 재평가됩니다.
          </p>
        </div>
        <Link className="btn-secondary btn-sm" href="/graph">
          그래프로
        </Link>
      </div>

      <ApprovalQueue />
    </div>
  );
}
