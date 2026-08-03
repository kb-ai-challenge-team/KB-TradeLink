#!/usr/bin/env python3
"""
fetch-customs-tariff.py — 관세청 품목번호별 관세율표를 받아 변환한다.

    python3 scripts/fetch-customs-tariff.py

출처: 공공데이터포털 15051179 「관세청_품목번호별 관세율표」
    파일데이터 → 활용신청·로그인 불필요
    원본: **XLSX 22MB / 380,212행** (CSV 아님)
    컬럼: 품목번호, 관세율구분, 관세율, 단위당세액, 기준가격,
          적용국가구분, 용도세율구분, 적용개시일, 적용만료일

★ 왜 이 스크립트만 Python 인가
  원본이 XLSX 라 zip+XML 파싱이 필요하다. Node 표준 라이브러리에는 zip 이 없고,
  이 데이터는 **연 1회 갱신**이라 런타임 경로가 아니다. 1회성 변환기로 충분하다.
  나머지 수집기는 전부 Node(.mjs) 다.

★ 왜 전량을 넣지 않는가
  380,212행 = CSV 약 25MB. 대부분은 FTA 협정세율(FKH1/FUS1/FVN1…)이고
  한 HS 당 30여 개 행이 붙는다. 레포에 넣을 이유가 없다.

  넣는 것:
    ① 기본세율(A) 전량 11,326행  → 모든 HS10 조회가 된다
    ② 데모 HS(3304 화장품) 전량   → FTA 협정세율까지 포함해 상세 비교를 보여준다

★ 이 데이터의 실제 쓰임 — 과장하지 말 것
  이건 **한국의 수입 관세율표**다.
    · direction=import 거래  → 관세 비용 산정에 직접 쓰인다
    · direction=export 거래  → **적용되지 않는다.** 상대국 관세는 여기 없다.
      (데모의 베트남 수출 건에는 관세율이 붙지 않는다. 붙이면 거짓이다.)
    · 전 방향 공통          → HS10 유효성 검증 (11,326개 유효 코드)
    · effective_from/to 하드필터를 실데이터로 시연할 수 있는 유일한 소재
"""

import csv
import io
import sys
import urllib.request
from pathlib import Path

PAGE = "https://www.data.go.kr/data/15051179/fileData.do"
DOWNLOAD = (
    "https://www.data.go.kr/cmm/cmm/fileDownload.do"
    "?atchFileId=FILE_000000003613916&fileDetailSn=1"
)
OUT = Path("data/fixtures/customs_tariff.csv")
DEMO_HS_PREFIXES = ("3304",)  # 데모 거래 품목: 화장품

COLUMNS = [
    "hs_code", "rate_type", "rate", "unit_amount", "base_price",
    "country_group", "use_type", "effective_from", "effective_to", "as_of",
]


def fmt_date(v):
    """20260101 → 2026-01-01"""
    s = str(v or "").strip()
    return f"{s[:4]}-{s[4:6]}-{s[6:8]}" if len(s) == 8 and s.isdigit() else ""


def main():
    try:
        import openpyxl
    except ImportError:
        sys.exit("openpyxl 이 필요하다: pip3 install openpyxl")

    print("공공데이터포털 15051179 「관세청_품목번호별 관세율표」 수집 중…\n")

    req = urllib.request.Request(
        DOWNLOAD, headers={"User-Agent": "Mozilla/5.0", "Referer": PAGE}
    )
    with urllib.request.urlopen(req, timeout=180) as r:
        blob = r.read()
    print(f"  다운로드   {len(blob):,} bytes (XLSX)")

    wb = openpyxl.load_workbook(io.BytesIO(blob), read_only=True, data_only=True)
    # 시트가 여러 개면 마지막이 최신 개정본이다 (예: '1.1' 시행분 / '2.12' 시행분)
    sheet = wb.sheetnames[-1]
    ws = wb[sheet]
    print(f"  시트       {wb.sheetnames} → '{sheet}' 사용")

    rows = ws.iter_rows(values_only=True)
    header = [str(h).strip() if h else "" for h in next(rows)]
    expected = ["품목번호", "관세율구분", "관세율", "단위당세액", "기준가격",
                "적용국가구분", "용도세율구분", "적용개시일", "적용만료일"]
    if header[:len(expected)] != expected:
        sys.exit(f"원본 스키마가 바뀌었다.\n  기대: {expected}\n  실제: {header}")

    kept, total, hs_all = [], 0, set()
    for r in rows:
        if not r or not r[0]:
            continue
        total += 1
        hs = str(r[0]).strip()
        hs_all.add(hs)
        rate_type = str(r[1] or "").strip()

        # 기본세율 전량 + 데모 품목 전량만 남긴다
        if rate_type != "A" and not hs.startswith(DEMO_HS_PREFIXES):
            continue

        kept.append({
            "hs_code": hs,
            "rate_type": rate_type,
            "rate": r[2] if r[2] is not None else "",
            "unit_amount": r[3] if r[3] is not None else "",
            "base_price": r[4] if r[4] is not None else "",
            "country_group": str(r[5]).strip() if r[5] is not None else "",
            "use_type": str(r[6]).strip() if r[6] is not None else "",
            "effective_from": fmt_date(r[7]),
            "effective_to": fmt_date(r[8]),
            # 원본에 수집 기준시점 컬럼이 없다. 시행일을 as_of 로 쓴다.
            # (레지스트리의 as_of 필수 규칙을 우회하지 않고 정직하게 채운다)
            "as_of": fmt_date(r[7]),
        })
    wb.close()

    kept.sort(key=lambda x: (x["hs_code"], x["rate_type"]))

    OUT.parent.mkdir(parents=True, exist_ok=True)
    with OUT.open("w", encoding="utf-8", newline="") as f:
        w = csv.DictWriter(f, fieldnames=COLUMNS)
        w.writeheader()
        w.writerows(kept)

    basic = sum(1 for x in kept if x["rate_type"] == "A")
    demo = sum(1 for x in kept if x["hs_code"].startswith(DEMO_HS_PREFIXES))
    eff = {(x["effective_from"], x["effective_to"]) for x in kept}

    print(f"  원본       {total:,}행 / 고유 HS10 {len(hs_all):,}개")
    print(f"  적재       {len(kept):,}행 (기본세율 {basic:,} + 데모 HS {demo})")
    print(f"  적용기간   {sorted(eff)[:3]}")
    print(f"  크기       {OUT.stat().st_size:,} bytes")
    print(f"\n  → {OUT}\n")
    print("  ★ 이건 한국의 **수입** 관세율표다. 수출 거래에는 적용되지 않는다.")
    print("    데모(베트남 수출)에 관세율을 붙이면 거짓이 된다.\n")


if __name__ == "__main__":
    main()
