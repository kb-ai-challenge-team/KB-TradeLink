"use client";

import { useMemo, useState } from "react";

import type { GraphView, GroupKey, NodeView } from "./model";

/**
 * 베이스 그래프 노드-링크 도식.
 *
 * 서버가 좌표까지 다 접어서 넘겨준다(model.ts 의 시드 고정 힘 배치). 이 컴포넌트가
 * 하는 일은 그리기와 **초점 강조** 둘뿐이다.
 *
 * 라벨을 하나도 찍지 않는다. 이름을 점마다 붙이면 250개 간선과 겹쳐 글자도 그림도
 * 못 읽는 화면이 되는데, 라벨을 버리면 그 자리를 밀도에 쓸 수 있다 — 연결이 없는
 * 노드까지 전부 그릴 수 있는 것도 그래서다. 대신 이름이 사라진 만큼을 초점이
 * 갚는다: 점에 마우스를 올리거나 Tab 으로 초점을 주면 그 노드와 이웃만 남기고
 * 나머지를 눌러 죽이고, 아래 판독줄에 이름·타입·연결수·실제 관계를 글로 적는다.
 * 화면에 안 보이는 이름은 aria-label 과 <title> 에 그대로 들어 있다.
 *
 * 숫자는 하나도 여기서 만들지 않는다. 전부 model.ts 가 레지스트리에서 센 값이다.
 */

/**
 * 종류별 색.
 *
 * 도넛(STATE_COLOR)과 같은 규칙이다 — 색을 개수 순으로 돌리지 않고 종류에
 * 고정한다. 매번 색이 바뀌면 같은 그림을 매번 다시 읽어야 한다.
 * 채도를 낮게 깎았다: 점 200개가 원색으로 흩어지면 색이 서로 싸워서 덩어리가
 * 안 보인다. 대신 명도와 색상 방향을 서로 벌려 두어 9px 범례 조각으로도
 * 구별된다. 상태 3색을 그대로 빌려 쓰지 않는다(초록=통과처럼 읽히면 안 된다).
 * 색이 유일한 단서가 되지 않도록 범례에 이름과 개수를 같이 적는다.
 */
const GROUP_COLOR: Record<GroupKey, string> = {
  event: "#2f343b",
  institution: "#6f8299",
  risk: "#a17d7d",
  indicator: "#90809f",
  observation: "#a9aeb5",
  instrument: "#7d968a",
  // 근거는 겹쳐 켜는 계층이라 나머지 여섯 색보다 한참 옅다. 켰을 때 도메인
  // 노드를 덮지 않고 뒤에 깔린 것으로 읽혀야 한다.
  evidence: "#c8b9a6",
};

function nodeTitle(node: NodeView): string {
  if (node.group === "evidence") {
    // 근거의 연결수는 "이 근거가 뒷받침하는 노드 수"라 같은 말로 적으면 안 된다.
    return `${node.name} · 근거 · 뒷받침하는 노드 ${node.degree}개`;
  }
  return node.degree > 0
    ? `${node.name} · ${node.type} · 연결 ${node.degree}건`
    : `${node.name} · ${node.type} · 연결 없음`;
}

export function GraphFigure({ view }: { view: GraphView }) {
  const [focus, setFocus] = useState<string | null>(null);
  /**
   * 근거 계층은 꺼진 채로 시작한다. 근거선이 도메인 관계보다 많아서, 켠 채로
   * 열면 첫 화면이 근거 그물로 읽힌다. 무엇이 무엇에 이어지는지를 먼저 보이고,
   * 그게 어디서 왔는지는 켜서 보게 한다.
   */
  const [showEvidence, setShowEvidence] = useState(false);

  const nodes = useMemo(
    () => (showEvidence ? [...view.nodes, ...view.evidence.nodes] : view.nodes),
    [showEvidence, view.nodes, view.evidence.nodes],
  );
  const edges = useMemo(
    () => (showEvidence ? [...view.edges, ...view.evidence.edges] : view.edges),
    [showEvidence, view.edges, view.evidence.edges],
  );

  const byId = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes]);

  /** 초점이 있을 때만 만든다 — 없으면 전부 평상 밝기다. */
  const halo = useMemo(() => {
    if (!focus) return null;
    const touching = edges.filter((edge) => edge.from === focus || edge.to === focus);
    const neighbours = new Set<string>([focus]);
    for (const edge of touching) neighbours.add(edge.from === focus ? edge.to : edge.from);
    return { edges: touching, edgeIds: new Set(touching.map((edge) => edge.id)), neighbours };
  }, [focus, edges]);

  const focused = focus ? byId.get(focus) ?? null : null;

  const unlinked =
    view.drawn.unlinkedEntities + view.drawn.unlinkedEvents + view.drawn.unlinkedObservations;

  const summary =
    `노드 ${view.drawn.nodes}개를 힘 기반 배치로 흩고 관계 ${view.drawn.edges}건을 선으로 이은 도식. ` +
    `점 크기는 연결수에 비례해 가장 많이 연결된 노드가 ${view.maxDegree}건으로 가장 크다. ` +
    (unlinked > 0
      ? `관계 레지스트리에 등장하지 않는 노드 ${unlinked}개는 그림에 섞지 않고 아래 구분선 밑 별도의 줄에 모았다. `
      : "관계 레지스트리에 등장하지 않는 노드는 없다. ") +
    `종류별로 ${view.groups.map((group) => `${group.label} ${group.count}개`).join(", ")}. ` +
    (showEvidence
      ? `근거 계층을 켠 상태로, 근거 ${view.evidence.group.count}개와 노드→근거 연결 ${view.evidence.edges.length}건을 함께 그렸다. `
      : `근거 ${view.evidence.group.count}개는 꺼 둔 상태다. `) +
    `이름은 점 위에 적지 않고, 각 점의 이름·타입·연결수는 점마다 붙은 설명과 아래 판독줄에 있다.`;

  return (
    <div className="tg-figure">
      {/*
        근거 계층 스위치. 몇 개가 켜지는지를 버튼에 그대로 적는다 — 켜 보기 전에
        무엇이 늘어나는지 알 수 있어야 한다.
      */}
      <div className="tg-controls">
        <button
          type="button"
          className={`tg-toggle${showEvidence ? " on" : ""}`}
          aria-pressed={showEvidence}
          onClick={() => {
            setShowEvidence((current) => !current);
            setFocus(null);
          }}
        >
          근거 계층 {showEvidence ? "끄기" : "켜기"}
          <span className="tg-toggle-count">
            근거 {view.evidence.group.count} · 연결 {view.evidence.edges.length}
          </span>
        </button>
        <span className="foot-note tg-controls-note">
          {showEvidence
            ? "노드마다 어떤 출처 기록이 붙어 있는지 함께 그립니다. 근거 점 자리는 그 근거가 뒷받침하는 노드 곁이며, 도메인 노드 자리는 켜고 꺼도 바뀌지 않습니다."
            : `관계 ${view.drawn.edges}건만 그린 상태입니다. 근거 연결까지 켜면 어느 노드가 무엇으로 뒷받침되는지 보입니다.`}
        </span>
      </div>

      <div className={`tg-canvas${halo ? " focusing" : ""}`}>
        <svg
          role="img"
          aria-label={summary}
          viewBox={`0 0 ${view.width} ${view.height}`}
          width={view.width}
          height={view.height}
          preserveAspectRatio="xMidYMid meet"
        >
          {/*
            연결 없는 노드를 담은 띠의 경계. 관계 그림과 그 밖을 눈으로 가른다 —
            같은 프레임 안에 있으면 선이 없다는 사실이 자리로 읽히지 않는다.
          */}
          {view.trayTop !== null ? (
            <g className="tg-tray">
              <line x1={0} y1={view.trayTop} x2={view.width} y2={view.trayTop} />
              <text x={10} y={view.trayTop + 16}>
                관계 레지스트리에 등장하지 않는 노드 {unlinked}개 — 그림의 자리와 무관합니다
              </text>
            </g>
          ) : null}

          {/* 간선을 먼저 깐다. 선은 결이지 주인공이 아니다 — 실선 한 올 굵기로 옅게 깐다. */}
          <g className="tg-edges">
            {edges.map((edge) => {
              const on = halo?.edgeIds.has(edge.id) ?? false;
              const evidenceEdge = edge.relationType === "SUPPORTED_BY";
              return (
                <line
                  key={edge.id}
                  className={
                    (evidenceEdge ? "tg-edge evidence" : "tg-edge") +
                    (halo ? (on ? " on" : " off") : "")
                  }
                  x1={edge.x1}
                  y1={edge.y1}
                  x2={edge.x2}
                  y2={edge.y2}
                >
                  <title>
                    {`${byId.get(edge.from)?.name ?? edge.from} —${edge.relationType}→ ${
                      byId.get(edge.to)?.name ?? edge.to
                    }`}
                  </title>
                </line>
              );
            })}
          </g>

          <g className="tg-nodes">
            {nodes.map((node) => {
              const on = halo?.neighbours.has(node.id) ?? false;
              return (
                <g
                  key={node.id}
                  className={
                    (node.group === "evidence" ? "tg-node evidence" : "tg-node") +
                    (halo ? (on ? " on" : " off") : "")
                  }
                  style={{ color: GROUP_COLOR[node.group] }}
                  tabIndex={0}
                  role="button"
                  aria-label={nodeTitle(node)}
                  onMouseEnter={() => setFocus(node.id)}
                  onMouseLeave={() => setFocus((current) => (current === node.id ? null : current))}
                  onFocus={() => setFocus(node.id)}
                  onBlur={() => setFocus((current) => (current === node.id ? null : current))}
                >
                  <title>{nodeTitle(node)}</title>
                  {/* 점 자체는 반지름 3px 짜리도 있어 마우스로 잡기 어렵다. 투명한 원을 덧대 잡는 면을 넓힌다. */}
                  <circle
                    className="tg-hit"
                    cx={node.x}
                    cy={node.y}
                    r={Math.max(node.r + 5, 9)}
                  />
                  <circle
                    className="tg-dot"
                    cx={node.x}
                    cy={node.y}
                    r={node.id === focus ? node.r + 1.6 : node.r}
                  />
                </g>
              );
            })}
          </g>
        </svg>
      </div>

      {/*
        초점 노드의 실제 관계를 글로도 적는다. 라벨이 없는 그림에서 이 줄이
        이름을 말하는 유일한 자리이고, 스크린리더에는 애초에 이것만 보인다.
        여기 적히는 건 전부 관계 레지스트리의 relationType 과 상대 노드 이름 그대로다.
      */}
      <div className="tg-readout" aria-live="polite">
        {focused && halo ? (
          <>
            <strong style={{ color: GROUP_COLOR[focused.group] }}>{focused.name}</strong>
            <span className="tg-readout-type">
              {focused.group === "evidence" ? "Evidence" : focused.type}
            </span>
            <span className="tg-readout-rel">
              {halo.edges.length > 0 ? (
                <>
                  {/*
                    개수를 초점 노드의 연결수(도메인 관계)로 적지 않는다. 근거 계층을
                    켜면 여기 적히는 목록에 근거선이 섞이는데, 앞의 숫자만 도메인
                    관계 수로 남으면 목록과 숫자가 어긋난다.
                  */}
                  {focused.group === "evidence"
                    ? `뒷받침하는 노드 ${halo.edges.length}개 — `
                    : `연결 ${halo.edges.length}건 — `}
                  {halo.edges
                    .slice(0, 6)
                    .map((edge) =>
                      edge.from === focused.id
                        ? `${edge.relationType} → ${byId.get(edge.to)?.name ?? edge.to}`
                        : `${byId.get(edge.from)?.name ?? edge.from} → ${edge.relationType}`,
                    )
                    .join(" · ")}
                  {halo.edges.length > 6 ? ` 외 ${halo.edges.length - 6}건` : ""}
                </>
              ) : focused.group === "evidence" ? (
                // 근거는 관계에서만 참조될 수 있다. 그건 "쓰이지 않았다"가 아니다.
                <>
                  이 근거를 직접 가리키는 노드가 없습니다 — 관계에만 붙어 있어 노드-링크로
                  그릴 자리가 없습니다.
                </>
              ) : (
                // 연결 0건은 "관계를 못 그렸다"가 아니라 "관계 레지스트리에 없다"는 뜻이다.
                <>연결 없음 — 관계 레지스트리에 이 노드가 등장하지 않습니다.</>
              )}
            </span>
          </>
        ) : (
          <span className="tg-readout-idle">
            점에 마우스를 올리거나 <kbd>Tab</kbd> 으로 초점을 주면 이름·타입·연결수와 그 노드의
            관계가 여기 적히고, 나머지는 눌러 표시합니다.
          </span>
        )}
      </div>

      <ul className="tg-legend">
        {view.groups.map((group) => (
          <li key={group.key}>
            <i style={{ background: GROUP_COLOR[group.key] }} />
            {group.label} {group.count}개
          </li>
        ))}
        {/* 근거는 켰을 때만 범례에 낸다. 그리지 않은 것을 범례에 두면 찾게 된다. */}
        {showEvidence ? (
          <li>
            <i style={{ background: GROUP_COLOR.evidence }} />
            {view.evidence.group.label} {view.evidence.group.count}개
          </li>
        ) : null}
      </ul>
    </div>
  );
}
