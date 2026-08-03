from __future__ import annotations

from copy import deepcopy

import pandas as pd
from fastapi.testclient import TestClient
from tradegraph_forecast.app import create_app
from tradegraph_forecast.config import Settings
from tradegraph_forecast.providers.local import LocalChronosProvider


def mock_settings() -> Settings:
    return Settings(tradegraph_mode="test", chronos_provider="mock")


def test_mock_health_is_explicit() -> None:
    with TestClient(create_app(mock_settings())) as client:
        response = client.get("/health")

    assert response.status_code == 200
    assert response.json() == {
        "status": "ready",
        "provider": "mock",
        "ready": True,
        "isMock": True,
        "modelId": "mock-random-walk",
        "modelRevision": "fixture-v1",
        "packageVersion": None,
        "device": "cpu",
        "error": None,
    }


def test_mock_forecast_is_deterministic_and_labeled(
    forecast_payload: dict,
) -> None:
    with TestClient(create_app(mock_settings())) as client:
        first = client.post("/forecast", json=forecast_payload)
        second = client.post("/forecast", json=forecast_payload)

    assert first.status_code == 200
    assert second.status_code == 200
    first_json = first.json()
    second_json = second.json()

    assert first_json["modelName"] == "mock-random-walk"
    assert first_json["modelVersion"] == "fixture-v1"
    assert first_json["diagnostics"]["provider"] == "mock"
    assert first_json["diagnostics"]["isMock"] is True
    assert first_json["diagnostics"]["modelConfidence"] == 0.0
    assert first_json["quantiles"] == second_json["quantiles"]
    assert first_json["horizonDays"] == [1, 2, 3]
    assert len(first_json["quantiles"]) == 3
    for point in first_json["quantiles"]:
        assert point["p10"] <= point["p50"] <= point["p90"]


def test_scenario_endpoint_returns_distinct_deterministic_scenarios(
    forecast_payload: dict,
) -> None:
    base = deepcopy(forecast_payload)
    base["futureCovariates"] = {}
    request = {
        "base": base,
        "scenarios": [
            {
                "scenarioId": "baseline",
                "futureCovariates": {"scheduled_policy": [False, False, False]},
            },
            {
                "scenarioId": "announcement",
                "futureCovariates": {"scheduled_policy": [False, True, False]},
                "evidenceIds": ["evidence:announcement"],
            },
        ],
    }

    with TestClient(create_app(mock_settings())) as client:
        response = client.post("/forecast/scenarios", json=request)

    assert response.status_code == 200
    forecasts = response.json()["forecasts"]
    assert [item["scenarioId"] for item in forecasts] == [
        "baseline",
        "announcement",
    ]
    assert (
        forecasts[0]["forecast"]["quantiles"] != forecasts[1]["forecast"]["quantiles"]
    )
    assert forecasts[1]["forecast"]["evidenceIds"] == [
        "evidence:policy-calendar:2026-07",
        "evidence:announcement",
    ]


def test_request_validation_returns_422(forecast_payload: dict) -> None:
    invalid = deepcopy(forecast_payload)
    invalid["futureCovariates"]["unknown"] = [1.0, 2.0, 3.0]

    with TestClient(create_app(mock_settings())) as client:
        response = client.post("/forecast", json=invalid)

    assert response.status_code == 422


def test_local_load_failure_is_degraded_without_mock_fallback(
    monkeypatch,
    forecast_payload: dict,
) -> None:
    settings = Settings(tradegraph_mode="development", chronos_provider="local")
    provider = LocalChronosProvider(settings)

    def fail_load():
        raise OSError("checkpoint unavailable")

    monkeypatch.setattr(provider, "_load_pipeline", fail_load)

    with TestClient(create_app(settings, provider=provider)) as client:
        health = client.get("/health")
        forecast = client.post("/forecast", json=forecast_payload)

    assert health.status_code == 503
    assert health.json()["provider"] == "local"
    assert health.json()["isMock"] is False
    assert "checkpoint unavailable" in health.json()["error"]
    assert forecast.status_code == 503
    assert forecast.json()["detail"]["code"] == "chronos_unavailable"


def test_local_provider_maps_native_quantile_columns(
    monkeypatch,
    forecast_payload: dict,
) -> None:
    settings = Settings(
        tradegraph_mode="test",
        chronos_provider="local",
        batch_size=4,
        context_length=128,
    )
    provider = LocalChronosProvider(settings)

    class FakePipeline:
        def predict_df(self, history_df, future_df=None, **kwargs):
            assert kwargs["quantile_levels"] == [0.1, 0.5, 0.9]
            assert kwargs["cross_learning"] is False
            assert kwargs["freq"] == "D"
            assert len(history_df) == 5
            assert len(future_df) == 3
            return pd.DataFrame(
                {
                    "__item_id": ["USD/KRW"] * 3,
                    "__timestamp": future_df["__timestamp"],
                    "target_name": ["__target"] * 3,
                    "predictions": [1400.0, 1401.0, 1402.0],
                    "0.1": [1380.0, 1379.0, 1378.0],
                    "0.5": [1400.0, 1401.0, 1402.0],
                    "0.9": [1420.0, 1423.0, 1426.0],
                }
            )

    monkeypatch.setattr(provider, "_load_pipeline", lambda: FakePipeline())

    with TestClient(create_app(settings, provider=provider)) as client:
        response = client.post("/forecast", json=forecast_payload)

    assert response.status_code == 200
    body = response.json()
    assert body["modelName"] == "amazon/chronos-2"
    assert body["diagnostics"]["provider"] == "local"
    assert body["diagnostics"]["isMock"] is False
    assert [point["p50"] for point in body["quantiles"]] == [
        1400.0,
        1401.0,
        1402.0,
    ]
