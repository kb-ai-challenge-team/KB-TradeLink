"use client";

import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Info,
  Loader2,
  X,
  XCircle,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import type { FinanceCandidate } from "@/lib/models/deal-twin";

/**
 * 금융 후보 — 규칙 엔진 결과를 렌더한다.
 *
 * 적격 후보만큼 **배제 후보가 중요하다.** "왜 이건 안 되는가"를 게이트 ID 와 함께
 * 보여주는 것이 생성형 추천과 규칙 기반 적격성의 차이다 (design/01 §3-4).
 *
 * 화면 형태는 목록이 아니라 **비교표**다. 후보를 세로로 쌓으면 1번과 5번을
 * 동시에 볼 수 없어 "비교합니다"라는 약속을 지키지 못한다.
 */

type Preference = "balanced" | "cost" | "speed" | "stability";

const PREFERENCE_LABEL: Record<Preference, string> = {
  balanced: "균형",
  cost: "비용 우선",
  speed: "속도 우선",
  stability: "안정성 우선",
};

const METRIC_LABEL: Record<string, string> = {
  funding_gap_reduction: "자금공백 감소",
  risk_reduction: "위험 감소",
  cost_efficiency: "비용 효율",
  processing_speed: "처리 속도",
  document_readiness: "서류 준비도",
  stage_fit: "거래단계 적합",
};

interface CandidatesResponse {
  eligible: FinanceCandidate[];
  excluded: FinanceCandidate[];
  summary: {
    rulesEvaluated: number;
    eligibleCount: number;
    excludedCount: number;
    note: string;
  };
}

export function FinanceNavigator({
  dealId,
  initial,
  onConsult,
  onEvidence,
}: {
  dealId: string;
  initial?: FinanceCandidate[];
  onConsult?: () => void;
  onEvidence?: () => void;
}) {
  const [data, setData] = useState<CandidatesResponse | null>(null);
  const [status, setStatus] = useState<"loading" | "done" | "error">("loading");
  const [preference, setPreference] = useState<Preference>("balanced");
  const [detailId, setDetailId] = useState<string | null>(null);
  const [showExcluded, setShowExcluded] = useState(false);

  const load = useCallback(async (pref: Preference) => {
    try {
      const response = await fetch(
        `/api/candidates?dealId=${encodeURIComponent(dealId)}&preference=${pref}`,
      );
      if (!response.ok) throw new Error("후보를 불러오지 못했습니다.");
      const body = (await response.json()) as CandidatesResponse;
      setData(body);
      setStatus("done");
    } catch {
      setStatus("error");
    }
  }, [dealId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load(preference);
  }, [load, preference]);

  if (status === "error") {
    return (
      <div className="doc-guard-empty">
        <AlertTriangle size={22} />
        <p>후보를 불러오지 못했습니다.</p>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="doc-guard-empty">
        <Loader2 size={22} className="spin" />
        <p>적격성 규칙 평가 중…</p>
      </div>
    );
  }

  const maxScore = Math.max(...data.eligible.map((c) => c.score), 1);
  const detail =
    data.eligible.find((c) => c.candidateId === detailId) ??
    initial?.find((c) => c.candidateId === detailId) ??
    null;

  return (
    <div className="finance-nav">
      <div className="fin-controls">
        <span className="rules">
          규칙 {data.summary.rulesEvaluated}개 적용 · 적격 {data.summary.eligibleCount} · 배제{" "}
          {data.summary.excludedCount}
        </span>
        <div className="seg" role="group" aria-label="추천 기준">
          {(Object.keys(PREFERENCE_LABEL) as Preference[]).map((p) => (
            <button
              key={p}
              className={p === preference ? "active" : ""}
              onClick={() => setPreference(p)}
              aria-pressed={p === preference}
            >
              {PREFERENCE_LABEL[p]}
            </button>
          ))}
        </div>
      </div>

      <div className="table-scroll">
        <table className="fin-table">
          <thead>
            <tr>
              <th className="c-rank">#</th>
              <th>상품</th>
              <th className="c-provider">제공기관</th>
              <th className="c-fit">
                적합도
                <Info className="info-icon" size={12} aria-label="규칙 기반 상대 점수" />
              </th>
              <th>기대 효과</th>
              <th>비용</th>
              <th>신청 채널</th>
              <th className="c-unmet">미충족 조건</th>
              <th className="c-go" aria-label="상세" />
            </tr>
          </thead>
          <tbody>
            {data.eligible.map((c, i) => (
              <tr
                key={c.candidateId}
                onClick={() => setDetailId(c.candidateId)}
                tabIndex={0}
                onKeyDown={(event) => {
                  if (event.key === "Enter") setDetailId(c.candidateId);
                }}
              >
                <td className="c-rank">{i + 1}</td>
                <td className="c-name">
                  <strong>{c.productName}</strong>
                </td>
                <td className="c-provider">{c.provider}</td>
                <td className="c-fit">
                  <span className="fit-cell">
                    <b>{c.score.toFixed(1)}</b>
                    <span className="track">
                      <i style={{ width: `${(c.score / maxScore) * 100}%` }} />
                    </span>
                  </span>
                </td>
                <td className="c-effect">{c.expectedEffect}</td>
                <td className="c-cost">{c.costNote}</td>
                <td className="c-channel">{c.applicationChannel}</td>
                <td className="c-unmet">
                  {c.unmetConditions.length ? (
                    <span className="unmet">
                      <i className="dot caution" />
                      {c.unmetConditions.join(" · ")}
                    </span>
                  ) : (
                    "—"
                  )}
                </td>
                <td className="c-go">
                  <ChevronRight size={15} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <button
        className="excluded-fold"
        onClick={() => setShowExcluded((v) => !v)}
        aria-expanded={showExcluded}
      >
        <ChevronDown size={14} /> 배제된 후보 {data.excluded.length}건 — 왜 제외됐는지 보기
      </button>

      {showExcluded ? (
        <div className="table-scroll">
          <table className="excluded-table">
            <tbody>
              {data.excluded.map((c) => (
                <tr key={c.candidateId}>
                  <td style={{ width: 220 }}>
                    <strong>{c.productName}</strong>
                  </td>
                  <td style={{ width: 132 }}>{c.provider}</td>
                  <td className="reason">{c.exclusionReason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      <p className="foot-note" style={{ padding: "14px 12px" }}>
        {data.summary.note} 적격성은 결정적 규칙으로 판정하며 승인 가능성을 단정하지 않습니다.
      </p>

      {detail ? (
        <aside className="detail-drawer" role="dialog" aria-label={`${detail.productName} 상세`}>
          <div className="dh">
            <div>
              <h2>{detail.productName}</h2>
              <p>
                {detail.provider} · {detail.stage}
              </p>
            </div>
            <button className="icon-button" onClick={() => setDetailId(null)} aria-label="닫기">
              <X size={18} />
            </button>
          </div>

          <div className="db">
            <p className="verdict-line">조건부 적합 — 최종 가격·한도·승인 확인 전</p>

            <dl className="def-list">
              <div>
                <dt>추천 이유</dt>
                <dd>{detail.rationale}</dd>
              </div>
              <div>
                <dt>기대 효과</dt>
                <dd>{detail.expectedEffect}</dd>
              </div>
              <div>
                <dt>비용·리스크</dt>
                <dd>{detail.costNote}</dd>
              </div>
              <div>
                <dt>미충족 조건</dt>
                <dd>
                  {detail.unmetConditions.length ? detail.unmetConditions.join(" · ") : "없음"}
                </dd>
              </div>
              <div>
                <dt>신청 채널</dt>
                <dd>{detail.applicationChannel}</dd>
              </div>
              <div>
                <dt>최종 확인 기관</dt>
                <dd>{detail.finalAuthority}</dd>
              </div>
            </dl>

            <p className="sub-label">적격 판정 근거 {detail.gates.length}건</p>
            <ul className="gate-list">
              {detail.gates.map((g) => (
                <li key={g.gateId} className={g.passed ? "pass" : "fail"}>
                  {g.passed ? <CheckCircle2 size={13} /> : <XCircle size={13} />}
                  <span>
                    {g.description}
                    <em>
                      {g.required} / 현재 {g.actual}
                    </em>
                  </span>
                </li>
              ))}
            </ul>

            <p className="sub-label">점수 구성</p>
            <div className="quality-list" style={{ padding: 0 }}>
              {Object.entries(detail.scoreBreakdown).map(([k, v]) => (
                <div key={k}>
                  {METRIC_LABEL[k] ?? k}
                  <strong>{v.toFixed(2)}</strong>
                </div>
              ))}
            </div>

            <p className="sub-label">필요 서류</p>
            <div className="chip-row">
              {detail.requiredDocuments.map((d) => (
                <span className="chip" key={d}>
                  {d}
                </span>
              ))}
            </div>

            <p className="sub-label">상담 전 준비</p>
            <div className="chip-row">
              <span className="chip">수출계약서</span>
              <span className="chip">L/C 원문</span>
              <span className="chip">수입자 정보</span>
              <span className="chip">최근 수출실적</span>
            </div>
          </div>

          <div className="drawer-foot">
            <button className="btn-ghost" onClick={() => onEvidence?.()}>
              근거 원문
            </button>
            <button
              className="btn-primary"
              onClick={() => {
                setDetailId(null);
                onConsult?.();
              }}
            >
              상담 준비하기
            </button>
          </div>
        </aside>
      ) : null}
    </div>
  );
}
