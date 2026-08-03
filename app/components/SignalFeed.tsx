"use client";

import { AlertTriangle, CalendarClock, CircleHelp, RefreshCw, TrendingUp } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { Cite } from "./EvidenceDrawer";

/**
 * 시장 신호 — Event-to-Deal Impact 카드.
 *
 * 일반 뉴스 피드가 아니다. **이 거래와 연결된 것만** 보여준다.
 * 그래서 dealId 가 필수다 — 어떤 거래인지 모르는 채로 "위험이 커졌다"고 말하지 않는다.
 *
 * 카드 내부는 6구획으로 고정한다:
 *   사실 · 해석 · 위험 구간 · 조기경보 · 내 거래 영향 · 권고 행동.
 * "모델 결과"를 위험 구간과 조기경보로 나눈 이유는 둘이 서로 다른 측정 결과를
 * 근거로 삼기 때문이다 — 분포에는 유사사건이 기여하지 않고(반증됨), 유사사건은
 * 구간 확대·보류 판정에만 쓰인다. 한 칸에 두면 분포에 기여한 것처럼 읽힌다.
 * 사실과 해석과 모델 출력이 한 문단에 섞이면 사용자는 무엇이 확인된 것이고
 * 무엇이 추정인지 구분할 수 없다 (기획서 10장 UI 표현 원칙).
 *
 * 근거는 새로 만들지 않고 기존 `<Cite>` → EvidenceDrawer 를 그대로 탄다.
 */

type SignalStatus = "confirmed" | "conditional" | "abstained";
type SignalSeverity = "low" | "watch" | "caution" | "critical";

interface Signal {
  signalId: string;
  signalType: string;
  title: string;
  severity: SignalSeverity;
  createdAt: string;
  asOf: string;
  eventId: string | null;
  dealId: string | null;
  fact: string;
  /** 옛 신호는 이 한 칸만 갖고 있다. 새 신호는 riskRange·earlyWarning 으로 나뉜다. */
  modelResult: string;
  riskRange?: string | null;
  earlyWarning?: string | null;
  interpretation: string;
  dealImpact: string;
  recommendedActions: string[];
  evidenceIds: string[];
  confidence: number;
  status: SignalStatus;
  abstainReason?: string | null;
}

/** 카드 유형 5종 (기획서 10장). 보류는 별도 유형이지 오류가 아니다. */
const TYPE_META: Record<string, { label: string; icon: typeof TrendingUp }> = {
  occurred_event: { label: "발생 확인", icon: AlertTriangle },
  scheduled_event: { label: "향후 일정", icon: CalendarClock },
  model_outlook: { label: "모델 전망", icon: TrendingUp },
  conditional_scenario: { label: "조건부 시나리오", icon: TrendingUp },
  abstention: { label: "판단 보류", icon: CircleHelp },
};

const SEVERITY_LABEL: Record<SignalSeverity, string> = {
  critical: "즉시 확인",
  caution: "주의",
  watch: "관찰",
  low: "참고",
};

function fmtWhen(value: string): string {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return value;
  return new Date(parsed).toLocaleString("ko-KR", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function Slot({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="signal-slot">
      <span className="signal-slot-label">{label}</span>
      <p>{children}</p>
    </div>
  );
}

/**
 * 접힌 줄에 쓸 식별 문구.
 *
 * 제목은 못 쓴다 — 이 거래의 신호 12건이 전부 "판단 보류 · 원·달러 하단
 * 수취위험 점검"으로 같은 문장을 갖는다(생성 규칙이 축과 방향으로만 짓는다).
 * 서로 다른 것은 어떤 사건을 보고 그렇게 판정했느냐이고, 그건 사실 칸의 첫
 * 문장에 있다. **사실만** 쓴다 — 해석·모델 출력을 여기 섞으면 접힌 줄이
 * 무엇이 확인된 것이고 무엇이 추정인지 구분할 수 없는 한 문단이 된다.
 */
function factLead(fact: string): string {
  const trimmed = fact.trim();
  if (!trimmed) return "사실 문장이 기록되지 않았습니다";
  const [first] = trimmed.split(/(?<=[.?!])\s+/);
  return (first ?? trimmed).replace(/\.$/, "");
}

function SignalCard({
  signal,
  open,
  onToggle,
}: {
  signal: Signal;
  open: boolean;
  onToggle: (open: boolean) => void;
}) {
  const meta = TYPE_META[signal.signalType] ?? TYPE_META.model_outlook;
  const Icon = meta.icon;
  const abstained = signal.status === "abstained";

  return (
    <details
      className={`card signal-card${abstained ? " signal-abstained" : ""}`}
      data-severity={signal.severity}
      open={open}
      onToggle={(event) => onToggle(event.currentTarget.open)}
    >
      {/*
        접힌 줄에도 판정(유형·심각도)과 시각·신뢰도는 남는다. 무엇을 근거로
        그렇게 판정했는지(사실)까지 한 줄에 있으면 열어보지 않고도 목록을
        훑을 수 있다. 6구획은 펼쳤을 때 그대로다.
      */}
      <summary className="signal-row">
        <Icon size={15} aria-hidden />
        <span className="signal-type">{meta.label}</span>
        <span className={`signal-sev sev-${signal.severity}`}>
          {SEVERITY_LABEL[signal.severity]}
        </span>
        <span className="signal-lead">{factLead(signal.fact)}</span>
        <span className="signal-when">{fmtWhen(signal.asOf)}</span>
        <span className="signal-conf">신뢰도 {(signal.confidence * 100).toFixed(0)}%</span>
      </summary>

      <h3>{signal.title}</h3>

      {/* 보류는 실패가 아니라 정상 결과다. 사유를 맨 위에 그대로 보여준다. */}
      {abstained && signal.abstainReason ? (
        <p className="signal-abstain-reason">{signal.abstainReason}</p>
      ) : null}

      {/*
        "모델 결과" 한 칸을 위험 구간·조기경보로 나눈다. 유사사건은 분포에서
        가중치 0 이고 구간 확대·보류 판정에만 쓰이는데, 한 문단에 섞여 있으면
        분포에 기여한 것처럼 읽힌다. 저장된 옛 신호는 나뉜 값이 없으므로
        기존 한 칸으로 되돌아간다 — 빈 칸을 그리지 않는다.
      */}
      <div className="signal-slots">
        <Slot label="사실">{signal.fact}</Slot>
        <Slot label="해석">{signal.interpretation}</Slot>
        {signal.riskRange || signal.earlyWarning ? (
          <>
            {signal.riskRange ? <Slot label="위험 구간">{signal.riskRange}</Slot> : null}
            {signal.earlyWarning ? (
              <Slot label="조기경보">{signal.earlyWarning}</Slot>
            ) : null}
          </>
        ) : (
          <Slot label="모델 결과">{signal.modelResult}</Slot>
        )}
        <Slot label="내 거래 영향">{signal.dealImpact}</Slot>

        {/* 권고 행동도 같은 격자 안에 둔다 — 밖으로 빼면 마지막 줄 오른쪽 절반이
            통째로 비어 카드가 이유 없이 60px 길어졌다. 구획은 여전히 여섯이다. */}
        {signal.recommendedActions.length > 0 ? (
          <div className="signal-slot">
            <span className="signal-slot-label">권고 행동</span>
            <ul className="signal-actions">
              {signal.recommendedActions.map((action) => (
                <li key={action}>{action}</li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>

      <footer className="signal-foot">
        <Cite ids={signal.evidenceIds} label="근거" />
        <span className="signal-conf">
          신뢰도 {(signal.confidence * 100).toFixed(0)}%
        </span>
      </footer>
    </details>
  );
}

/**
 * 운영자 패널(승인 큐 · 검증 현황)은 여기 없다. 그래프 탭이 가져갔다.
 *
 * 둘 다 이 거래가 아니라 시스템 전역에 대한 것이라, 수출입 담당자가 보는
 * 서브탭에 두면 "내 거래 신호"를 보러 온 사람에게 검토 토큰 입력창부터
 * 들이미는 화면이 된다. 같은 구현을 app/graph/page.tsx 가 그대로 쓴다.
 */
export function SignalFeed({ dealId }: { dealId: string }) {
  const [signals, setSignals] = useState<Signal[] | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  /**
   * 펼쳐 둔 신호.
   *
   * 카드 하나가 460px 이라 열두 건을 다 펼치면 6,200px — 일곱 화면이다. 기본은
   * 접어 두되 **가장 최근 한 건은 펼친 채로** 시작한다. 빈 목록으로 시작하면
   * "신호가 있는데 아무것도 안 보이는" 화면이 되고, 그건 신호가 없는 화면과
   * 구분되지 않는다.
   *
   * 재조회(SSE·새로고침)가 이 집합을 건드리지 않는다 — 읽던 카드가 스스로
   * 접히면 사용자는 자기가 무엇을 읽고 있었는지 잃는다. 새로 도착한 신호를
   * 대신 펼치지도 않는다: 화면을 읽는 중에 내용이 움직이는 것이 더 나쁘다.
   */
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const seeded = useRef(false);
  /** 새로고침 버튼이 effect 를 다시 돌리기 위한 카운터 */
  const [reloadKey, setReloadKey] = useState(0);
  /** SSE 연결 상태. 끊겼으면 화면이 실시간이라고 주장하지 않는다. */
  const [streamLive, setStreamLive] = useState(false);

  // 조회는 전부 effect 안에서 끝낸다. 상태 갱신은 await 뒤에만 일어나며,
  // 응답이 늦게 도착해도 cancelled 로 버려 사라진 거래의 결과가 화면에 남지 않는다.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch(
          `/api/tradegraph/signals?dealId=${encodeURIComponent(dealId)}`,
          { cache: "no-store" },
        );
        const body = (await response.json()) as {
          data?: { signals?: Signal[] };
          abstainReason?: string | null;
        };
        if (cancelled) return;
        if (!response.ok) {
          throw new Error(body.abstainReason ?? "신호를 불러오지 못했습니다.");
        }
        setError("");
        const incoming = body.data?.signals ?? [];
        setSignals(incoming);
        // 첫 조회에서만 최신 한 건을 펼친다. 이후 재조회는 사용자의 접기/펼치기를 건드리지 않는다.
        if (!seeded.current && incoming.length > 0) {
          seeded.current = true;
          setExpanded(new Set([incoming[0].signalId]));
        }
      } catch (cause) {
        if (cancelled) return;
        setError(cause instanceof Error ? cause.message : String(cause));
        setSignals([]);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [dealId, reloadKey]);

  const refresh = useCallback(() => {
    setLoading(true);
    setReloadKey((key) => key + 1);
  }, []);

  const toggle = useCallback((signalId: string, open: boolean) => {
    setExpanded((current) => {
      if (current.has(signalId) === open) return current;
      const next = new Set(current);
      if (open) next.add(signalId);
      else next.delete(signalId);
      return next;
    });
  }, []);

  /**
   * 실시간 구독 (기획서 07장의 SSE 4종).
   *
   * 이벤트 페이로드로 화면을 직접 그리지 않는다 — 서버가 보낸 데이터를 믿고
   * 렌더하면 화면과 DB 가 갈라진다. **다시 읽어오라는 신호로만** 쓴다.
   * 그래서 여기서 하는 일은 reloadKey 를 올리는 것뿐이다.
   *
   * 연결이 끊기면 브라우저가 알아서 재접속한다. 끊긴 동안의 변경은
   * 재접속 직후의 재조회가 흡수하므로 별도 복구 로직을 두지 않는다.
   */
  useEffect(() => {
    const source = new EventSource("/api/tradegraph/stream");
    const bump = () => setReloadKey((key) => key + 1);
    const events = [
      "risk_signal_created",
      "deal_risk_updated",
      "forecast_updated",
      "knowledge_update_committed",
    ];
    for (const name of events) source.addEventListener(name, bump);
    source.addEventListener("connected", () => setStreamLive(true));
    source.onerror = () => setStreamLive(false);
    return () => {
      for (const name of events) source.removeEventListener(name, bump);
      source.close();
    };
  }, []);

  const list = signals ?? [];
  const allOpen = list.length > 0 && list.every((s) => expanded.has(s.signalId));

  return (
    <section className="signal-feed" aria-label="시장 신호">
      <div className="card-head signal-feed-head">
        <div>
          <h2>
            시장 신호
            {list.length > 0 ? <span className="signal-count">{list.length}건</span> : null}
          </h2>
          <p className="muted">
            이 거래의 통화·결제일·순노출과 연결된 사건만 표시합니다. 시장의 방향을
            예측하지 않으며, 검증을 통과한 공식 발표만 카드가 됩니다.
          </p>
        </div>
        <div className="signal-feed-tools">
          <span className={`stream-dot${streamLive ? " stream-live" : ""}`}>
            {streamLive ? "실시간 연결됨" : "수동 새로고침"}
          </span>
          {list.length > 1 ? (
            <button
              className="btn-ghost btn-sm"
              onClick={() =>
                setExpanded(allOpen ? new Set() : new Set(list.map((s) => s.signalId)))
              }
            >
              {allOpen ? "모두 접기" : "모두 펼치기"}
            </button>
          ) : null}
          <button className="btn-ghost btn-sm" onClick={refresh} disabled={loading}>
            <RefreshCw size={14} aria-hidden /> {loading ? "확인 중" : "새로고침"}
          </button>
        </div>
      </div>

      {error ? <p className="signal-empty">{error}</p> : null}

      {signals !== null && signals.length === 0 && !error ? (
        <p className="signal-empty">
          이 거래와 연결된 신호가 아직 없습니다. 공식 발표가 수집되고 검증을 통과하면
          여기에 쌓입니다 — 빈 화면은 &ldquo;위험이 없다&rdquo;는 뜻이 아니라
          &ldquo;아직 판단할 근거가 없다&rdquo;는 뜻입니다.
        </p>
      ) : null}

      {list.map((signal) => (
        <SignalCard
          key={signal.signalId}
          signal={signal}
          open={expanded.has(signal.signalId)}
          onToggle={(next) => toggle(signal.signalId, next)}
        />
      ))}
    </section>
  );
}
