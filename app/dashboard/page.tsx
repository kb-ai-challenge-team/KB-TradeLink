import Link from "next/link";

// 시장 신호 목록은 /market 과 같은 구현을 본다 — 복제하면 화면마다 다른 신호가 보인다
import { SignalDigest } from "../components/SignalDigest";
import { listDealSummaryRows } from "@/lib/deal/repository";
import { stateLabel } from "@/lib/deal/state-labels";
import { rankAttention, summarizeDeals } from "@/lib/deal/summary";
import { getCurrencyChartData } from "@/lib/fx/chart";
import { dashboardCurrencies } from "@/lib/fx/currencies";
import { amountLabel } from "@/lib/view/deal-view";

import { DirectionSummary, WeekDeadlines } from "./DashboardBlocks";
import { FxPanel } from "./FxPanel";

// 집계는 요청 시점의 거래 상태다. 빌드 타임에 굳으면 화면이 옛날 숫자를 말한다.
export const dynamic = "force-dynamic";

/** 최근 거래 블록에 쓸 건수. 목록 전체는 /trades 가 보여준다. */
const RECENT_LIMIT = 8;
/** 시장 신호 다이제스트 건수 — 전체는 /market 이 받는다. */
const SIGNAL_LIMIT = 4;

/**
 * 대시보드.
 *
 * "지금 무엇을 해야 하는가"에 답하는 화면이다. 왼쪽 열은 전체 규모(수출입 요약)로
 * 시작해 행동 순서로 내려간다 — 규모 → 막힌 거래 → 이번 주 기한 → 최근 손댄 거래.
 * 오른쪽 열은 행동이 아니라 배경(시장)이라 좁게 둔다.
 *
 * 근거 없는 값은 렌더링하지 않는다: 집계가 비면 0 을 찍지 않고 왜 비었는지를
 * 말로 쓴다. 특히 주의 목록이 비는 것은 나쁜 소식이 아니라 좋은 소식이므로
 * 경고처럼 보이는 빈 상태를 만들지 않는다.
 */
export default async function DashboardPage() {
  const rows = await listDealSummaryRows();

  /*
   * 환율 통화는 기본 목록 + 실제 등록된 거래의 계약통화다.
   * 거래 목록을 먼저 읽어야 어떤 통화를 조회할지 정해지므로 여기서만 순차적이다.
   * 통화별 조회는 병렬이고 30분 캐시를 타므로 왕복은 드물다.
   */
  const currencies = dashboardCurrencies(rows.map((r) => r.currency));
  const fxSeries = await Promise.all(currencies.map((spec) => getCurrencyChartData(spec)));

  const summary = summarizeDeals(rows);
  const attention = rankAttention(rows);
  // rows 는 updated_at DESC 정렬로 온다 (repository.listDealSummaryRows)
  const recent = rows.slice(0, RECENT_LIMIT);

  return (
    <div className="dash-grid">
      <div className="stack">
        {/* 전체 규모를 먼저 본 뒤 손봐야 할 거래로 내려간다 */}
        <DirectionSummary summary={summary} />

        <section className="card">
          <div className="card-head">
            <h2>주의가 필요한 거래</h2>
            {/* 목록은 상위 몇 건만 그리지만 건수는 전체다 — 잘린 길이를 건수로 쓰면 화면이 축소 보고를 한다 */}
            {attention.total > 0 ? <span className="foot-note">{attention.total}건</span> : null}
          </div>

          {attention.total === 0 ? (
            <p className="empty-note dash-list">
              지금 손봐야 할 거래는 없습니다. 하드 블록·서류 불일치·높은 위험이 새로 잡히면 이
              자리에 먼저 올라옵니다.
            </p>
          ) : (
            <>
              <ul className="attn-list dash-list">
                {attention.items.map((item) => (
                  <li key={item.dealId}>
                    <Link href={item.href}>
                      <span
                        className={`dot ${item.severity === "critical" ? "danger" : "caution"}`}
                      />
                      <strong>{item.companyName}</strong>
                      <span className="sub">{item.reason}</span>
                      <span className="amount">{item.dealId}</span>
                    </Link>
                  </li>
                ))}
              </ul>
              {attention.hidden > 0 ? (
                <p className="foot-note dash-list">
                  우선순위 상위 {attention.items.length}건만 표시했습니다 · 외 {attention.hidden}건은{" "}
                  <Link href="/trades">거래 목록</Link>에서 확인하세요.
                </p>
              ) : null}
            </>
          )}
        </section>

        <WeekDeadlines />

        <section className="card">
          <div className="card-head">
            <h2>최근 거래</h2>
            <Link className="btn-ghost btn-sm" href="/trades">
              전체 목록
            </Link>
          </div>

          {recent.length === 0 ? (
            <p className="empty-note dash-list">
              등록된 거래가 없습니다. 계약서를 올리거나 거래 조건을 입력하면 분석이 시작됩니다.
            </p>
          ) : (
            <ul className="attn-list dash-list">
              {recent.map((row) => (
                <li key={row.dealId}>
                  <Link href={`/analysis/${row.dealId}`}>
                    <strong>{row.companyName || row.dealId}</strong>
                    <span className="sub">
                      {row.country || "국가 미입력"} · {stateLabel(row.state)}
                    </span>
                    <span className="amount">{amountLabel(row.currency, row.amount)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <div className="stack">
        <section className="card">
          <div className="card-head">
            <h2>환율</h2>
            <Link className="btn-ghost btn-sm" href="/market">
              시장신호
            </Link>
          </div>
          {/* FxChart 는 데이터가 없으면 스스로 못 불러왔다고 그린다 —
              여기서 빈 축이나 0 을 대신 그리지 않는다.
              출처·공표기준일은 차트와 한 벌이다: 어디서 온 값인지, 언제 기준인지 없이
              환율 곡선만 그리면 사용자는 그것을 지금 시세로 읽는다. 다만 이 화면에는
              EvidenceProvider 가 없으므로(근거 드로어는 AI분석 탭의 장치다) <Cite> 가 붙지
              않는 FxOrigin·FxQuotePlain 을 쓴다. FxSource 와 같은 값·같은 출처 사전을 본다. */}
          <FxPanel series={fxSeries} />
        </section>

        <SignalDigest
          deals={rows}
          limit={SIGNAL_LIMIT}
          action={
            <Link className="btn-ghost btn-sm" href="/market">
              전체 신호
            </Link>
          }
        />
      </div>
    </div>
  );
}
