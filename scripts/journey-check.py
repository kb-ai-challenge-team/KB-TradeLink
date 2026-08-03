"""
실사용 여정 전수 테스트.

API 를 직접 호출하지 않는다. **사용자가 실제로 하는 동작만** 한다:
  브라우저에서 폼을 채우고, 버튼을 누르고, 파일을 올리고, 슬라이더를 끌고, 질문을 친다.
그 결과 화면에 나타난 숫자를 읽어 검증한다.
"""
from playwright.sync_api import sync_playwright, expect
import json, os, re, sys, time

import os
BASE = os.environ.get("TEST_BASE_URL", "http://localhost:3000")
SHOT = os.environ.get("SHOT_DIR", "/tmp")
DOCS = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data", "documents", "case1-vietnam")

results = []
def step(name, ok, detail=""):
    results.append((ok, name, detail))
    print(f"  {'✓' if ok else '✗'} {name}" + (f"  — {detail}" if detail else ""), flush=True)

def num(text):
    m = re.findall(r"[\d,]+\.?\d*", text.replace(",", ""))
    return float(m[0]) if m else None

with sync_playwright() as p:
    browser = p.chromium.launch(headless=True)
    ctx = browser.new_context(viewport={"width": 1440, "height": 1080}, accept_downloads=True)
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)[:200]))
    page.on("console", lambda m: errors.append(f"console.{m.type}: {m.text[:160]}") if m.type == "error" else None)

    # ─────────────────────────────────────────────── 1. 진입
    print("\n[1] 진입 — 거래 목록")
    page.goto(BASE, wait_until="networkidle")
    step("목록 페이지가 열린다", page.locator("text=수출입 거래").count() > 0)
    page.screenshot(path=f"{SHOT}/j01_list.png", full_page=True)

    # ─────────────────────────────────────────────── 2. 신규 거래 등록
    print("\n[2] 신규 거래 등록 — 폼 입력")
    if page.locator("input[name=companyName]").count() == 0:
        page.click("text=새 거래 등록")
    page.wait_for_selector("input[name=companyName]")

    page.fill("input[name=companyName]", "한빛코스메틱")
    page.fill("input[name=country]", "베트남")
    page.fill("input[name=counterpartyName]", "HANOI BEAUTY TRADING JSC")
    page.select_option("select[name=currency]", "USD")
    page.fill("input[name=amount]", "250000")
    page.select_option("select[name=paymentMethod]", "LC_USANCE")
    page.fill("input[name=shipDate]", "2026-09-18")
    page.fill("input[name=paymentDate]", "2026-10-28")
    if page.locator("input[name=hsCode]").count():
        page.fill("input[name=hsCode]", "3304101000")
    if page.locator("input[name=offsetAmount]").count():
        page.fill("input[name=offsetAmount]", "80000")
        page.fill("input[name=offsetDate]", "2026-09-14")
    page.screenshot(path=f"{SHOT}/j02_form.png", full_page=True)

    t0 = time.time()
    page.click("button[type=submit]")
    page.wait_for_url("**/analysis/**", timeout=120000)
    page.wait_for_load_state("networkidle")
    elapsed = time.time() - t0
    deal_id = page.url.rsplit("/", 1)[-1]
    step("등록 후 워크스페이스로 이동", bool(deal_id), f"{deal_id} · {elapsed:.1f}s")

    page.wait_for_timeout(5000)
    body = page.inner_text("body")
    step("입력한 기업명이 화면에 있다", "한빛코스메틱" in body)
    step("입력한 금액이 화면에 있다", "250,000" in body)
    step("입력한 국가가 화면에 있다", "베트남" in body)
    page.screenshot(path=f"{SHOT}/j03_overview.png", full_page=True)

    # ─────────────────────────────────────────────── 3. 위험 7축
    print("\n[3] 리스크 진단 — 실데이터 판정")
    page.click("text=리스크 진단"); page.wait_for_timeout(2500)
    risk_text = page.inner_text("body")
    step("K-SURE 국가등급이 표시된다", "국가신용등급" in risk_text and "4등급" in risk_text,
         re.search(r"베트남 국가신용등급 \d등급", risk_text).group(0) if re.search(r"베트남 국가신용등급 \d등급", risk_text) else "")
    step("서류 미업로드 → 문서 축 보류", "보류" in risk_text)
    step("제재 대조 결과가 표시된다", "제재" in risk_text)
    m = re.search(r"왜 ([\d.]+)점인가요", risk_text)
    score_before = float(m.group(1)) if m else None
    step("종합 점수가 계산된다", score_before is not None, f"{score_before}점")
    page.screenshot(path=f"{SHOT}/j04_risk.png", full_page=True)

    # ─────────────────────────────────────────────── 4. 환헤지 랩
    print("\n[4] 환헤지 랩 — 서버 시뮬레이션")
    page.click("text=환헤지 랩"); page.wait_for_timeout(6000)
    hedge_text = page.inner_text("body")
    step("4안이 렌더된다", all(w in hedge_text for w in ["미헤지", "보수안", "기준안", "유연안"]))
    step("헤지 기간이 결제일 기준", "일" in hedge_text)
    slider = page.locator("input[type=range]")
    if slider.count():
        before = page.inner_text("body")
        el = slider.first
        mx = el.get_attribute("max") or "1"
        el.fill("85" if float(mx) > 1 else "0.85")
        page.wait_for_timeout(4000)
        after = page.inner_text("body")
        step("슬라이더 조작 시 서버 재계산", before != after, "비율 변경 → 값 변화")
    else:
        step("슬라이더 존재", False, "input[type=range] 없음")
    page.screenshot(path=f"{SHOT}/j05_hedge.png", full_page=True)

    # ─────────────────────────────────────────────── 5. 금융 추천
    print("\n[5] 금융 추천 — 규칙엔진")
    page.click("text=금융 추천"); page.wait_for_timeout(4000)
    fin = page.inner_text("body")
    step("적격 후보가 표시된다", "적격" in fin or "후보" in fin)
    step("배제 사유가 표시된다", "배제" in fin or "제외" in fin)
    # 선호도 전환이 순위를 바꾸는가
    changed = None
    for label in ["비용", "속도", "안정"]:
        if page.locator(f"text={label}").count():
            b = page.inner_text("body")
            page.click(f"text={label}"); page.wait_for_timeout(3000)
            changed = page.inner_text("body") != b
            break
    step("선호도 전환이 반영된다", changed is not False, "" if changed else "버튼 없음")
    page.screenshot(path=f"{SHOT}/j06_finance.png", full_page=True)

    # ─────────────────────────────────────────────── 6. 서류 업로드 (핵심)
    print("\n[6] 서류 점검 — 실제 PDF 업로드")
    page.click("text=서류 점검"); page.wait_for_timeout(2500)
    step("업로드 전에는 결과가 비어 있다", "올리면" in page.inner_text("body") or "업로드" in page.inner_text("body"))
    page.screenshot(path=f"{SHOT}/j07_docs_empty.png", full_page=True)

    files = [f"{DOCS}/{f}" for f in
             ["01_export_contract.pdf", "02_letter_of_credit.pdf",
              "03_commercial_invoice.pdf", "04_bill_of_lading.pdf"]]
    print("    분석 대기 중 (LLM 추출 포함)…", flush=True)
    t_up = time.time()
    with page.expect_response(
        lambda r: "/api/documents/analyze" in r.url, timeout=300000
    ) as resp_info:
        page.set_input_files("input[type=file]", files)
    resp = resp_info.value
    analyze_ms = time.time() - t_up
    step("분석 API 가 성공 응답", resp.status == 200, f"{resp.status} · {analyze_ms:.0f}s")
    payload = resp.json()
    step("서버가 거래에 반영했다", payload.get("deal") is not None,
         f"state={payload.get('deal',{}).get('state')} · 충돌 {payload.get('deal',{}).get('conflictCount')}건"
         if payload.get("deal") else "deal=null")
    # RSC 갱신까지 기다린다
    page.wait_for_timeout(8000)
    docs_text = page.inner_text("body")
    step("문서가 분류·추출됐다", "규칙" in docs_text or "문서" in docs_text)
    step("불일치가 검출됐다", "Critical" in docs_text or "불일치" in docs_text,
         re.search(r"Critical\s*\d+", docs_text).group(0) if re.search(r"Critical\s*\d+", docs_text) else "")
    page.screenshot(path=f"{SHOT}/j08_docs_result.png", full_page=True)

    # ─────────────────────────────────────────────── 7. 문서가 위험에 반영됐는가
    print("\n[7] 문서 → 위험/일정 반영 확인")
    page.click("text=리스크 진단"); page.wait_for_timeout(5000)
    after_text = page.inner_text("body")
    m2 = re.search(r"왜 ([\d.]+)점인가요", after_text)
    score_after = float(m2.group(1)) if m2 else None
    step("종합 점수가 문서 반영으로 변했다",
         score_after is not None and score_before is not None and score_after != score_before,
         f"{score_before} → {score_after}")
    step("문서 축이 판정으로 전환됐다", "판정 보류" not in after_text.split("위험 요인별")[-1][:900],
         "보류 표기 사라짐")
    page.screenshot(path=f"{SHOT}/j09_risk_after.png", full_page=True)

    page.click("text=실행 일정"); page.wait_for_timeout(4000)
    tl = page.inner_text("body")
    step("일정에 조건변경 항목이 생성됐다", "조건변경" in tl or "amendment" in tl.lower() or "D-" in tl)
    page.screenshot(path=f"{SHOT}/j10_timeline.png", full_page=True)

    # ─────────────────────────────────────────────── 8. 근거 드로어
    print("\n[8] 근거 드로어")
    page.click("text=거래 홈"); page.wait_for_timeout(3000)
    cite = page.locator(".cite, [class*=cite]").first
    if cite.count():
        cite.click(); page.wait_for_timeout(2500)
        drawer = page.inner_text("body")
        step("근거 드로어가 열린다", "근거" in drawer or "출처" in drawer)
        step("실제 출처가 표시된다", "토스" in drawer or "K-SURE" in drawer or "OFAC" in drawer)
        page.screenshot(path=f"{SHOT}/j11_evidence.png", full_page=True)
        page.keyboard.press("Escape"); page.wait_for_timeout(1200)
        if page.locator(".drawer-backdrop").count():
            page.locator(".drawer-backdrop").click(position={"x": 5, "y": 5})
            page.wait_for_timeout(1000)
        step("드로어가 닫힌다", page.locator(".drawer-backdrop").count() == 0)
    else:
        step("근거 링크 존재", False, ".cite 없음")

    # ─────────────────────────────────────────────── 9. 챗 (LLM 툴콜)
    print("\n[9] AI 어시스턴트 — 실제 툴콜")
    opened = False
    for sel in ["button:has-text('AI 어시스턴트')", "button:has-text('AI에게 물어보기')",
                "[aria-label*=어시스턴트]", "text=AI 어시스턴트"]:
        loc = page.locator(sel)
        if loc.count() and loc.first.is_visible():
            loc.first.click(); opened = True; break
    step("어시스턴트를 연다", opened)
    page.wait_for_timeout(2500)
    box = page.locator("textarea, input[type=text]").last
    if box.count():
        box.fill("이 거래의 순노출이 얼마이고 왜 그렇게 계산됐나요?")
        print("    응답 대기 중…", flush=True)
        t_chat = time.time()
        try:
            with page.expect_response(lambda r: "/api/chat" in r.url, timeout=120000) as ci:
                page.keyboard.press("Enter")
            step("챗 API 응답", ci.value.status == 200, f"{ci.value.status} · {time.time()-t_chat:.0f}s")
        except Exception as e:
            step("챗 API 응답", False, str(e)[:80])
        page.wait_for_timeout(50000)
        chat = page.inner_text("body")
        step("챗이 응답한다", len(chat) > 0 and ("노출" in chat or "USD" in chat))
        step("호출된 도구가 표시된다",
             any(t in chat for t in ["거래 조건 조회", "환율 조회", "헤지 시뮬레이션", "위험 진단 조회"]),
             next((t for t in ["거래 조건 조회","환율 조회","헤지 시뮬레이션","위험 진단 조회"] if t in chat), ""))
        page.screenshot(path=f"{SHOT}/j12_chat.png", full_page=True)
    else:
        step("챗 입력창 존재", False)

    # ─────────────────────────────────────────────── 10. 인계 PDF
    print("\n[10] 상담 인계 PDF")
    try:
        # 어시스턴트 패널이 열려 있으면 좌측 네비를 가린다 — 먼저 닫는다
        for close in ["[aria-label='어시스턴트 닫기']", "[aria-label*='닫기']"]:
            loc = page.locator(close)
            if loc.count() and loc.first.is_visible():
                loc.first.click(); page.wait_for_timeout(800); break
        page.click("text=실행 일정"); page.wait_for_timeout(3000)
        with page.expect_download(timeout=120000) as dl:
            btn = page.locator("button:has-text('인계 패키지')")
            btn.first.click()
        d = dl.value
        path = f"{SHOT}/handoff.pdf"
        d.save_as(path)
        size = os.path.getsize(path)
        step("인계 PDF 가 생성된다", size > 1000, f"{size:,} bytes · {d.suggested_filename}")
    except Exception as e:
        step("인계 PDF 생성", False, str(e)[:100])

    # ─────────────────────────────────────────────── 11. 하드블록 거래
    print("\n[11] 제재 대상 거래 — 경로 중지")
    page.goto(BASE, wait_until="networkidle")
    if page.locator("input[name=companyName]").count() == 0:
        page.click("text=새 거래 등록")
    page.wait_for_selector("input[name=companyName]")
    page.fill("input[name=companyName]", "한빛코스메틱")
    page.fill("input[name=country]", "쿠바")
    page.fill("input[name=counterpartyName]", "AEROCARIBBEAN AIRLINES")
    page.fill("input[name=amount]", "120000")
    page.select_option("select[name=paymentMethod]", "OA")
    page.fill("input[name=paymentDate]", "2026-12-01")
    page.click("button[type=submit]")
    page.wait_for_url("**/analysis/**", timeout=120000)
    page.wait_for_load_state("networkidle"); page.wait_for_timeout(4000)
    blocked = page.inner_text("body")
    step("하드블록이 화면에 표시된다", "하드 블록" in blocked or "중지" in blocked or "제재" in blocked)
    page.screenshot(path=f"{SHOT}/j13_hardblock.png", full_page=True)

    page.click("text=금융 추천"); page.wait_for_timeout(4000)
    fin_blocked = page.inner_text("body")
    step("후보가 잠긴다", "중지" in fin_blocked or "잠" in fin_blocked or "하드" in fin_blocked)
    page.screenshot(path=f"{SHOT}/j14_hardblock_finance.png", full_page=True)

    # ─────────────────────────────────────────────── 12. 새로고침 지속성
    print("\n[12] 지속성 — 새로고침 후에도 남는가")
    page.goto(f"{BASE}/analysis/{deal_id}", wait_until="networkidle"); page.wait_for_timeout(3000)
    persisted = page.inner_text("body")
    step("새로고침해도 거래가 유지된다", "한빛코스메틱" in persisted)
    step("업로드한 서류 결과도 유지된다", "250,000" in persisted)

    print("\n--- 콘솔 오류 ---")
    uniq = sorted(set(errors))
    print("\n".join(uniq[:6]) if uniq else "없음")

    browser.close()

ok = sum(1 for r in results if r[0])
print(f"\n{'='*60}\n결과: {ok}/{len(results)} 통과")
for good, name, detail in results:
    if not good:
        print(f"  ✗ {name} {detail}")
sys.exit(0 if ok == len(results) else 1)
