"use client";

import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  HelpCircle,
  Info,
  Loader2,
  ShieldAlert,
  X,
  XCircle,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import type { RecommendationsEnvelope } from "@/lib/recommend/get";
import {
  CONTRIBUTION_AXES,
  type Contribution,
  type ContributionAxis,
  type ProductRecommendation,
} from "@/lib/recommend/types";
import type { ScreenedConstraint } from "@/lib/screening/types";
import type { SimOutcome } from "@/lib/sim/types";

/**
 * 금융 후보 — 에이전트 추천 결과(lib/recommend/orchestrator)를 3진(적격/배제/보류)
 * 그대로 렌더한다. `RecommendationResult` 를 어댑터 없이 직접 쓴다(T10).
 *
 * 적격 후보만큼 **배제·보류 후보가 중요하다.** "왜 이건 안 되는가"·"왜 아직 모르는가"를
 * 원문 근거와 함께 보여주는 것이 이 화면의 핵심이다. 배제는 "안 되는 상품", 보류는
 * "아직 모르는 상품" — 둘을 섞으면 모르는 것도 안 되는 것으로 오해된다.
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

/** 리드가 기여를 설명할 때 쓰는 고정 6축 — 화면은 항상 이 순서로 그린다 */
const AXIS_LABEL: Record<ContributionAxis, string> = {
  risk_reduction: "위험 감소",
  funding_gap: "자금공백 해소",
  cost: "비용",
  speed: "속도",
  document_readiness: "서류 준비도",
  stage_fit: "거래단계 적합",
};

const RANKED_BY_NOTE: Record<Exclude<RecommendationsEnvelope["rankedBy"], "lead">, string> = {
  net_benefit: "리드 심사역 판정을 받지 못해 시뮬레이션 순효익 순으로 정렬했습니다.",
  recall_score: "리드 심사역 판정도, 시뮬레이션도 받지 못해 검색 적합도 순으로 정렬했습니다.",
  none: "정렬 근거가 없어 판정된 순서 그대로 보여줍니다.",
};

function orderedContributions(contributions: Contribution[]): Contribution[] {
  return CONTRIBUTION_AXES.map((axis) => contributions.find((c) => c.axis === axis)).filter(
    (c): c is Contribution => Boolean(c),
  );
}

function topContributionLabel(contributions: Contribution[]): string {
  if (contributions.length === 0) return "—";
  const sorted = [...contributions].sort((a, b) => b.weight - a.weight);
  const top = sorted[0];
  const rest = sorted.length - 1;
  const pct = Math.round(top.weight * 100);
  return rest > 0
    ? `${AXIS_LABEL[top.axis]} ${pct}% 외 ${rest}건`
    : `${AXIS_LABEL[top.axis]} ${pct}%`;
}

/** SimOutcome 은 카테고리마다 통화가 다르다 — 단위 없이 숫자만 보이면 잘못 비교한다. */
function simSummary(sim: SimOutcome | null): { text: string; approx: boolean; missing: boolean } {
  if (!sim) return { text: "—", approx: false, missing: true };
  if (sim.unavailable) {
    return {
      text: `시뮬레이션 불가: ${sim.unavailableReason ?? "사유 미상"}`,
      approx: false,
      missing: true,
    };
  }
  if (sim.netBenefit === null) return { text: "—", approx: false, missing: true };
  const unit = sim.unit ?? "";
  return {
    text: `순효익 약 ${Math.round(sim.netBenefit).toLocaleString("en-US")}${unit}`,
    approx: sim.cvarBasis === "deterministic_cap",
    missing: false,
  };
}

function ConstraintLine({ c }: { c: ScreenedConstraint }) {
  return (
    <li className={c.met ? "pass" : "fail"}>
      {c.met ? <CheckCircle2 size={13} /> : <XCircle size={13} />}
      <span>
        {c.requirement}
        <em>현재: {c.dealValue}</em>
      </span>
    </li>
  );
}

interface CandidatesResponse {
  eligible: ProductRecommendation[];
  excluded: ProductRecommendation[];
  abstained: ProductRecommendation[];
  cached: boolean;
  halted: boolean;
  hardBlocks: string[];
  rankedBy: RecommendationsEnvelope["rankedBy"];
  crossNotes: string[];
}

export function FinanceNavigator({
  dealId,
  onConsult,
  onEvidence,
}: {
  dealId: string;
  onConsult?: () => void;
  onEvidence?: () => void;
}) {
  const [data, setData] = useState<CandidatesResponse | null>(null);
  const [status, setStatus] = useState<"loading" | "done" | "error">("loading");
  const [preference, setPreference] = useState<Preference>("balanced");
  const [detailId, setDetailId] = useState<string | null>(null);
  const [showExcluded, setShowExcluded] = useState(false);
  const [showAbstained, setShowAbstained] = useState(false);

  const load = useCallback(async (pref: Preference) => {
    try {
      const response = await fetch(
        `/api/recommendations?dealId=${encodeURIComponent(dealId)}&preference=${pref}`,
      );
      if (!response.ok) throw new Error("후보를 불러오지 못했습니다.");
      const body = (await response.json()) as { dealId: string } & RecommendationsEnvelope;
      setData({
        eligible: body.eligible,
        excluded: body.excluded,
        abstained: body.abstained,
        cached: body.cached,
        halted: body.halted,
        hardBlocks: body.hardBlocks,
        rankedBy: body.rankedBy,
        crossNotes: body.crossNotes,
      });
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
        <p>상품 판정 진행 중…</p>
      </div>
    );
  }

  // 하드블록으로 중단됐다 — 상품을 하나도 표시하지 않는다 (설계 §3-2).
  if (data.halted) {
    return (
      <div className="finance-nav">
        <section className="card hardblock blocked">
          <ShieldAlert size={18} />
          <strong>하드블록으로 추천이 중지됐습니다</strong>
          <span>{data.hardBlocks.join(" · ") || "확인이 필요한 항목이 있습니다."}</span>
        </section>
      </div>
    );
  }

  const detail = data.eligible.find((r) => r.productId === detailId) ?? null;

  return (
    <div className="finance-nav">
      <div className="fin-controls">
        <span className="rules">
          적격 {data.eligible.length} · 배제 {data.excluded.length} · 보류 {data.abstained.length}
          {data.cached ? " · 저장된 판정" : " · 새로 판정"}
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

      {data.rankedBy !== "lead" && data.eligible.length > 0 ? (
        <div className="rank-banner" role="status">
          <Info size={14} aria-hidden="true" />
          <span>순위 근거 부족 — {RANKED_BY_NOTE[data.rankedBy]}</span>
        </div>
      ) : null}

      {data.eligible.length === 0 ? (
        <p className="foot-note" style={{ padding: "14px 12px" }}>
          현재 조건으로 적격 판정을 받은 상품이 없습니다. 아래 배제·보류 목록에서 사유를 확인하세요.
        </p>
      ) : (
        <div className="table-scroll">
          <table className="fin-table">
            <thead>
              <tr>
                <th className="c-rank">#</th>
                <th>상품</th>
                <th className="c-provider">제공기관</th>
                <th>
                  판정 근거
                  <Info className="info-icon" size={12} aria-label="리드 심사역이 매긴 기여도" />
                </th>
                <th>시뮬 효과</th>
                <th className="c-unmet">미충족 조건</th>
                <th className="c-go" aria-label="상세" />
              </tr>
            </thead>
            <tbody>
              {data.eligible.map((rec, i) => {
                const unmet = rec.constraints.filter((c) => !c.met);
                const sim = simSummary(rec.sim);
                return (
                  <tr
                    key={rec.productId}
                    onClick={() => setDetailId(rec.productId)}
                    tabIndex={0}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") setDetailId(rec.productId);
                    }}
                  >
                    <td className="c-rank">{rec.rank ?? i + 1}</td>
                    <td className="c-name">
                      <strong>{rec.productName}</strong>
                    </td>
                    <td className="c-provider">{rec.provider}</td>
                    <td className="c-effect">{topContributionLabel(rec.contributions)}</td>
                    <td className="c-cost">
                      {sim.text}
                      {sim.approx ? <span className="approx-tag">근사</span> : null}
                    </td>
                    <td className="c-unmet">
                      {unmet.length ? (
                        <span className="unmet">
                          <i className="dot caution" />
                          {unmet.map((c) => c.requirement).join(" · ")}
                        </span>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className="c-go">
                      <ChevronRight size={15} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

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
              {data.excluded.map((rec) => {
                const unmet = rec.constraints.filter((c) => !c.met);
                return (
                  <tr key={rec.productId}>
                    <td style={{ width: 220 }}>
                      <strong>{rec.productName}</strong>
                    </td>
                    <td style={{ width: 132 }}>{rec.provider}</td>
                    <td className="reason">
                      <p>{rec.exclusionReason ?? "사유가 기록되지 않았습니다."}</p>
                      {unmet.length ? (
                        <ul className="constraint-tri">
                          {unmet.map((c, i) => (
                            <li key={`${rec.productId}-${i}`}>
                              {c.requirement} — 현재: {c.dealValue}
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}

      <button
        className="excluded-fold abstained-fold"
        onClick={() => setShowAbstained((v) => !v)}
        aria-expanded={showAbstained}
      >
        <HelpCircle size={14} /> 확인 필요 {data.abstained.length}건 — 판정을 보류한 상품
      </button>

      {showAbstained ? (
        <div className="table-scroll">
          <table className="excluded-table abstained-table">
            <tbody>
              {data.abstained.map((rec) => (
                <tr key={rec.productId}>
                  <td style={{ width: 220 }}>
                    <strong>{rec.productName}</strong>
                  </td>
                  <td style={{ width: 132 }}>{rec.provider}</td>
                  <td className="reason">
                    {rec.abstainReason ?? "판정 근거가 부족합니다."}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      <p className="foot-note" style={{ padding: "14px 12px" }}>
        적격성은 상품 원문을 읽은 에이전트가 판정하며 승인 가능성을 단정하지 않습니다.
        보류는 배제가 아닙니다 — 근거가 부족해 아직 판정을 내리지 못한 상품입니다.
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
                <dd>{detail.recommendation || detail.notes.join(" ") || "판정 근거는 상품 원문입니다."}</dd>
              </div>
              <div>
                <dt>최종 확인 기관</dt>
                <dd>{detail.finalAuthority}</dd>
              </div>
            </dl>

            <p className="sub-label">판정 근거 {detail.constraints.length}건</p>
            <ul className="gate-list">
              {detail.constraints.map((c, i) => (
                <ConstraintLine key={`${detail.productId}-${i}`} c={c} />
              ))}
            </ul>

            <p className="sub-label">기여도 분해</p>
            <ul className="contrib-list">
              {orderedContributions(detail.contributions).map((c) => (
                <li key={c.axis}>
                  <div className="contrib-head">
                    <span>{AXIS_LABEL[c.axis]}</span>
                    <b>{Math.round(c.weight * 100)}%</b>
                  </div>
                  <span className="track">
                    <i style={{ width: `${Math.min(c.weight, 1) * 100}%` }} />
                  </span>
                  <p className="contrib-why">{c.why}</p>
                </li>
              ))}
              {detail.contributions.length === 0 ? (
                <li className="contrib-empty">리드 심사역이 이 상품의 기여도를 매기지 못했습니다.</li>
              ) : null}
            </ul>

            <p className="sub-label">시뮬레이션</p>
            <SimDetail sim={detail.sim} />

            {data.crossNotes.length > 0 ? (
              <>
                <p className="sub-label">상호작용 메모</p>
                <ul className="cross-notes">
                  {data.crossNotes.map((n, i) => (
                    <li key={i}>{n}</li>
                  ))}
                </ul>
              </>
            ) : null}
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

function SimDetail({ sim }: { sim: SimOutcome | null }) {
  if (!sim) {
    return <p className="foot-note" style={{ padding: 0 }}>이 카테고리는 시뮬레이션 대상이 아닙니다.</p>;
  }
  if (sim.unavailable) {
    return (
      <p className="foot-note" style={{ padding: 0 }}>
        시뮬레이션 불가: {sim.unavailableReason ?? "사유 미상"}
      </p>
    );
  }
  const unit = sim.unit ?? "";
  const fmt = (n: number | null) => (n === null ? "—" : `${Math.round(n).toLocaleString("en-US")}${unit}`);
  return (
    <dl className="def-list">
      {sim.cvarBasis ? (
        <div>
          <dt>
            CVaR 기준
            {sim.cvarBasis === "deterministic_cap" ? <span className="approx-tag">근사</span> : null}
          </dt>
          <dd>
            {sim.cvarBasis === "deterministic_cap"
              ? "부보율을 최악손실에 적용한 결정적 캡입니다 — 부트스트랩 분위수가 아닙니다."
              : "부트스트랩 분위수"}
          </dd>
        </div>
      ) : null}
      <div>
        <dt>기준 CVaR → 상품 적용 후</dt>
        <dd>
          {fmt(sim.baselineCVaR)} → {fmt(sim.withProductCVaR)}
          {sim.deltaCVaR !== null ? ` (감소 ${fmt(sim.deltaCVaR)})` : ""}
        </dd>
      </div>
      <div>
        <dt>비용</dt>
        <dd>{fmt(sim.costEstimate)}</dd>
      </div>
      <div>
        <dt>순효익</dt>
        <dd>{fmt(sim.netBenefit)}</dd>
      </div>
      {sim.assumptions.length > 0 ? (
        <div>
          <dt>가정</dt>
          <dd>{sim.assumptions.join(" · ")}</dd>
        </div>
      ) : null}
    </dl>
  );
}
