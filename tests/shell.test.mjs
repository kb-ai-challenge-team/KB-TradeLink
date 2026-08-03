import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);
const baseUrl = process.env.TEST_BASE_URL;

/** 탭 6개는 이 목록이 정본이다. 화면·테스트가 갈라지지 않도록 한 곳에서 정의한다. */
const TABS = [
  { href: "/dashboard", label: "대시보드" },
  { href: "/trades", label: "수출입관리" },
  { href: "/analysis", label: "AI분석" },
  { href: "/schedule", label: "수출입 일정" },
  { href: "/market", label: "시장신호" },
  { href: "/graph", label: "그래프" },
];

test("TopNav 가 탭 6개를 모두 정의한다", async () => {
  const nav = await readFile(new URL("app/components/TopNav.tsx", root), "utf8");
  for (const tab of TABS) {
    assert.match(nav, new RegExp(`"${tab.href}"`), `${tab.href} 탭이 없다`);
    assert.match(nav, new RegExp(tab.label), `${tab.label} 라벨이 없다`);
  }
});

test("layout 이 셸을 소유한다", async () => {
  const layout = await readFile(new URL("app/layout.tsx", root), "utf8");
  assert.match(layout, /TopNav/, "layout 이 TopNav 를 렌더하지 않는다");
  assert.match(layout, /app-footer/, "고지 푸터가 layout 에 없다");
  assert.match(layout, /main-content/, "본문 랜드마크가 layout 에 없다");
  // 기존 계약 — 깨뜨리면 안 된다
  assert.match(layout, /lang="ko"/);
  assert.match(layout, /generateMetadata/);
});

test("고지 문구는 셸에 단 한 번만 있다", async () => {
  const layout = await readFile(new URL("app/layout.tsx", root), "utf8");
  assert.match(layout, /최종 확인/, "승인 단정 금지 고지가 셸에 없다");

  // AI분석 탭은 뷰 파일로 분해됐다 — 어느 조각에도 셸 고지가 복제되면 안 된다
  const analysis = (
    await Promise.all(
      [
        "app/analysis/AnalysisApp.tsx",
        "app/analysis/AnalysisChat.tsx",
        "app/analysis/views/SummaryView.tsx",
        "app/analysis/views/RiskView.tsx",
        "app/analysis/views/HedgeView.tsx",
        "app/analysis/views/FinanceView.tsx",
        "app/analysis/views/DocumentsView.tsx",
      ].map((file) => readFile(new URL(file, root), "utf8")),
    )
  ).join("\n");
  assert.doesNotMatch(
    analysis,
    /최종 확인/,
    "고지 문구는 셸에만 있어야 한다 — AI분석 탭에 중복되어 있다",
  );
});

test("AI분석 뷰가 파일로 분해돼 있다", async () => {
  const files = [
    "app/analysis/AnalysisApp.tsx",
    "app/analysis/views/SummaryView.tsx",
    "app/analysis/views/RiskView.tsx",
    "app/analysis/views/HedgeView.tsx",
    "app/analysis/views/FinanceView.tsx",
    "app/analysis/views/DocumentsView.tsx",
    "app/analysis/views/SignalsView.tsx",
  ];
  for (const file of files) {
    const source = await readFile(new URL(file, root), "utf8");
    assert.ok(source.length > 0, `${file} 이 비어 있다`);
  }
});

test("안전 고지는 분해 후에도 살아 있다", async () => {
  const [risk, finance, chat] = await Promise.all([
    readFile(new URL("app/analysis/views/RiskView.tsx", root), "utf8"),
    readFile(new URL("app/analysis/views/FinanceView.tsx", root), "utf8"),
    readFile(new URL("app/analysis/AnalysisChat.tsx", root), "utf8"),
  ]);
  assert.match(risk, /하드 블록/, "하드블록 표기가 없다");
  assert.match(finance, /승인 가능성을 단정하지 않습니다/, "승인 단정 금지 고지가 없다");
  assert.match(
    chat,
    /기업문서\s*학습\s*미사용|기업문서.*학습에 사용하지 않/,
    "문서 학습 미사용 고지가 없다",
  );
});

test("AI 챗은 우하단 버튼으로 여닫는 오버레이다", async () => {
  const [chat, app, css] = await Promise.all([
    readFile(new URL("app/analysis/AnalysisChat.tsx", root), "utf8"),
    readFile(new URL("app/analysis/AnalysisApp.tsx", root), "utf8"),
    readFile(new URL("app/globals.css", root), "utf8"),
  ]);

  // 버튼은 이름과 상태를 가진 진짜 버튼이어야 한다 — 클릭 핸들러 붙인 div 가 아니다
  assert.match(chat, /assistant-fab/, "우하단 챗 버튼이 없다");
  assert.match(chat, /aria-expanded=\{open\}/, "버튼이 열림 상태를 알리지 않는다");
  assert.match(chat, /aria-label=\{open \?/, "버튼에 접근 가능한 이름이 없다");
  assert.match(chat, /role="dialog"/, "패널에 역할이 없다");
  assert.match(chat, /aria-label="AI 어시스턴트"/, "패널에 라벨이 없다");
  assert.match(chat, /"Escape"/, "Escape 로 닫히지 않는다");

  // 닫아도 언마운트하지 않는다 — 대화 스레드가 접었다 펴는 사이에 사라지면 안 된다
  assert.match(chat, /hidden=\{!open\}/, "닫을 때 패널을 언마운트하면 대화가 날아간다");
  assert.match(css, /\.assistant\[hidden\]/, "감춘 패널을 실제로 숨기는 규칙이 없다");

  // 거래가 바뀌면 스레드는 여전히 초기화된다
  assert.match(chat, /setMessages\(\[GREETING\]\)/, "거래 전환 시 대화를 비우지 않는다");

  // 오버레이라 본문을 밀지 않는다. 2열 그리드는 되살아나면 안 된다.
  assert.match(css, /\.assistant\s*\{[^}]*position:\s*fixed/, "패널이 fixed 오버레이가 아니다");
  assert.doesNotMatch(app, /analysis-split/, "본문이 다시 2열로 갈라졌다");
  assert.doesNotMatch(css, /\.analysis-split/, "죽은 2열 그리드 CSS 가 남아 있다");
  assert.doesNotMatch(css, /with-assistant/, "페이지를 밀던 옛 드로어 보정이 되살아났다");

  // 두 줄짜리 고지는 패널 안에 그대로 있어야 한다
  assert.match(chat, /답변은 의사결정 보조이며/, "의사결정 보조 고지가 없다");
});

test("DealPicker 가 거래 목록을 읽고 /analysis 로 이동한다", async () => {
  const source = await readFile(new URL("app/analysis/DealPicker.tsx", root), "utf8");
  assert.match(source, /\/api\/deals/, "거래 목록 API 를 읽지 않는다");
  assert.match(source, /\/analysis\//, "선택 시 /analysis 로 이동하지 않는다");
  assert.doesNotMatch(source, /\/deals\/\$\{/, "옛 워크스페이스 경로로 이동한다");
});

test("탭 6개 경로가 모두 응답한다", { skip: !baseUrl }, async () => {
  for (const path of ["/dashboard", "/trades", "/schedule", "/market", "/graph"]) {
    const response = await fetch(new URL(path, baseUrl), { redirect: "follow" });
    assert.equal(response.status, 200, `${path} 가 ${response.status} 를 반환했다`);
  }
});

test("옛 워크스페이스 주소는 AI분석으로 영구 이동한다", { skip: !baseUrl }, async () => {
  const response = await fetch(new URL("/deals/TP-000000-NOPE", baseUrl), {
    redirect: "manual",
  });
  assert.equal(response.status, 308, "308 이 아니다");
  assert.match(
    response.headers.get("location") ?? "",
    /\/analysis\/TP-000000-NOPE$/,
    "리다이렉트 목적지가 /analysis 가 아니다",
  );
});

test("대시보드가 6블록을 모두 렌더한다", { skip: !baseUrl }, async () => {
  const response = await fetch(new URL("/dashboard", baseUrl));
  assert.equal(response.status, 200);
  const html = await response.text();
  for (const label of [
    "주의가 필요한 거래",
    "이번 주 기한",
    "수출·수입 요약",
    "최근 거래",
    "환율",
    "시장 신호",
  ]) {
    assert.ok(html.includes(label), `${label} 블록이 없다`);
  }
});

test("상단바 상태 API 가 기준시각과 주의 목록을 준다", { skip: !baseUrl }, async () => {
  const response = await fetch(new URL("/api/shell/status", baseUrl));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(typeof body.asOf, "string");
  // 벨은 목록 길이가 아니라 total 을 건수로 쓴다 — 목록은 상한까지만 담긴다
  assert.ok(Array.isArray(body.attention.items), "주의 목록이 배열이 아니다");
  assert.equal(typeof body.attention.total, "number", "전체 건수를 주지 않는다");
  assert.ok(
    body.attention.total >= body.attention.items.length,
    "전체 건수가 목록 길이보다 작다 — 잘린 건수를 알 수 없다",
  );
  assert.equal(
    body.attention.hidden,
    body.attention.total - body.attention.items.length,
    "잘린 건수가 전체−목록과 다르다",
  );
});

test("일정 탭이 전 거래 기한과 거래 필터를 보여준다", { skip: !baseUrl }, async () => {
  const response = await fetch(new URL("/schedule", baseUrl));
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.ok(html.includes("수출입 일정"), "제목이 없다");
  assert.ok(html.includes("전체 거래"), "거래 필터가 없다");
});

test("일정 탭이 이번 달 캘린더를 렌더한다", { skip: !baseUrl }, async () => {
  const response = await fetch(new URL("/schedule", baseUrl));
  assert.equal(response.status, 200);
  const html = await response.text();

  // 요일 머리글은 <th scope="col"> 이어야 한다 — div 격자는 스크린리더에서 달력이 아니다
  for (const day of ["일", "월", "화", "수", "목", "금", "토"]) {
    assert.ok(
      html.includes(`<th scope="col">${day}</th>`),
      `요일 머리글 ${day} 가 표 머리글로 없다`,
    );
  }

  // 기본값은 이번 달이다. KST 기준 — 화면의 D-n 과 같은 기준이어야 한다.
  const kst = new Date(Date.now() + 9 * 3_600_000).toISOString();
  const label = `${Number(kst.slice(0, 4))}년 ${Number(kst.slice(5, 7))}월`;
  assert.ok(html.includes(label), `이번 달 제목(${label})이 없다`);
});

test("AI분석 첫 화면은 분석할 거래를 고르게 한다", { skip: !baseUrl }, async () => {
  /*
   * /analysis 는 더 이상 최근 거래로 리다이렉트하지 않는다.
   * 등록과 분석이 분리되면서 "등록만 된 거래"가 존재하게 됐고, 판정이 없는 거래로
   * 워크벤치를 열면 빈 카드만 늘어선다. 그래서 여기서 거래를 고르고 분석을 시작한다.
   */
  const entry = await fetch(new URL("/analysis", baseUrl), { redirect: "follow" });
  assert.equal(entry.status, 200, `/analysis 가 ${entry.status} 를 반환했다`);
  assert.equal(
    new URL(entry.url).pathname,
    "/analysis",
    "/analysis 가 거래 화면으로 리다이렉트됐다 — 분석은 사람이 시작해야 한다",
  );

  const html = await entry.text();
  assert.ok(html.includes("AI 분석"), "분석 시작 화면 제목이 없다");
  assert.ok(
    html.includes('data-testid="start-analysis"'),
    "분석 시작 버튼이 없다 — 첫 화면이 분석을 시작할 수 없다",
  );
  assert.match(html, /data-testid="launcher-deal-[^"]+"/u, "고를 수 있는 거래 카드가 없다");
});

test("AI분석의 시장 신호 서브탭이 열린다", { skip: !baseUrl }, async () => {
  // 거래번호를 지어내지 않는다 — 실제로 존재하는 거래를 목록에서 받아 그 ?view=signals 를 연다.
  const list = await fetch(new URL("/api/deals", baseUrl));
  assert.equal(list.status, 200, `/api/deals 가 ${list.status} 를 반환했다`);
  const { deals } = await list.json();
  assert.ok(deals.length > 0, "거래가 하나도 없어 서브탭을 확인할 수 없다");

  const dealPath = `/analysis/${deals[0].dealId}`;
  const response = await fetch(new URL(`${dealPath}?view=signals`, baseUrl));
  assert.equal(response.status, 200, `signals 서브탭이 ${response.status} 를 반환했다`);
  const html = await response.text();
  assert.ok(html.includes("시장 신호"), "시장 신호 서브탭 라벨이 없다");
  assert.ok(html.includes('data-testid="subtab-signals"'), "signals 서브탭 버튼이 없다");
});

test("시장신호·그래프 탭이 내용을 렌더한다", { skip: !baseUrl }, async () => {
  const market = await fetch(new URL("/market", baseUrl));
  assert.equal(market.status, 200);
  assert.ok((await market.text()).includes("시장 신호"), "시장신호 제목이 없다");

  const graph = await fetch(new URL("/graph", baseUrl));
  assert.equal(graph.status, 200);
  const html = await graph.text();
  // 데이터 연동 목록은 설정 탭에서 그래프 탭으로 옮겨왔다 — 출처를 적는 유일한 화면이다
  assert.ok(html.includes("데이터 연동"), "연동 상태 섹션이 없다");
  assert.ok(html.includes("관계 도식"), "도식 섹션이 없다");
  assert.ok(html.includes("그래프 구성"), "구성 섹션이 없다");
  // 도식은 이미지 역할 + 요약 라벨을 갖는다. 라벨 없는 캔버스를 그리면 안 된다.
  assert.match(html, /<svg[^>]*role="img"/, "도식 SVG 에 role=img 가 없다");
  assert.match(html, /<svg[^>]*aria-label="[^"]+"/, "도식 SVG 에 요약 aria-label 이 없다");
});

test("옛 설정 주소는 사라졌다", { skip: !baseUrl }, async () => {
  const response = await fetch(new URL("/settings", baseUrl), { redirect: "manual" });
  assert.equal(response.status, 404, `/settings 가 ${response.status} 를 반환했다`);
});

test("그래프 탭의 개수는 레지스트리 파일을 센 값이다", { skip: !baseUrl }, async () => {
  // 화면이 숫자를 지어내지 않는지 확인한다 — 파일을 직접 세서 대조한다.
  // 버전을 박아두면 베이스 그래프를 올릴 때마다 조용히 옛 파일을 센다.
  // 앱과 같은 기본값(lib/env.ts)을 읽어 항상 현행 레지스트리와 대조한다.
  const basePath = process.env.TRADEGRAPH_BASE_GRAPH_PATH ?? "data/tradegraph/base-v0.4";
  const countLines = async (file) =>
    (await readFile(new URL(`${basePath}/${file}`, root), "utf8"))
      .split(/\r?\n/u)
      .filter((line) => line.trim()).length;

  const [entities, events, observations, relations, evidence] = await Promise.all(
    [
      "04_entity_registry.jsonl",
      "05_event_registry.jsonl",
      "06_observation_registry.jsonl",
      "07_relation_registry.jsonl",
      "08_evidence_registry.jsonl",
    ].map(countLines),
  );

  const response = await fetch(new URL("/graph", baseUrl));
  assert.equal(response.status, 200);
  const html = await response.text();

  // 구성표는 <span>라벨</span><strong>값</strong> 꼴이다
  for (const [label, count] of [
    ["엔티티", entities],
    ["사건", events],
    ["관측치", observations],
    ["관계", relations],
    ["근거", evidence],
  ]) {
    assert.match(
      html,
      new RegExp(`<span>${label}</span><strong>${count}</strong>`),
      `${label} 개수가 레지스트리(${count})와 다르다`,
    );
  }

  // 뺀 것을 개수로 말해야 한다 — 말없이 자른 도식은 "관계가 이것뿐"으로 읽힌다.
  // React 는 문장 안의 값 사이에 <!-- --> 를 끼워 넣으므로 지우고 본다.
  const text = html.replaceAll("<!-- -->", "");
  assert.ok(text.includes("도식에서 뺀 것"), "생략 사실을 적지 않는다");

  // 도식은 이제 간선이 없는 노드까지 전부 그린다. 그래서 "그린 것"의 개수는
  // 레지스트리 줄 수와 정확히 같아야 한다 — 어림이 아니라 대조로 확인한다.
  assert.match(
    text,
    new RegExp(
      `모든 노드 ${entities + events + observations}개 \\(엔티티 ${entities} · 사건 ${events} · 관측치 ${observations}\\)`,
    ),
    "그린 노드 수가 레지스트리 줄 수와 다르다",
  );
  assert.match(text, /관계 \d+건/, "그린 관계 건수를 적지 않는다");
  // 선이 붙지 않은 점이 몇 개인지도 밝혀야 한다. 안 밝히면 저 점들이 무엇인지 알 길이 없다.
  assert.match(text, /간선이 없는 엔티티 \d+개/, "선 없이 그린 노드 수를 적지 않는다");
  // 뺀 것(근거 계층)은 종류별 건수까지 적어야 한다.
  assert.match(
    text,
    new RegExp(`근거 노드 ${evidence}개와 근거 연결 \\d+건\\(노드→근거 \\d+ · 관계→근거 \\d+\\)`),
    "생략한 근거 건수를 적지 않는다",
  );
});
