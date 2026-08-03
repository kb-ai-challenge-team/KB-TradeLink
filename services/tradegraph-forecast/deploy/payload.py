"""운영과 같은 모양의 요청을 만든다 — warmup 이 쓴다.

모양을 실제와 맞추는 게 핵심이다. 컨텍스트 5개짜리 장난감 요청으로 워밍업하면
정작 사용자의 첫 요청(504 x 8공변량)에서 다시 느려진다.

의존성 없이 표준 라이브러리만 쓴다. 이 파일은 EC2 로 그대로 복사된다.
"""

from __future__ import annotations

import math
import random
from datetime import datetime, timedelta, timezone

# lib/tradegraph/forecast.ts 가 보내는 값과 맞춘다.
CONTEXT_BUSINESS_DAYS = 504  # 약 2년. 모델 상한은 8192.
PREDICTION_LENGTH = 90  # HORIZONS 최대값
FREQUENCY = "B"

# KG2TS 가 만드는 공변량 열. 이름은 09_feature_registry.csv 기준.
PAST_COVARIATES = [
    "hawkish_pressure_score",
    "dovish_pressure_score",
    "risk_off_score",
    "market_confirmation_score",
    "dxy_level",
    "usdcnh_level",
    "ust2y_yield",
    "vix_level",
]
# 미래에도 값을 아는 열만 future 로 보낸다 (일정 더미 등).
# 반드시 past 의 부분집합이어야 한다 — 계약이 강제한다.
FUTURE_COVARIATES = ["hawkish_pressure_score", "risk_off_score"]


def business_days(end: datetime, count: int) -> list[datetime]:
    """pandas date_range(freq="B") 와 같은 수열. 주말만 건너뛴다(공휴일 미반영)."""
    days: list[datetime] = []
    cursor = end
    while len(days) < count:
        if cursor.weekday() < 5:
            days.append(cursor)
        cursor -= timedelta(days=1)
    return sorted(days)


def business_days_after(start: datetime, count: int) -> list[datetime]:
    days: list[datetime] = []
    cursor = start
    while len(days) < count:
        cursor += timedelta(days=1)
        if cursor.weekday() < 5:
            days.append(cursor)
    return days


def build_request(*, seed: int = 20260731) -> dict:
    rng = random.Random(seed)

    anchor = datetime(2026, 7, 31, tzinfo=timezone.utc)
    while anchor.weekday() >= 5:
        anchor -= timedelta(days=1)
    timestamps = business_days(anchor, CONTEXT_BUSINESS_DAYS)

    # USD/KRW 근방의 결정적 랜덤워크. 실제 값이 아니라 계산량만 재현하면 된다.
    level = math.log(1371.8)
    target: list[float] = []
    for _ in timestamps:
        level += rng.gauss(0, 0.0045)
        target.append(round(math.exp(level), 4))

    past = {
        name: [round(rng.uniform(-1.0, 1.0), 6) for _ in timestamps]
        for name in PAST_COVARIATES
    }
    future = {
        name: [round(rng.uniform(-1.0, 1.0), 6) for _ in range(PREDICTION_LENGTH)]
        for name in FUTURE_COVARIATES
    }

    return {
        "itemId": "USDKRW",
        "timestamps": [ts.strftime("%Y-%m-%dT%H:%M:%SZ") for ts in timestamps],
        "target": target,
        "pastCovariates": past,
        "futureCovariates": future,
        "predictionLength": PREDICTION_LENGTH,
        "frequency": FREQUENCY,
        "evidenceIds": ["WARMUP-LOCAL"],
        "covariateFrameId": f"WARMUP-{seed}",
    }
