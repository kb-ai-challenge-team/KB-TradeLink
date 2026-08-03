from __future__ import annotations

import sys
from copy import deepcopy
from pathlib import Path

import pytest

SERVICE_ROOT = Path(__file__).resolve().parents[1]
if str(SERVICE_ROOT) not in sys.path:
    sys.path.insert(0, str(SERVICE_ROOT))


@pytest.fixture
def forecast_payload() -> dict:
    return {
        "itemId": "USD/KRW",
        "timestamps": [
            "2026-07-20T00:00:00Z",
            "2026-07-21T00:00:00Z",
            "2026-07-22T00:00:00Z",
            "2026-07-23T00:00:00Z",
            "2026-07-24T00:00:00Z",
        ],
        "target": [1382.1, 1380.4, 1388.2, 1390.1, 1387.6],
        "pastCovariates": {
            "event_intensity": [0.0, 0.0, 0.2, 0.4, 0.3],
            "scheduled_policy": [False, False, False, True, False],
        },
        "futureCovariates": {
            "scheduled_policy": [False, True, False],
        },
        "predictionLength": 3,
        "frequency": "D",
        "evidenceIds": ["evidence:policy-calendar:2026-07"],
        "covariateFrameId": "kg2ts:usdkrw:2026-07-24:v1",
    }


@pytest.fixture
def payload_copy(forecast_payload: dict):
    def copy_payload() -> dict:
        return deepcopy(forecast_payload)

    return copy_payload
