"use client";

import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  Loader2,
  ShieldQuestion,
  XCircle,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";

/**
 * 승인 큐 — 하네스가 만든 변경 제안을 사람이 확정한다.
 *
 * 하네스는 30분마다 공식 관측을 사건화하지만, 자동 커밋 문턱에 못 미치거나
 * 고위험으로 분류된 제안은 여기로 온다(설계된 human-in-the-loop).
 * 승인 화면이 없으면 큐만 쌓이고 흐름이 여기서 멈춘다 — 실제로 멈춰 있었다.
 *
 * ★ 검토 토큰 게이트를 걷어냈다 (운영 판단).
 *   원래는 토큰을 입력해야 큐가 열렸다. 그런데 이 앱은 공개 IP 에 인증이 전혀
 *   없어서 — 거래 생성·삭제도 인증 없이 된다 — 검토 토큰만 홀로 잠겨 있었고,
 *   그 결과 아무도 큐를 열지 못해 제안 10건이 쌓인 채 파이프라인이 멈췄다.
 *   게이트를 열어 흐르게 한다. 대신 서버가 감사 기록에 거짓말을 남기지 않는다:
 *   토큰 없이 승인하면 reviewerId 가 `operator:unauthenticated` 로 남는다.
 *   앱 전체에 SSO 가 붙으면 게이트를 되돌린다.
 *
 * ★ 읽지 못한 큐를 "빈 큐"로 그리지 않는다.
 *   이전 구현은 `items ?? []` 로 세 가지 서로 다른 사실을 하나로 뭉갰다:
 *   아직 인증하지 않았다 / 읽지 못했다 / 읽었더니 0건이다. 그 결과 잘못된 토큰을
 *   넣으면 "승인 대기 0건 · 확정할 제안이 없습니다" 와 인증 오류가 동시에 떴고,
 *   5xx 는 오류 한 줄도 없이 0 으로 보였다. 실제 큐에는 10건이 있었다.
 *   "확인할 것이 없다"는 화면에서 가장 위험한 거짓말이라 상태를 셋으로 나눠 둔다.
 */

interface Proposal {
  mutationId: string;
  operation: string;
  confidence: number;
  riskLevel: string | null;
  validationStatus: string;
  /** commitProposal 이 실제로 요구하는 것 — 하나라도 false 면 커밋되지 않는다 */
  validationChecks?: Record<string, boolean>;
  evidenceIds: string[];
  payload?: { event?: { title?: string; eventType?: string; releasedAt?: string } };
  review?: { queuedAt?: string };
}

const CHECK_LABEL: Record<string, string> = {
  shaclEventShape: "사건 형식",
  evidence: "근거 결합",
  temporal: "시간 정합성",
  layerSeparation: "계층 분리",
  factInterpretationSeparation: "사실·해석 분리",
  duplicateFree: "중복 없음",
  conflictFree: "충돌 없음",
};

/**
 * 승인을 막는 진짜 조건.
 *
 * validationStatus 만 보고 버튼을 열어두면 안 된다. commitProposal 은
 * `Object.values(validationChecks).every(Boolean)` 을 요구하므로, status 가
 * valid 여도 검사 하나가 false 면 커밋이 거부되고 제안은 큐로 되돌아온다.
 * 그러면 화면에서는 **버튼이 눌리는데 아무 일도 일어나지 않는 것처럼** 보인다
 * (2026-08-01 VIX 제안이 정확히 이랬다). 막는 이유를 이름으로 돌려준다.
 */
function blockingChecks(proposal: Proposal): string[] {
  if (proposal.validationStatus !== "valid") return ["검증 미통과"];
  const checks = proposal.validationChecks;
  if (!checks) return [];
  return Object.entries(checks)
    .filter(([, passed]) => !passed)
    .map(([key]) => CHECK_LABEL[key] ?? key);
}

interface Item {
  proposal: Proposal;
  runId: string | null;
  artifactId: string;
  runStatus: string | null;
}

/**
 * 큐를 읽는 시도의 결과. 건수는 `read` 에만 있다 — 다른 상태에서 건수를 말할
 * 방법이 타입 수준에서 없어야 실수로 0 을 찍지 않는다.
 */
/**
 * 세 상태를 뭉개지 않는다: 읽는 중 / 읽지 못함 / 읽었더니 N건.
 * "읽지 못함"을 0건으로 그리면 "확인할 것이 없다"는 가장 위험한 거짓말이 된다.
 */
type QueueState =
  | { kind: "loading" }
  | { kind: "failed"; reason: string }
  | { kind: "read"; items: Item[] };

/** tradeGraphError 는 봉투 안에 { error: { code, message } } 를 넣는다 */
function failureReason(body: unknown, status: number): string {
  const message = (body as { data?: { error?: { message?: unknown } } })?.data?.error?.message;
  if (typeof message === "string" && message.trim()) return message;
  return `승인 큐 조회에 실패했습니다 (HTTP ${status}).`;
}

export function ApprovalQueue() {
  const [state, setState] = useState<QueueState>({ kind: "loading" });
  /** 승인·거절 요청 자체가 실패한 경우 — 읽어 둔 목록을 지우지 않는다 */
  const [actionError, setActionError] = useState("");
  const [busy, setBusy] = useState("");
  const [open, setOpen] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      // 재조회 동안은 "읽는 중"이다 — 직전 결과를 그대로 두면 이미 지난 건수를
      // 지금 값처럼 보여주게 된다. (effect 본문에서 동기 호출하지 않는다)
      if (cancelled) return;
      setState({ kind: "loading" });
      try {
        const response = await fetch("/api/tradegraph/proposals", {
          cache: "no-store",
        });
        // 5xx 는 HTML 을 돌려줄 수 있다 — 파싱 실패도 "읽지 못함"이지 "0건"이 아니다
        const body: unknown = await response.json().catch(() => null);
        if (cancelled) return;

        if (!response.ok) {
          setState({ kind: "failed", reason: failureReason(body, response.status) });
          return;
        }

        const items = (body as { data?: { items?: unknown } } | null)?.data?.items;
        // 200 인데 items 가 없으면 응답이 깨진 것이다. 빈 배열로 읽지 않는다.
        if (!Array.isArray(items)) {
          setState({
            kind: "failed",
            reason: "승인 큐 응답을 해석하지 못했습니다 — 건수를 확인할 수 없습니다.",
          });
          return;
        }
        setState({ kind: "read", items: items as Item[] });
      } catch (cause) {
        if (cancelled) return;
        setState({
          kind: "failed",
          reason: cause instanceof Error ? cause.message : String(cause),
        });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  const decide = useCallback(
    async (mutationId: string, decision: "approved" | "rejected") => {
      setBusy(mutationId);
      setActionError("");
      try {
        const response = await fetch("/api/tradegraph/proposals", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ mutationId, decision }),
        });
        if (!response.ok) {
          const body = (await response.json().catch(() => null)) as {
            abstainReason?: string;
          } | null;
          throw new Error(body?.abstainReason ?? `승인 실패 (HTTP ${response.status})`);
        }
        setReloadKey((key) => key + 1);
      } catch (cause) {
        setActionError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        setBusy("");
      }
    },
    [],
  );

  if (state.kind === "loading") {
    return (
      <section className="card approval-queue" aria-busy="true">
        <div className="approval-head as-status">
          <Loader2 size={16} className="spin" aria-hidden />
          <strong>승인 큐를 읽는 중</strong>
        </div>
      </section>
    );
  }

  if (state.kind === "failed") {
    return (
      <section className="card approval-queue">
        <div className="approval-head as-status">
          <AlertTriangle size={16} aria-hidden />
          <strong>승인 큐를 읽지 못했습니다</strong>
        </div>
        <p className="approval-error">{state.reason}</p>
        {/*
          여기서 "대기 0건"이나 "확정할 제안이 없습니다"를 쓰지 않는다.
          읽지 못했으므로 큐가 비었는지 10건이 쌓였는지 알 수 없다.
        */}
        <p className="foot-note">
          대기 건수는 확인되지 않았습니다. 큐가 비어 있다는 뜻이 아닙니다.
        </p>
        <div className="approval-actions">
          <button className="btn-primary btn-sm" onClick={() => setReloadKey((key) => key + 1)}>
            다시 시도
          </button>
        </div>
      </section>
    );
  }

  // 여기부터는 실제로 읽은 결과다 — 이 건수는 0 이어도 근거가 있다.
  const pending = state.items;

  return (
    <section className="card approval-queue">
      <button className="approval-head" onClick={() => setOpen((value) => !value)}>
        <ShieldQuestion size={16} aria-hidden />
        <strong>승인 대기 {pending.length}건</strong>
        <span className="muted">
          {pending.length === 0
            ? "조회 시점 기준으로 확정할 제안이 없습니다"
            : "승인해야 그래프와 거래 위험에 반영됩니다"}
        </span>
        <ChevronDown size={16} className={open ? "rot180" : ""} aria-hidden />
      </button>

      {actionError ? <p className="approval-error">{actionError}</p> : null}

      {open
        ? pending.map(({ proposal, runStatus }) => {
            const blocked = blockingChecks(proposal);
            return (
              <article key={proposal.mutationId} className="approval-item">
                <div className="approval-item-main">
                  <strong>{proposal.payload?.event?.title ?? proposal.operation}</strong>
                  <span className="muted">
                    {proposal.payload?.event?.eventType ?? "—"} · 신뢰도{" "}
                    {(proposal.confidence * 100).toFixed(0)}% · risk {proposal.riskLevel ?? "—"} ·
                    검증 {proposal.validationStatus} · 근거 {proposal.evidenceIds.length}건
                    {runStatus ? ` · run ${runStatus}` : ""}
                  </span>
                  {/*
                    막는 이유를 항목 안에 적는다. 버튼만 비활성화하면 "왜 안 되지"로
                    끝나고, 아무 표시도 없으면 눌러도 아무 일이 없는 화면이 된다.
                  */}
                  {blocked.length > 0 ? (
                    <span className="approval-blocked">
                      승인 불가 — {blocked.join(" · ")} 검사를 통과하지 못했습니다. 커밋 게이트가
                      거부하므로 승인해도 큐로 되돌아옵니다.
                    </span>
                  ) : null}
                </div>
                <div className="approval-actions">
                  <button
                    className="btn-secondary btn-sm"
                    disabled={busy === proposal.mutationId}
                    onClick={() => void decide(proposal.mutationId, "rejected")}
                  >
                    <XCircle size={14} aria-hidden /> 거절
                  </button>
                  <button
                    className="btn-primary btn-sm"
                    disabled={busy === proposal.mutationId || blocked.length > 0}
                    title={
                      blocked.length > 0
                        ? `${blocked.join(", ")} 검사를 통과하지 못해 커밋 게이트가 거부합니다`
                        : undefined
                    }
                    onClick={() => void decide(proposal.mutationId, "approved")}
                  >
                    <CheckCircle2 size={14} aria-hidden /> 승인
                  </button>
                </div>
              </article>
            );
          })
        : null}
    </section>
  );
}
