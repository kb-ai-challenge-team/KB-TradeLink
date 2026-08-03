import Link from "next/link";
import type { ReactNode } from "react";

import { listSignals } from "@/lib/tradegraph/repository";
import type { TradeGraphSignal } from "@/lib/tradegraph/types";

/**
 * 시장 신호 다이제스트.
 *
 * 전 거래에 걸린 신호를 제목 한 줄로만 보여준다. 카드 6구획(사실·해석·위험 구간·
 * 조기경보·영향·권고)은 판단을 내리는 화면의 것이고, 여기는 "가서 볼 것이 있는가"만
 * 답하면 된다. 자세한 내용은 각 거래의 AI분석에서 SignalFeed 로 읽는다.
 *
 * 대시보드와 시장신호 탭이 **같은 구현**을 본다. 목록이 둘로 갈라지면 한쪽만 고친
 * 순간 같은 신호가 화면마다 다르게 보인다.
 *
 * 조회 실패는 빈 목록으로 뭉개지 않는다 — 신호가 없는 것과 못 읽은 것은 다르다.
 */

export interface SignalDigestDeal {
  dealId: string;
  companyName: string;
}

export async function SignalDigest({
  deals,
  limit,
  action,
}: {
  /** 신호의 dealId 를 기업명으로 바꾸기 위한 목록. 없는 거래는 거래번호로 남긴다. */
  deals: SignalDigestDeal[];
  /** 표시 건수 상한. 없으면 전부 보여준다. 자를 때는 몇 건을 잘랐는지 밝힌다. */
  limit?: number;
  /** 카드 머리 오른쪽에 놓을 링크 등 */
  action?: ReactNode;
}) {
  let signals: TradeGraphSignal[] | null = null;
  try {
    signals = await listSignals();
  } catch {
    signals = null;
  }

  const nameOf = new Map(deals.map((deal) => [deal.dealId, deal.companyName]));
  const shown = limit === undefined ? (signals ?? []) : (signals ?? []).slice(0, limit);
  const hidden = (signals?.length ?? 0) - shown.length;

  return (
    <section className="card">
      <div className="card-head">
        <h2>시장 신호</h2>
        {action ?? (signals && signals.length > 0 ? (
          <span className="foot-note">{signals.length}건</span>
        ) : null)}
      </div>

      {signals === null ? (
        <p className="empty-note dash-list">신호를 불러오지 못했습니다.</p>
      ) : signals.length === 0 ? (
        <p className="empty-note dash-list">
          검증을 통과한 신호가 아직 없습니다. 빈 목록은 &ldquo;위험이 없다&rdquo;가 아니라
          &ldquo;아직 판단할 근거가 없다&rdquo;는 뜻입니다.
        </p>
      ) : (
        <ul className="attn-list dash-list">
          {shown.map((signal) => {
            const row = (
              <>
                <span className={`dot ${signalTone(signal.severity)}`} />
                <span className="stack-cell">
                  <strong>{signal.title}</strong>
                  <span className="sub">
                    {signal.dealId ? `${nameOf.get(signal.dealId) ?? signal.dealId} · ` : ""}
                    {signal.asOf.slice(0, 10)}
                  </span>
                </span>
              </>
            );
            return (
              <li key={signal.signalId}>
                {/* 거래에 걸리지 않은 신호(금리·고용지표 등)는 들어갈 화면이 없다.
                    누를 수 있는 것처럼 보이게 두면 눌러도 아무 일이 없는 링크가 된다. */}
                {signal.dealId ? (
                  <Link href={`/analysis/${signal.dealId}`}>{row}</Link>
                ) : (
                  <span className="attn-row">{row}</span>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {/* 조용한 잘림은 금지 — 몇 건을 안 보여줬는지 말한다 */}
      {hidden > 0 ? (
        <p className="foot-note dash-list">신호 {hidden}건은 여기에 표시하지 않았습니다.</p>
      ) : null}
    </section>
  );
}

/** watch·low 는 색을 주지 않는다 — 기본 회색 점이 "참고"의 정확한 무게다. */
function signalTone(severity: TradeGraphSignal["severity"]): string {
  if (severity === "critical") return "danger";
  if (severity === "caution") return "caution";
  return "";
}
