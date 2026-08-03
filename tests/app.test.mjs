import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import test, { after } from "node:test";

const root = new URL("../", import.meta.url);

/**
 * SSR 스모크 테스트.
 * Cloudflare Worker 번들(dist/server/index.js)을 직접 import 하던 방식은
 * EC2/Node 전환으로 제거했다. 서버가 떠 있을 때만 실행한다.
 *
 *   pnpm build && pnpm start &
 *   TEST_BASE_URL=http://localhost:3000 pnpm test
 */
const baseUrl = process.env.TEST_BASE_URL;

/**
 * 테스트용 거래를 한 번 만들고 재사용한다.
 *
 * 화면·API 가 전부 거래 단위로 바뀌었다 — `/trades` 가 목록이고 워크스페이스는
 * `/analysis/{id}` 다. 전역 엔드포인트(`/api/hedge` 단독)는 더 이상 존재하지 않는다.
 */
let dealPromise = null;
function testDeal() {
  dealPromise ??= (async () => {
    const response = await fetch(new URL("/api/deals", baseUrl), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        companyName: "테스트 케이뷰티랩",
        direction: "export",
        counterpartyCountry: "베트남",
        counterpartyName: "HANOI BEAUTY TRADING JSC",
        currency: "USD",
        amount: 250000,
        paymentMethod: "LC_USANCE",
        latestShipmentDate: "2026-09-18",
        expectedPaymentDate: "2026-10-28",
        offsettingFlows: [{ amount: 80000, dueDate: "2026-09-14" }],
      }),
    });
    const body = await response.json();
    assert.ok(body.dealId, `테스트 거래 생성 실패: ${JSON.stringify(body).slice(0, 200)}`);
    return body.dealId;
  })();
  return dealPromise;
}

/**
 * 만든 거래는 반드시 되돌린다.
 *
 * `DATABASE_URL` 은 배포된 서버와 같은 공유 DB 를 가리킨다. 정리하지 않으면
 * 테스트를 돌릴 때마다 동일한 "테스트 케이뷰티랩" 행이 쌓이고, 그게 그대로
 * 대시보드·거래목록·캘린더·시장신호에 시연 데이터인 척 섞인다.
 * 실제로 그렇게 27건이 쌓여 데모 화면을 뒤덮은 적이 있다.
 */
after(async () => {
  if (!dealPromise) return;
  const dealId = await dealPromise.catch(() => null);
  if (!dealId) return;
  const response = await fetch(new URL(`/api/deals/${dealId}`, baseUrl), { method: "DELETE" });
  // 정리 실패는 조용히 넘기지 않는다 — 다음 사람이 오염된 DB 를 물려받는다
  assert.ok(response.ok, `테스트 거래 ${dealId} 정리 실패 (HTTP ${response.status})`);
});

async function workspaceHtml() {
  const dealId = await testDeal();
  const response = await fetch(new URL(`/analysis/${dealId}`, baseUrl), {
    headers: { accept: "text/html" },
  });
  assert.equal(response.status, 200);
  return response.text();
}

test("server-renders the deal list at /trades", { skip: !baseUrl }, async () => {
  const response = await fetch(new URL("/trades", baseUrl), { headers: { accept: "text/html" } });

  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/i);

  const html = await response.text();
  assert.match(html, /<title>KB TradeLink \| 수출입 금융 리스크·실행 지원<\/title>/i);
  assert.match(html, /새 거래 등록/, "등록 진입점이 없다");
  assert.doesNotMatch(html, /codex-preview|Your site is taking shape|SkeletonPreview/);
});

test("/ redirects to /dashboard", { skip: !baseUrl }, async () => {
  const response = await fetch(baseUrl, { redirect: "manual" });

  assert.ok(response.status >= 300 && response.status < 400, `루트가 리다이렉트하지 않는다 (${response.status})`);
  assert.match(
    response.headers.get("location") ?? "",
    /\/dashboard$/,
    "루트 리다이렉트 목적지가 /dashboard 가 아니다",
  );
});

test("server-renders the deal workspace with that deal's own values", { skip: !baseUrl }, async () => {
  const html = await workspaceHtml();
  // 화면이 fixture 가 아니라 등록한 거래를 그린다
  assert.match(html, /테스트 케이뷰티랩/, "등록한 기업명이 화면에 없다");
  assert.match(html, /250,000/, "등록한 계약금액이 화면에 없다");
});

test("unknown deal returns 404", { skip: !baseUrl }, async () => {
  const response = await fetch(new URL("/analysis/TP-000000-NOPE", baseUrl), {
    headers: { accept: "text/html" },
  });
  assert.equal(response.status, 404);
});

test("health endpoint hides internals from unauthenticated callers", { skip: !baseUrl }, async () => {
  const response = await fetch(new URL("/api/health", baseUrl));
  const body = await response.json();

  assert.ok(["ok", "degraded"].includes(body.status));
  // 인터넷에 열려 있는 응답이다 — 내부 구성이 하나라도 보이면 회귀다.
  assert.equal(body.mode, undefined, "데이터 모드가 공개로 새면 안 된다");
  assert.equal(body.model, undefined, "모델명이 공개로 새면 안 된다");
  assert.equal(body.services, undefined, "서비스 상세가 공개로 새면 안 된다");
});

test("health endpoint reports runtime and data mode when authorized", { skip: !baseUrl || !process.env.HEALTH_TOKEN }, async () => {
  const response = await fetch(new URL("/api/health", baseUrl), {
    headers: { authorization: `Bearer ${process.env.HEALTH_TOKEN}` },
  });
  const body = await response.json();

  assert.ok(["ok", "degraded"].includes(body.status));
  assert.ok(body.mode, "데이터 모드가 응답에 있어야 한다");
  assert.ok(body.services.database, "DB 상태가 응답에 있어야 한다");
});

test("health endpoint rejects a wrong token", { skip: !baseUrl }, async () => {
  const response = await fetch(new URL("/api/health", baseUrl), {
    headers: { authorization: "Bearer not-the-token" },
  });
  const body = await response.json();
  assert.equal(body.services, undefined, "틀린 토큰에 상세를 주면 안 된다");
});

test("starter preview is fully removed and product safeguards are present", async () => {
  const [page, layout, app, css, packageJson] = await Promise.all([
    readFile(new URL("app/trades/page.tsx", root), "utf8"),
    readFile(new URL("app/layout.tsx", root), "utf8"),
    Promise.all([
      readFile(new URL("app/analysis/views/RiskView.tsx", root), "utf8"),
      readFile(new URL("app/analysis/views/FinanceView.tsx", root), "utf8"),
      readFile(new URL("app/analysis/AnalysisChat.tsx", root), "utf8"),
    ]).then((parts) => parts.join("\n")),
    readFile(new URL("app/globals.css", root), "utf8"),
    readFile(new URL("package.json", root), "utf8"),
  ]);

  const workspace = await readFile(new URL("app/analysis/[dealId]/page.tsx", root), "utf8");
  assert.match(page, /listDeals/, "루트가 거래 목록을 읽지 않는다");
  assert.match(workspace, /getDeal\(dealId\)/, "워크스페이스가 DB 에서 거래를 읽지 않는다");
  assert.match(workspace, /twin=\{twin\}/, "워크스페이스가 twin 을 넘기지 않는다");
  assert.match(layout, /lang="ko"/);
  assert.match(layout, /generateMetadata/);
  // 안전 고지는 문구가 바뀔 수 있으므로 **요건**으로 검사한다.
  // (표현을 고정하면 리라이트 때마다 테스트가 깨지고, 결국 테스트를 지우게 된다)
  assert.match(app, /승인 가능성을 단정하지 않습니다|최종 확인/, "승인 단정 금지 고지가 없다");
  // 문구는 리라이트마다 바뀐다 — 두 표현을 모두 허용하되 고지 자체는 강제한다
  assert.match(
    app,
    /기업문서\s*학습\s*미사용|기업문서.*학습에 사용하지 않/,
    "문서 학습 미사용 고지가 없다",
  );
  assert.match(app, /하드 블록/, "하드블록 표기가 없다");
  assert.match(css, /prefers-reduced-motion:\s*reduce/);
  assert.doesNotMatch(packageJson, /react-loading-skeleton/);

  await assert.rejects(access(new URL("app/_sites-preview", root)));
  await assert.rejects(access(new URL("public/_sites-preview", root)));
});

/**
 * 등록 화면의 계약 — 서류가 흐름을 이끈다.
 *
 * 렌더 결과가 아니라 소스를 검사한다. 이 화면의 규칙은 "무엇이 그려지는가"가 아니라
 * "무엇이 절대 일어나면 안 되는가"라서, 되돌아올 회귀도 코드 모양으로 되돌아온다.
 */
test("업로드는 분석을 시작하지 않고, 서류 없이는 등록할 수 없다", async () => {
  const [list, intake] = await Promise.all([
    readFile(new URL("app/trades/DealList.tsx", root), "utf8"),
    readFile(new URL("app/components/PackageIntake.tsx", root), "utf8"),
  ]);

  // 1) 업로드 콜백(applyIntake)이 등록·분석을 부르면, 사람은 읽어낸 값을 보기도 전에 판정을 받는다
  const applyIntake = list.slice(
    list.indexOf("const applyIntake"),
    list.indexOf("const remove = useCallback"),
  );
  assert.ok(applyIntake.length > 100, "applyIntake 를 찾지 못했다 — 테스트가 낡았다");
  assert.doesNotMatch(applyIntake, /\bcreate\(/, "업로드가 곧바로 등록·분석을 돌린다");

  // 2) 등록은 패키지가 있어야 한다 — create 의 서류 인자는 선택이 아니다
  assert.match(
    list,
    /pkg:\s*PackageIntakeResult,\s*files:\s*PackageFile\[\]/,
    "등록 경로가 서류 없이도 호출될 수 있다",
  );
  assert.doesNotMatch(list, /또는 직접 입력/, "문서 없이 직접 입력하는 경로가 남아 있다");
  // 엔터 제출까지 막는다 — 버튼만 죽이면 폼은 여전히 제출된다
  assert.match(list, /if \(busy \|\| !intake/, "제출 핸들러가 서류 유무를 확인하지 않는다");

  // 3) 막힌 버튼은 무엇이 없는지 말해야 한다
  assert.match(list, /blockers\.push\("서류 패키지"\)/, "서류 누락이 제출 차단 사유에 없다");
  assert.match(list, /disabled=\{busy \|\| blockers\.length > 0\}/, "제출 버튼이 차단되지 않는다");
  assert.match(list, /아직 없는 값: \{blockers\.join/, "차단 사유를 화면에 쓰지 않는다");

  // 4) 서류가 주지 못한 필수값은 빈칸이 아니라 "찾지 못함"으로 보여야 한다
  assert.match(list, /문서에서 찾지 못함/, "OCR 이 놓친 필수값이 조용한 빈칸으로 남는다");

  // 5) 사람이 고친 값은 문서 근거를 주장하면 안 된다
  assert.match(list, /fill-tag manual/, "직접 입력 표식이 없다");
  const provenance = list.slice(
    list.indexOf("function provenance("),
    list.indexOf("function provenance(") + 500,
  );
  assert.match(
    provenance,
    /if \(edited\[name\]\) return null;/,
    "손으로 넣은 값이 추출값과 같기만 하면 문서 근거를 되찾는다",
  );
  assert.match(
    provenance,
    /field\.value !== values\[name\]/,
    "화면 값이 추출값과 달라져도 문서 근거 표식이 남는다",
  );

  // 6) 추측(direction 기본값)·도출값(결제일)은 사람 확인 자리에 미리 채우지 않는다
  assert.match(list, /lowConfidence\.includes\(name\)\) return null/, "저신뢰 값을 그대로 채운다");
  assert.match(
    list,
    /provenance\("(direction|paymentDate)", true\)/,
    "사람이 확정해야 하는 값에 저신뢰 근거가 붙는다",
  );
  assert.match(list, /<option value="">선택하세요<\/option>/, "거래 유형이 기본값으로 채워져 있다");

  // 7) 드롭존 문구가 더 이상 분석까지 약속하면 안 된다 + 고지는 업로드 지점에 남아 있어야 한다
  assert.doesNotMatch(intake, /분석까지 진행합니다|등록·분석까지 이어갑니다/, "낡은 약속이 남아 있다");
  assert.match(intake, /upload-disclosure/, "문서 학습 미사용 고지가 업로드 지점에서 사라졌다");
  assert.match(intake, /기업문서는 학습에 사용하지 않으며/, "고지 문구가 사라졌다");
});

test("cloudflare workers layer is fully removed", async () => {
  const packageJson = await readFile(new URL("package.json", root), "utf8");

  for (const dep of ["vinext", "wrangler", "cloudflare", "vitejs"]) {
    assert.doesNotMatch(packageJson, new RegExp(dep), `${dep} 의존성이 남아 있다`);
  }
  assert.match(packageJson, /"dev": "next dev"/);
  assert.match(packageJson, /"postgres":/);

  for (const path of ["worker", "vite.config.ts", ".openai", "examples"]) {
    await assert.rejects(access(new URL(path, root)), `${path} 가 남아 있다`);
  }
});

test("secrets are not committed", async () => {
  const gitignore = await readFile(new URL(".gitignore", root), "utf8");
  assert.match(gitignore, /^\.env\*/m, ".env 는 gitignore 되어야 한다");

  const example = await readFile(new URL(".env.example", root), "utf8");
  assert.doesNotMatch(example, /tsck_live_/, ".env.example 에 실제 토스 키가 있으면 안 된다");
  assert.doesNotMatch(example, /sb_(publishable|secret)_/, ".env.example 에 실제 Supabase 키가 있으면 안 된다");
  assert.doesNotMatch(
    example,
    /postgresql:\/\/postgres:(?!\[)/,
    ".env.example 에 실제 DB 비밀번호가 있으면 안 된다",
  );
});

test("FxChart renders live data, not the hardcoded demo path", { skip: !baseUrl }, async () => {
  const html = await workspaceHtml();

  // 원본 데모의 하드코딩된 SVG path 와 고정 환율이 남아 있으면 안 된다
  assert.doesNotMatch(html, /M0,120 C28,111/, "하드코딩 SVG path 가 남아 있다");
  assert.doesNotMatch(html, /1,371\.80/, "하드코딩 환율이 남아 있다");
  assert.doesNotMatch(html, /오늘 1,371\.8/, "하드코딩 오늘 값이 남아 있다");

  // 실제 출처·시뮬레이션 근거가 노출돼야 한다
  assert.match(html, /한국은행 ECOS|증권사 실시간 시세|시연 데이터/, "환율 출처 배지가 없다");
  // 공급사 상호는 화면에 나오면 안 된다
  assert.doesNotMatch(html, /토스/, "환율 공급사 상호가 화면에 노출됐다");
  assert.match(html, /블록 부트스트랩|관측치가 250건 미만/, "시뮬레이션 가정이 노출되지 않았다");

  // 관측 구간이 실제 데이터 포인트로 그려졌는지 (데모 path 는 베지어 6개뿐이었다)
  const actual = html.match(/class="actual-line" d="M([^"]+)"/);
  assert.ok(actual, "actual-line path 가 없다");
  assert.ok(actual[1].split(" L").length >= 30, "관측 포인트가 30개 미만이다");
});

test("simulation is reproducible across requests (fixed seed)", { skip: !baseUrl }, async () => {
  const band = async () => {
    const html = await workspaceHtml();
    return html.match(/class="forecast-band" d="([^"]+)"/)?.[1] ?? null;
  };
  const [a, b] = [await band(), await band()];
  assert.ok(a, "forecast-band 가 렌더되지 않았다");
  assert.equal(a, b, "같은 입력에 대해 시뮬레이션 결과가 달라졌다");
});

test("chat endpoint validates input without calling the model", { skip: !baseUrl }, async () => {
  const res = await fetch(new URL("/api/chat", baseUrl), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message: "   " }),
  });
  assert.equal(res.status, 400);
});

test("chat is a real tool-calling loop, not keyword branching", async () => {
  const app = await readFile(new URL("app/analysis/AnalysisChat.tsx", root), "utf8");

  // 원본 데모의 if/else 분기가 남아 있으면 안 된다
  assert.doesNotMatch(app, /lowered\.includes/, "키워드 분기가 남아 있다");
  assert.doesNotMatch(app, /window\.setTimeout\([\s\S]{0,80}setMessages/, "가짜 지연 응답이 남아 있다");

  // SSE 소비 경로가 있어야 한다
  assert.match(app, /fetch\("\/api\/chat"/);
  assert.match(app, /getReader\(\)/);
  assert.match(app, /event === "tool"/);
  assert.match(app, /event === "evidence"/);

  const route = await readFile(new URL("app/api/chat/route.ts", root), "utf8");
  assert.match(route, /text\/event-stream/);
  assert.match(route, /X-Accel-Buffering/, "nginx 버퍼링 해제 헤더가 없다");
  assert.match(route, /findUnsupportedNumbers/, "수치 검증이 빠졌다");
  assert.match(route, /sanitize/, "금칙어 검사가 빠졌다");
});

test("evidence registry is built from real provenance", { skip: !baseUrl }, async () => {
  const dealId = await testDeal();
  const res = await fetch(new URL(`/api/evidence?dealId=${dealId}`, baseUrl));
  const body = await res.json();

  assert.ok(body.total >= 8, "근거가 너무 적다");
  assert.ok(body.liveCount >= 1, "실데이터 근거가 없다");

  const byId = Object.fromEntries(body.evidence.map((e) => [e.id, e]));

  // 환율 근거는 실제 적재 소스를 가리켜야 한다 (정적 목록을 그대로 쓰면 안 된다)
  assert.ok(byId["FX-SPOT"], "FX-SPOT 근거가 없다");
  assert.match(byId["FX-SPOT"].sourceId, /TOSS_OPENAPI|FIXTURE/);

  // 계산 근거는 수식과 입력을 노출해야 한다
  const sim = byId["SIM-HEDGE"];
  if (sim) {
    assert.ok(sim.formula, "시뮬레이션 계산식이 없다");
    assert.ok(Object.keys(sim.inputs ?? {}).length >= 5, "계산 입력값이 부족하다");
    assert.equal(sim.kind, "computation");
  }

  // 시연 데이터는 시연이라고 표시돼야 한다
  const forward = byId["FX-FORWARD"];
  assert.equal(forward?.live, false, "금리 미연동 선도환율이 실데이터로 표시됐다");

  // 단건 조회
  const one = await (await fetch(new URL(`/api/evidence?dealId=${dealId}&id=FX-SPOT`, baseUrl))).json();
  assert.equal(one.id, "FX-SPOT");
  const missing = await fetch(new URL(`/api/evidence?dealId=${dealId}&id=NOPE`, baseUrl));
  assert.equal(missing.status, 404);

  // 참조 데이터 근거는 실제 조회한 행에서 만들어진다
  const grade = byId["KSURE-GRADE"];
  assert.ok(grade, "국가신용등급 근거가 없다");
  assert.equal(grade.live, true, "공공데이터 근거가 시연으로 표시됐다");
  assert.match(grade.title, /베트남/, "이 거래의 국가가 근거에 반영되지 않았다");
});

test("values on screen are wired to evidence", { skip: !baseUrl }, async () => {
  const html = await workspaceHtml();

  const cites = html.match(/class="cite"/g) ?? [];
  assert.ok(cites.length >= 2, `근거 연결된 값이 ${cites.length}개뿐이다`);
  assert.match(html, /이 값의 근거 보기|출처 보기|계산 근거 보기/, "근거 링크 레이블이 없다");
});

test("candidates endpoint returns eligible and excluded with reasons", { skip: !baseUrl }, async () => {
  const dealId = await testDeal();
  const body = await (await fetch(new URL(`/api/candidates?dealId=${dealId}`, baseUrl))).json();

  assert.ok(body.summary.rulesEvaluated >= 10, "평가된 규칙이 너무 적다");
  assert.ok(body.eligible.length > 0, "적격 후보가 없다");
  assert.ok(body.excluded.length > 0, "배제 후보가 없다 — 배제 사유도 제품의 일부다");

  for (const c of body.excluded) {
    assert.ok(c.exclusionReason, `${c.productName} 에 배제 사유가 없다 (불변조건 I2)`);
    assert.ok(c.gates.some((g) => !g.passed), "실패한 게이트가 없는데 배제됐다");
  }
  for (const c of body.eligible) {
    assert.ok(c.gates.every((g) => g.passed), "실패한 게이트가 있는데 적격이다");
    assert.ok(c.finalAuthority, "최종 확인기관이 없다");
    assert.ok("stage_fit" in c.scoreBreakdown, "점수 구성이 설명되지 않는다");
  }
  // 점수 내림차순
  const scores = body.eligible.map((c) => c.score);
  assert.deepEqual(scores, [...scores].sort((a, b) => b - a), "점수 정렬이 깨졌다");
});

test("search abstains on out-of-scope questions", { skip: !baseUrl }, async () => {
  const ask = async (q) =>
    (await fetch(new URL(`/api/search?q=${encodeURIComponent(q)}`, baseUrl))).json();

  const good = await ask("환헤지의 목적이 무엇인가요");
  assert.equal(good.abstain, false, "코퍼스에 있는 질문에 보류했다");
  assert.ok(good.chunks.length > 0);
  // 유효일이 지난 근거는 애초에 검색되지 않아야 한다
  const today = new Date().toISOString().slice(0, 10);
  for (const c of good.chunks) {
    assert.ok(c.effectiveFrom <= today, `${c.chunkId} 시행 전 근거가 검색됐다`);
    if (c.effectiveTo) assert.ok(c.effectiveTo >= today, `${c.chunkId} 만료된 근거가 검색됐다`);
  }

  const bad = await ask("서울 아파트 담보대출 금리");
  assert.equal(bad.abstain, true, "범위 밖 질문에 답하려 했다");
  assert.ok(bad.guidance, "보류 시 안내가 없다");
});

test("hedge endpoint returns four scenarios with stated basis", { skip: !baseUrl }, async () => {
  const dealId = await testDeal();
  const body = await (await fetch(new URL(`/api/hedge?dealId=${dealId}`, baseUrl))).json();
  assert.equal(body.available, true, body.reason);

  const ids = body.scenarios.map((s) => s.id);
  assert.deepEqual(ids, ["unhedged", "conservative", "base", "flexible"]);

  for (const s of body.scenarios) {
    assert.ok(s.basis, `${s.label} 에 비율 선정 근거가 없다`);
    assert.ok(s.krwP05 <= s.krwP50 && s.krwP50 <= s.krwP95, "분위수 순서가 깨졌다");
  }

  // 헤지는 하방을 개선하고 상방을 포기한다
  const none = body.scenarios.find((s) => s.id === "unhedged");
  const conservative = body.scenarios.find((s) => s.id === "conservative");
  assert.ok(conservative.cvarKrw > none.cvarKrw, "헤지가 최악 구간을 개선하지 못했다");
  assert.ok(conservative.krwP95 < none.krwP95, "헤지했는데 상방이 줄지 않았다");

  // 기준안은 초과 헤지 위험이 0이어야 한다
  const base = body.scenarios.find((s) => s.id === "base");
  assert.equal(base.overHedgeRisk, 0, "기준안에 초과 헤지 위험이 있다");

  assert.equal(body.grid.length, 21, "격자가 21점이 아니다");
  assert.ok(body.stress.length >= 4);
  assert.ok(body.assumptions.length >= 4, "사용 가정이 노출되지 않는다");
});

test("hedge simulation is reproducible", { skip: !baseUrl }, async () => {
  const dealId = await testDeal();
  const get = async () =>
    (await fetch(new URL(`/api/hedge?dealId=${dealId}&ratio=0.6`, baseUrl))).json();
  const [a, b] = [await get(), await get()];
  assert.equal(a.custom.cvarKrw, b.custom.cvarKrw, "같은 입력에 다른 결과가 나왔다");
  assert.equal(a.custom.krwP05, b.custom.krwP05);
});


test("no module imports the deleted fixture constants", async () => {
  const { readdir } = await import("node:fs/promises");

  async function walk(dir) {
    const out = [];
    for (const entry of await readdir(new URL(dir, root), { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
      const path = `${dir}${entry.name}`;
      if (entry.isDirectory()) out.push(...(await walk(`${path}/`)));
      else if (/\.(ts|tsx)$/.test(entry.name)) out.push(path);
    }
    return out;
  }

  const files = [...(await walk("app/")), ...(await walk("lib/"))];
  assert.ok(files.length > 30, "탐색된 소스 파일이 너무 적다");

  for (const file of files) {
    const source = await readFile(new URL(file, root), "utf8");
    assert.doesNotMatch(
      source,
      /from\s+["'][^"']*lib\/fixtures/,
      `${file} 가 fixture 상수를 import 한다 — 계산은 DealTwin 에서 파생시켜야 한다`,
    );
  }

  // 화면·서버에 흩어져 있던 하드코딩 자연헤지
  const app = await readFile(new URL("app/analysis/views/SummaryView.tsx", root), "utf8");
  assert.doesNotMatch(app, /naturalHedge = 80000/, "자연헤지가 화면에 하드코딩돼 있다");
});

test("deal-scoped endpoints reject requests without dealId", { skip: !baseUrl }, async () => {
  // /api/timeline 은 제외 — dealId 없이 부르면 전 거래를 병합하는 것이 의도된 동작이다
  // (수출입 일정 탭). tests/timeline.test.mjs 의 별도 스모크 테스트가 그 응답 모양을 검증한다.
  for (const path of ["/api/candidates", "/api/hedge", "/api/evidence"]) {
    const response = await fetch(new URL(path, baseUrl));
    assert.equal(response.status, 400, `${path} 가 dealId 없이 응답했다`);
  }
});

/**
 * 분석은 **상류에 실제로 물어본다.**
 *
 * 여태 위험 7축은 미리 적재된 참조 테이블만 읽었다. 값의 근거는 확실했지만 그것이
 * 지금도 최신인지는 아무도 묻지 않았고, 실측에서 제재명단이 한 판본 뒤처져 있었다.
 *
 * 이 테스트는 **판정 결과가 어느 판본으로 이뤄졌는지 함께 실려 오는지**만 본다.
 * 특정 status 를 단정하지 않는 이유: OFAC 이 마침 갱신됐거나 배포 서버가 죽어 있으면
 * live / behind / unverified 가 모두 정당한 답이다. 테스트가 외부 상태에 매달리면
 * 그때부터는 코드가 아니라 남의 서버를 검증하게 된다.
 */
test("분석 결과에 참조 데이터의 판본이 함께 실린다", { skip: !baseUrl }, async () => {
  const dealId = await testDeal();
  const response = await fetch(new URL(`/api/deals/${dealId}`, baseUrl), { method: "POST" });
  assert.equal(response.status, 200, `재계산이 ${response.status} 를 반환했다`);

  const { twin, steps } = await response.json();

  // 신선도 확인은 파이프라인의 한 단계다 — 화면 장식이 아니라 실행 기록에 남는다
  assert.ok(
    steps.some((s) => s.step === "freshness"),
    `freshness 단계가 실행 기록에 없다: ${steps.map((s) => s.step).join(", ")}`,
  );

  const freshness = twin.referenceFreshness;
  assert.ok(freshness, "판정 결과에 referenceFreshness 가 없다");
  assert.match(freshness.checkedAt, /^\d{4}-\d{2}-\d{2}T/u, "확인 시각이 ISO 가 아니다");

  const byId = new Map(freshness.entries.map((e) => [e.sourceId, e]));
  for (const sourceId of ["OFAC_SDN", "BOK_ECOS"]) {
    const entry = byId.get(sourceId);
    assert.ok(entry, `${sourceId} 신선도 판정이 없다`);
    assert.ok(
      ["live", "behind", "unverified", "missing"].includes(entry.status),
      `${sourceId} 의 status 가 정의되지 않은 값이다: ${entry.status}`,
    );
    // 근거 없는 판정을 만들지 않는다 — 어떤 상태든 이유를 문장으로 들고 있어야 한다
    assert.ok(entry.detail?.trim(), `${sourceId} 가 이유 없이 ${entry.status} 로 판정됐다`);
  }

  /*
   * 상류에 물어봤다고 말하려면 실제로 그 판본을 들고 있어야 한다.
   * liveAsOf 없이 live 를 주장하는 것은 조회하지 않고 최신이라고 쓰는 것과 같다.
   */
  for (const entry of freshness.entries) {
    if (entry.status === "live" || entry.status === "behind") {
      assert.match(
        entry.liveAsOf ?? "",
        /^\d{4}-\d{2}-\d{2}$/u,
        `${entry.sourceId} 가 상류 판본 없이 ${entry.status} 를 주장한다`,
      );
    }
  }
});

test("리스크 진단 탭이 두 점수를 분리해 렌더한다", { skip: !baseUrl }, async () => {
  const dealId = await testDeal();
  const response = await fetch(new URL(`/analysis/${dealId}?view=risk`, baseUrl), {
    headers: { accept: "text/html" },
  });
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /규칙 기반 종합/);
  assert.match(html, /사건 기반 맥락 위험/);
  assert.match(html, /하나로\s*합치지 않습니다/);
});

test("재평가 이력이 없으면 빈 차트 대신 문장을 낸다", { skip: !baseUrl }, async () => {
  const dealId = await testDeal();
  const response = await fetch(new URL(`/analysis/${dealId}?view=risk`, baseUrl), {
    headers: { accept: "text/html" },
  });
  const html = await response.text();
  // 새로 만든 거래에는 재평가가 없다. "위험이 없다"로 읽히지 않게 문구를 고정한다.
  assert.match(html, /아직 판단할\s*근거가 없다/);
});
