import { loadBaseGraph } from "@/lib/tradegraph/base-loader";
import { tradeGraphConfig } from "@/lib/tradegraph/config";

/**
 * 지식그래프 도식의 좌표 계산.
 *
 * 좌표를 서버에서 미리 접는 이유는 **결정성** 때문이다. 브라우저에서 도는 힘
 * 시뮬레이션은 새로고침할 때마다 다른 그림을 그려서, 어제 본 그래프와 오늘 본
 * 그래프가 같은 데이터인지 확인할 방법이 없다. 심사 화면에서 그건 치명적이고,
 * SSR 과 hydration 결과도 갈라진다. 그래서 여기서 다 계산한다:
 *  · 난수는 시드 고정 PRNG(mulberry32) 하나만 쓴다. Math.random 은 쓰지 않는다.
 *  · 반복 횟수는 고정이고, 온도는 정해진 비율로 식는다.
 *  · 노드 순서는 (연결수 내림차순, 식별자 오름차순)으로 완전 정렬한다.
 * 결과적으로 좌표는 레지스트리 파일의 순수 함수다 — 같은 파일이면 같은 그림.
 *
 * 값은 전부 레지스트리 파일에서 센다. 이 파일에는 개수 상수가 없다.
 */

/** 노드 종류 묶음. 색과 범례가 이 키를 쓴다. 배열 순서가 곧 범례 순서다. */
export type GroupKey =
  | "event"
  | "institution"
  | "risk"
  | "indicator"
  | "observation"
  | "instrument"
  | "evidence";

const GROUPS: Array<{ key: GroupKey; label: string; note: string }> = [
  { key: "event", label: "사건", note: "정책·시장 사건" },
  { key: "institution", label: "기관·국가", note: "사건을 발행·공표한 주체" },
  { key: "risk", label: "리스크·정책", note: "사건이 영향을 주는 요인" },
  { key: "indicator", label: "지표·시장", note: "환율·금리·지수" },
  { key: "observation", label: "관측치", note: "사건이 보고한 수치" },
  { key: "instrument", label: "거래·문서·모델", note: "거래 서류와 시스템 구성요소" },
];

/** 근거는 기본 도식에 없고 겹쳐 켜는 계층이라 GROUPS 와 따로 둔다. */
const EVIDENCE_GROUP = { key: "evidence" as const, label: "근거", note: "출처 기록" };

/**
 * 엔티티 타입 → 묶음. 온톨로지(02_ontology_spec.yaml)의 타입명을 그대로 키로 쓴다.
 * 여기 없는 타입은 지어내지 않고 "거래·문서·모델" 로 떨어진다 — 새 타입이 생겼을 때
 * 화면이 조용히 그 노드를 빠뜨리는 편보다 낫다.
 */
const GROUP_OF_ENTITY_TYPE: Record<string, GroupKey> = {
  CentralBank: "institution",
  GovernmentAgency: "institution",
  RegulatoryAuthority: "institution",
  CustomsAuthority: "institution",
  Insurer: "institution",
  InternationalOrganization: "institution",
  ResearchOrganization: "institution",
  Country: "institution",
  Jurisdiction: "institution",

  EconomicIndicator: "indicator",
  ExchangeRate: "indicator",
  MarketIndex: "indicator",
  PolicyRate: "indicator",
  Yield: "indicator",
  CommodityPrice: "indicator",
  Currency: "indicator",

  RiskFactor: "risk",
  TradePolicy: "risk",
  Regulation: "risk",
  MitigationAction: "risk",
  MarketRegime: "risk",
  HedgeInstrument: "risk",
  RiskAssessment: "risk",
  HSCodeGroup: "risk",
};

/* ── 도식 치수와 시뮬레이션 상수 ─────────────────────────────────────────
   전부 viewBox 좌표계. 실제 표시 크기는 CSS 가 정한다. */
const WIDTH = 1000;
const HEIGHT = 560;
/**
 * 연결 없는 노드를 담는 아래쪽 띠의 높이.
 *
 * 예전에는 이 노드들을 관계 그림 빈 자리에 흩었는데, 자리에 뜻이 없다고 글로
 * 적어도 그림은 계속 "저 덩어리 근처에 있다"고 말했다. 관계가 없다는 사실은
 * 자리로 말하는 편이 정확하다 — 선을 그을 수 없는 노드는 선이 있는 그림 밖에 둔다.
 */
const TRAY_HEIGHT = 74;
/** 띠 안에서 점 사이 간격. 점이 겹치지 않을 만큼만 준다. */
const TRAY_STEP = 26;
/** 그림이 프레임 끝까지 차지 않게 두는 여백. 숨 쉴 자리가 있어야 덩어리가 보인다. */
const PAD = 46;

/** 시드는 고정 상수다. 시각·요청·프로세스 어디에도 기대지 않는다. */
const SEED = 20260801;
/** 반복 횟수도 고정. 온도가 다 식은 뒤까지 돌린다(0.985^900 ≈ 1e-6). */
const ITERATIONS = 900;
const COOLING = 0.985;
/** 중심으로 당기는 힘. 이게 없으면 끊어진 덩어리가 서로 밀려 화면 밖으로 나간다. */
const GRAVITY = 0.05;
/** 가로로는 덜 당긴다 — 프레임이 가로로 길어서, 등방으로 당기면 원반이 된다. */
const GRAVITY_X_SCALE = 0.45;
/**
 * 척력을 재는 최대 거리(이상거리 k 의 배수). 먼 거리까지 다 밀면 연결이 끊긴
 * 작은 덩어리가 큰 덩어리에 밀려 프레임 밖으로 날아가고, 화면에 맞추느라
 * 축소하면 정작 볼 것은 점 뭉치가 된다.
 */
const REPULSION_CUTOFF = 5;
/** 점 반지름 = BASE + SPAN·√(연결수/최대연결수). 허브가 눈에 띄게 커야 한다. */
const RADIUS_BASE = 2.9;
const RADIUS_SPAN = 10;

export interface GroupView {
  key: GroupKey;
  label: string;
  note: string;
  /** 이 묶음에 실제로 그려진 노드 수 */
  count: number;
}

export interface NodeView {
  id: string;
  group: GroupKey;
  /** 레지스트리의 표기명 전체. 화면에 글자로 찍지 않고 접근성 이름과 초점 판독으로만 쓴다. */
  name: string;
  /** 온톨로지 타입명. 번역하지 않는다 — 레지스트리에 없는 한국어를 지어내지 않기 위해서다. */
  type: string;
  /** 도식에 그려진 간선만 센 연결수 */
  degree: number;
  x: number;
  y: number;
  r: number;
}

export interface EdgeView {
  id: string;
  from: string;
  to: string;
  relationType: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface EvidenceOverlay {
  /** 근거 노드. NodeView 와 같은 모양이라 도식이 한 갈래로 그린다. */
  nodes: NodeView[];
  /** 노드 → 근거 간선만. 관계 → 근거는 출발점이 노드가 아니라 그릴 자리가 없다. */
  edges: EdgeView[];
  /** 어떤 노드도 직접 가리키지 않는 근거. 관계에서만 참조돼 자리를 잡을 기준이 없다. */
  withoutNodeAnchor: number;
  group: GroupView;
}

export interface GraphView {
  version: string;
  /** 환경변수가 가리키는 경로. 서버 절대경로가 아니라 설정값 그대로다. */
  configuredPath: string;
  loadedAt: string;
  counts: {
    entities: number;
    events: number;
    observations: number;
    relations: number;
    evidence: number;
    systemProvenance: number;
  };
  /** 도식에 실제로 들어간 것 */
  drawn: {
    nodes: number;
    edges: number;
    entities: number;
    events: number;
    observations: number;
    /** 연결이 하나도 없어 선 없는 점으로만 그린 노드. 빼지 않고 그리되 개수를 밝힌다. */
    unlinkedEntities: number;
    unlinkedEvents: number;
    unlinkedObservations: number;
  };
  /** 도식에서 뺀 것. 화면에 숫자로 그대로 적는다. */
  omitted: {
    evidenceNodes: number;
    /** 노드 → 근거 (SUPPORTED_BY 등) */
    evidenceEdgesFromNode: number;
    /** 관계 → 근거. 출발점이 노드가 아니라 관계 id 라 노드-링크로 그릴 수 없다. */
    evidenceEdgesFromRelation: number;
    /** 위 어디에도 들지 않은 관계. 0 이 아니면 화면이 그 사실을 말한다. */
    unclassifiedRelations: number;
  };
  validation: { criticalErrors: number; warnings: number };
  groups: GroupView[];
  nodes: NodeView[];
  edges: EdgeView[];
  /** 겹쳐 켜는 근거 계층. 좌표까지 여기서 접어 두므로 켤 때 다시 계산하지 않는다. */
  evidence: EvidenceOverlay;
  maxDegree: number;
  width: number;
  height: number;
  /**
   * 연결 없는 노드를 놓은 띠의 윗변. null 이면 그런 노드가 없다는 뜻이고,
   * 도식은 구분선도 그리지 않는다.
   */
  trayTop: number | null;
}

export type GraphLoad = { ok: true; view: GraphView } | { ok: false; reason: string };

/**
 * mulberry32 — 32비트 시드 PRNG. 외부 의존성 없이 몇 줄이면 되고, 같은 시드면
 * 같은 수열이 나온다. 이 파일에서 난수를 쓰는 곳은 여기뿐이다.
 */
function mulberry32(seed: number): () => number {
  let state = seed | 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 소수 둘째 자리에서 자른다 — 부동소수 꼬리가 HTML 마다 달라 보이지 않게. */
function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

interface Placement {
  x: Float64Array;
  y: Float64Array;
}

/**
 * Fruchterman–Reingold 힘 배치.
 *
 * 표준 FR 에서 두 가지만 바꿨고, 둘 다 이유가 있다.
 *  1) 척력을 연결수로 가중한다((1+d_i)(1+d_j)). 허브 하나에 잎 41개가 붙은
 *     모양이 그냥 FR 이면 지름 몇 px 짜리 도넛으로 뭉쳐 읽히지 않는다.
 *     허브가 세게 밀어야 바큇살이 벌어진다.
 *  2) 척력에 거리 상한을 둔다(REPULSION_CUTOFF). 이 그래프는 덩어리가 여럿이라
 *     상한이 없으면 작은 덩어리가 화면 밖으로 밀려난다.
 * 인력은 FR 그대로 d²/k 다.
 */
function simulate(count: number, edges: Array<[number, number]>, degrees: number[]): Placement {
  const random = mulberry32(SEED);
  const x = new Float64Array(count);
  const y = new Float64Array(count);
  const dx = new Float64Array(count);
  const dy = new Float64Array(count);

  // 초기 배치는 원판 위 균등. 사각형 균등이면 모서리에서 출발한 점이 안으로
  // 들어오는 데에만 반복을 다 써버린다.
  for (let i = 0; i < count; i += 1) {
    const radius = Math.sqrt(random()) * Math.min(WIDTH, HEIGHT) * 0.42;
    const angle = random() * Math.PI * 2;
    x[i] = WIDTH / 2 + radius * Math.cos(angle);
    y[i] = HEIGHT / 2 + radius * Math.sin(angle);
  }

  const k = Math.sqrt((WIDTH * HEIGHT) / Math.max(count, 1));
  const cutoff = k * REPULSION_CUTOFF;
  const cutoff2 = cutoff * cutoff;
  let temperature = WIDTH / 8;

  for (let step = 0; step < ITERATIONS; step += 1) {
    dx.fill(0);
    dy.fill(0);

    for (let i = 0; i < count; i += 1) {
      for (let j = i + 1; j < count; j += 1) {
        let ux = x[i] - x[j];
        let uy = y[i] - y[j];
        let d2 = ux * ux + uy * uy;
        if (d2 < 1e-6) {
          // 정확히 겹치면 방향이 없다. 첨자로 방향을 만들어야 결정적으로 갈라진다.
          ux = (i - j) * 1e-3;
          uy = 1e-3;
          d2 = ux * ux + uy * uy;
        }
        if (d2 > cutoff2) continue;
        const force = (k * k * (1 + degrees[i]) * (1 + degrees[j])) / d2;
        dx[i] += ux * force;
        dy[i] += uy * force;
        dx[j] -= ux * force;
        dy[j] -= uy * force;
      }
    }

    for (const [a, b] of edges) {
      const ux = x[a] - x[b];
      const uy = y[a] - y[b];
      const distance = Math.hypot(ux, uy) || 1e-3;
      const force = distance / k; // 크기로는 d²/k. 방향 정규화를 곱해 접었다.
      dx[a] -= ux * force;
      dy[a] -= uy * force;
      dx[b] += ux * force;
      dy[b] += uy * force;
    }

    for (let i = 0; i < count; i += 1) {
      dx[i] += (WIDTH / 2 - x[i]) * GRAVITY * GRAVITY_X_SCALE;
      dy[i] += (HEIGHT / 2 - y[i]) * GRAVITY;
      // 한 걸음에 온도보다 멀리 가지 못한다. 온도가 식으면 그림이 굳는다.
      const move = Math.hypot(dx[i], dy[i]) || 1e-9;
      const limit = Math.min(move, temperature) / move;
      x[i] += dx[i] * limit;
      y[i] += dy[i] * limit;
    }

    temperature = Math.max(0.05, temperature * COOLING);
  }

  return { x, y };
}

/** 시뮬레이션 결과를 viewBox 안으로 옮긴다. 가로세로 비율은 그대로 둔다. */
function normalise(place: Placement, count: number): Array<{ x: number; y: number }> {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < count; i += 1) {
    minX = Math.min(minX, place.x[i]);
    maxX = Math.max(maxX, place.x[i]);
    minY = Math.min(minY, place.y[i]);
    maxY = Math.max(maxY, place.y[i]);
  }
  const scale = Math.min(
    (WIDTH - 2 * PAD) / (maxX - minX || 1),
    (HEIGHT - 2 * PAD) / (maxY - minY || 1),
  );
  const offsetX = (WIDTH - (maxX - minX) * scale) / 2 - minX * scale;
  const offsetY = (HEIGHT - (maxY - minY) * scale) / 2 - minY * scale;
  const points: Array<{ x: number; y: number }> = [];
  for (let i = 0; i < count; i += 1) {
    points.push({ x: round2(place.x[i] * scale + offsetX), y: round2(place.y[i] * scale + offsetY) });
  }
  return points;
}

/**
 * 연결이 하나도 없는 노드의 자리 — 관계 그림 아래 별도의 띠.
 *
 * 힘 계산에 넣지 않는다: 당길 간선이 없으니 중력과 척력만 남아 반지름이 같은
 * 고리를 만들고, 그 고리가 화면 크기를 잡아먹어 정작 관계 그림이 쪼그라든다.
 *
 * 예전에는 관계 그림의 빈 자리에 흩었다. 그건 틀렸다 — 자리에 뜻이 없다고 글로
 * 적어도 그림은 계속 뜻을 말한다. 어느 덩어리 옆에 놓인 점은 그 덩어리에 속한
 * 것처럼 읽히고, 흩어진 점들이 화면 전체를 성기게 만들어 정작 얽힌 부분이
 * 작아 보였다. 이제 선이 없는 노드는 선이 있는 그림 밖, 구분선 아래 한 줄로 모은다.
 * 자리 계산에 난수가 없어 이 배치도 결정적이다.
 */
function layoutTray(count: number): Array<{ x: number; y: number }> {
  if (count === 0) return [];
  const usable = WIDTH - 2 * PAD;
  const perRow = Math.max(1, Math.min(count, Math.floor(usable / TRAY_STEP) + 1));
  const rows = Math.ceil(count / perRow);
  const rowGap = Math.min(24, (TRAY_HEIGHT - 24) / Math.max(1, rows));
  const points: Array<{ x: number; y: number }> = [];
  for (let index = 0; index < count; index += 1) {
    const row = Math.floor(index / perRow);
    const column = index % perRow;
    const inRow = Math.min(perRow, count - row * perRow);
    // 각 줄을 가운데 정렬한다. 마지막 줄만 왼쪽에 몰리면 줄이 깨져 보인다.
    const span = (inRow - 1) * TRAY_STEP;
    const startX = WIDTH / 2 - span / 2;
    points.push({
      x: round2(startX + column * TRAY_STEP),
      y: round2(HEIGHT + 26 + row * rowGap),
    });
  }
  return points;
}

/**
 * 근거 노드의 자리 — 자기가 뒷받침하는 노드 곁의 위성.
 *
 * 힘 배치에 함께 넣지 않는 이유는 성능이 아니라 뜻이다. 근거는 도메인 노드끼리의
 * 얽힘에 참여하지 않는데, 같이 밀고 당기게 하면 근거 수가 많은 쪽이 덩어리를
 * 밀어내 관계 그림 자체가 달라진다. 근거를 켜고 끌 때마다 그림이 재배치되면
 * 같은 그래프를 두 번 읽어야 한다. 그래서 도메인 배치는 고정하고, 근거만 그
 * 위에 얹는다.
 *
 * 각도는 황금각으로 돌린다 — 같은 노드에 근거가 여럿 붙어도 겹치지 않는다.
 */
function layoutEvidence(
  anchorsOf: Map<string, Array<{ x: number; y: number }>>,
  order: string[],
): Map<string, { x: number; y: number }> {
  const GOLDEN_ANGLE = 2.39996323;
  const placed = new Map<string, { x: number; y: number }>();
  order.forEach((id, index) => {
    const anchors = anchorsOf.get(id) ?? [];
    // 가리키는 노드가 없으면 기준이 없다. 프레임 한가운데를 기준으로 삼되,
    // 화면은 그런 근거가 몇 개인지 따로 적는다.
    const cx = anchors.length
      ? anchors.reduce((sum, point) => sum + point.x, 0) / anchors.length
      : WIDTH / 2;
    const cy = anchors.length
      ? anchors.reduce((sum, point) => sum + point.y, 0) / anchors.length
      : HEIGHT / 2;
    const angle = index * GOLDEN_ANGLE;
    const distance = 13 + (index % 3) * 4;
    placed.set(id, {
      x: round2(Math.min(WIDTH - 6, Math.max(6, cx + distance * Math.cos(angle)))),
      y: round2(Math.min(HEIGHT - 6, Math.max(6, cy + distance * Math.sin(angle)))),
    });
  });
  return placed;
}

/** 같은 스냅샷을 두 번 계산하지 않는다. 좌표가 순수 함수라 캐시해도 그림이 안 바뀐다. */
let layoutCache: { key: string; view: GraphView } | null = null;

/**
 * 베이스 그래프를 읽어 도식 좌표까지 계산한다.
 *
 * 읽기에 실패하면 빈 캔버스를 돌려주지 않고 실패 사유를 돌려준다 — 관계가
 * 없다는 말과 읽지 못했다는 말은 정반대이고, 빈 그림은 앞쪽으로 읽힌다.
 */
export async function buildGraphView(): Promise<GraphLoad> {
  let snapshot: Awaited<ReturnType<typeof loadBaseGraph>>;
  try {
    snapshot = await loadBaseGraph();
  } catch (cause) {
    return { ok: false, reason: cause instanceof Error ? cause.message : String(cause) };
  }

  const { entities, events, observations, relations, evidence, systemProvenance } = snapshot;

  const cacheKey = [
    snapshot.version,
    entities.length,
    events.length,
    observations.length,
    relations.length,
    evidence.length,
  ].join(":");
  if (layoutCache?.key === cacheKey) {
    return { ok: true, view: { ...layoutCache.view, loadedAt: snapshot.loadedAt } };
  }

  // 1) 노드 후보 — 근거(evidence)는 노드로 넣지 않는다. 아래 omitted 에서 이유를 밝힌다.
  const entityIds = new Set(entities.map((entity) => entity.entityId));
  const eventIds = new Set(events.map((event) => event.eventId));
  const observationIds = new Set(observations.map((item) => item.observationId));
  const groupOf = new Map<string, GroupKey>();
  const name = new Map<string, string>();
  const type = new Map<string, string>();

  for (const entity of entities) {
    groupOf.set(entity.entityId, GROUP_OF_ENTITY_TYPE[entity.entityType] ?? "instrument");
    name.set(entity.entityId, entity.canonicalName);
    type.set(entity.entityId, entity.entityType);
  }
  for (const event of events) {
    groupOf.set(event.eventId, "event");
    name.set(event.eventId, event.title);
    type.set(event.eventId, event.eventType);
  }
  for (const observation of observations) {
    groupOf.set(observation.observationId, "observation");
    // 관측치에는 표기명 필드가 없다. 지어내지 않고 id 를 그대로 쓴다.
    name.set(observation.observationId, observation.observationId);
    type.set(observation.observationId, "Observation");
  }

  // 2) 관계를 세 갈래로 가른다. 어느 갈래에도 안 드는 건 따로 센다.
  const evidenceIds = new Set(evidence.map((item) => item.evidenceId));
  const relationIds = new Set(relations.map((item) => item.relationId));

  const semantic: typeof relations = [];
  const nodeToEvidence: typeof relations = [];
  let evidenceEdgesFromRelation = 0;
  let unclassifiedRelations = 0;

  for (const relation of relations) {
    const fromNode = groupOf.has(relation.fromEntityId);
    const toNode = groupOf.has(relation.toEntityId);
    if (fromNode && toNode) semantic.push(relation);
    else if (evidenceIds.has(relation.toEntityId) && fromNode) nodeToEvidence.push(relation);
    else if (evidenceIds.has(relation.toEntityId) && relationIds.has(relation.fromEntityId))
      evidenceEdgesFromRelation += 1;
    else unclassifiedRelations += 1;
  }

  // 3) 연결수. 도식에 그려질 간선만 센다 — 화면의 "연결 n건"이 그림과 어긋나면 안 된다.
  const degree = new Map<string, number>();
  for (const relation of semantic) {
    degree.set(relation.fromEntityId, (degree.get(relation.fromEntityId) ?? 0) + 1);
    degree.set(relation.toEntityId, (degree.get(relation.toEntityId) ?? 0) + 1);
  }

  // 4) 순서를 완전히 정한다. 연결수가 같으면 식별자로 가른다 — 시뮬레이션의 초기
  //    좌표가 이 순서를 따르므로, 순서가 흔들리면 그림도 흔들린다.
  const linkedIds = [...groupOf.keys()]
    .filter((id) => (degree.get(id) ?? 0) > 0)
    .sort((a, b) => degree.get(b)! - degree.get(a)! || a.localeCompare(b));
  const unlinkedIds = [...groupOf.keys()]
    .filter((id) => !(degree.get(id) ?? 0))
    .sort((a, b) => a.localeCompare(b));

  const indexOf = new Map(linkedIds.map((id, index) => [id, index]));
  const simEdges: Array<[number, number]> = semantic.map((relation) => [
    indexOf.get(relation.fromEntityId)!,
    indexOf.get(relation.toEntityId)!,
  ]);
  const degrees = linkedIds.map((id) => degree.get(id)!);

  const positions = new Map<string, { x: number; y: number }>();
  if (linkedIds.length > 0) {
    const points = normalise(simulate(linkedIds.length, simEdges, degrees), linkedIds.length);
    linkedIds.forEach((id, index) => positions.set(id, points[index]));
  }
  const tray = layoutTray(unlinkedIds.length);
  unlinkedIds.forEach((id, index) => positions.set(id, tray[index]));

  const maxDegree = Math.max(1, ...degrees);
  const radiusOf = (value: number) =>
    round2(RADIUS_BASE + RADIUS_SPAN * Math.sqrt(value / maxDegree));

  // 그리는 순서 = 탭 순서. 허브를 먼저 놓아 Tab 두어 번에 가장 많이 연결된
  // 노드에 닿게 한다. 이어서 연결 없는 노드가 온다.
  const nodes: NodeView[] = [...linkedIds, ...unlinkedIds].map((id) => ({
    id,
    group: groupOf.get(id)!,
    name: name.get(id)!,
    type: type.get(id)!,
    degree: degree.get(id) ?? 0,
    x: positions.get(id)!.x,
    y: positions.get(id)!.y,
    r: radiusOf(degree.get(id) ?? 0),
  }));

  const edges: EdgeView[] = semantic.map((relation) => {
    const a = positions.get(relation.fromEntityId)!;
    const b = positions.get(relation.toEntityId)!;
    return {
      id: relation.relationId,
      from: relation.fromEntityId,
      to: relation.toEntityId,
      relationType: relation.relationType,
      x1: a.x,
      y1: a.y,
      x2: b.x,
      y2: b.y,
    };
  });

  const groups: GroupView[] = GROUPS.map((group) => ({
    ...group,
    count: nodes.filter((node) => node.group === group.key).length,
  }));

  /*
   * 근거 계층. 기본 도식에서는 빼 두되 켤 수 있게 좌표까지 미리 접는다.
   *
   * 뺀 채로만 두면 도식이 관계의 3분의 1만 보여주면서 "관계가 이것뿐"으로
   * 읽히고, 늘 켜 두면 근거선이 나머지를 덮어 도메인 관계를 못 읽는다. 어느
   * 쪽도 정답이 아니라 둘 다 필요해서, 끄고 켤 수 있는 계층으로 만든다.
   */
  const evidenceAnchors = new Map<string, Array<{ x: number; y: number }>>();
  for (const relation of nodeToEvidence) {
    const anchor = positions.get(relation.fromEntityId);
    if (!anchor) continue;
    const list = evidenceAnchors.get(relation.toEntityId);
    if (list) list.push(anchor);
    else evidenceAnchors.set(relation.toEntityId, [anchor]);
  }
  // 순서를 완전히 정한다 — 좌표가 순서에 기대므로 흔들리면 그림도 흔들린다.
  const evidenceOrder = [...evidence]
    .map((item) => item.evidenceId)
    .sort((a, b) => (evidenceAnchors.get(b)?.length ?? 0) - (evidenceAnchors.get(a)?.length ?? 0) || a.localeCompare(b));
  const evidencePositions = layoutEvidence(evidenceAnchors, evidenceOrder);
  const evidenceTitle = new Map(evidence.map((item) => [item.evidenceId, item.title]));

  const evidenceNodes: NodeView[] = evidenceOrder.map((id) => ({
    id,
    group: "evidence",
    // 근거에는 표기명 대신 제목이 있다. 지어내지 않고 제목을 그대로 쓴다.
    name: evidenceTitle.get(id) ?? id,
    type: "Evidence",
    degree: evidenceAnchors.get(id)?.length ?? 0,
    x: evidencePositions.get(id)!.x,
    y: evidencePositions.get(id)!.y,
    // 근거는 배경이지 주인공이 아니다. 크기를 연결수에 맡기지 않고 작게 고정한다.
    r: 2.4,
  }));

  const evidenceEdges: EdgeView[] = nodeToEvidence.map((relation) => {
    const a = positions.get(relation.fromEntityId)!;
    const b = evidencePositions.get(relation.toEntityId)!;
    return {
      id: relation.relationId,
      from: relation.fromEntityId,
      to: relation.toEntityId,
      relationType: relation.relationType,
      x1: a.x,
      y1: a.y,
      x2: b.x,
      y2: b.y,
    };
  });

  const view: GraphView = {
    version: snapshot.version,
    configuredPath: tradeGraphConfig.baseGraphPath,
    loadedAt: snapshot.loadedAt,
    counts: {
      entities: entities.length,
      events: events.length,
      observations: observations.length,
      relations: relations.length,
      evidence: evidence.length,
      systemProvenance: systemProvenance.length,
    },
    drawn: {
      nodes: nodes.length,
      edges: edges.length,
      entities: nodes.filter((node) => entityIds.has(node.id)).length,
      events: nodes.filter((node) => eventIds.has(node.id)).length,
      observations: nodes.filter((node) => observationIds.has(node.id)).length,
      unlinkedEntities: unlinkedIds.filter((id) => entityIds.has(id)).length,
      unlinkedEvents: unlinkedIds.filter((id) => eventIds.has(id)).length,
      unlinkedObservations: unlinkedIds.filter((id) => observationIds.has(id)).length,
    },
    omitted: {
      evidenceNodes: evidence.length,
      evidenceEdgesFromNode: nodeToEvidence.length,
      evidenceEdgesFromRelation,
      unclassifiedRelations,
    },
    validation: {
      criticalErrors: snapshot.validation.criticalErrors.length,
      warnings: snapshot.validation.warnings.length,
    },
    groups,
    nodes,
    edges,
    evidence: {
      nodes: evidenceNodes,
      edges: evidenceEdges,
      withoutNodeAnchor: evidenceNodes.filter((node) => node.degree === 0).length,
      group: { ...EVIDENCE_GROUP, count: evidenceNodes.length },
    },
    maxDegree,
    width: WIDTH,
    height: unlinkedIds.length > 0 ? HEIGHT + TRAY_HEIGHT : HEIGHT,
    trayTop: unlinkedIds.length > 0 ? HEIGHT : null,
  };

  layoutCache = { key: cacheKey, view };
  return { ok: true, view };
}
