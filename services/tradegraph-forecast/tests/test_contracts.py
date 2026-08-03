from __future__ import annotations

from copy import deepcopy

import pytest
from pydantic import ValidationError
from tradegraph_forecast.contracts import (
    ForecastRequest,
    ScenarioForecastRequest,
    future_timestamps,
)


def test_valid_request_generates_expected_future_timestamps(
    forecast_payload: dict,
) -> None:
    request = ForecastRequest.model_validate(forecast_payload)

    generated = future_timestamps(request)
    assert [value.isoformat() for value in generated] == [
        "2026-07-25T00:00:00+00:00",
        "2026-07-26T00:00:00+00:00",
        "2026-07-27T00:00:00+00:00",
    ]


def test_future_covariate_requires_historical_values(payload_copy) -> None:
    payload = payload_copy()
    payload["futureCovariates"]["future_gdp"] = [1.0, 1.1, 1.2]

    with pytest.raises(
        ValidationError,
        match="futureCovariates keys must be a subset",
    ):
        ForecastRequest.model_validate(payload)


def test_future_covariate_length_must_equal_prediction_length(
    payload_copy,
) -> None:
    payload = payload_copy()
    payload["futureCovariates"]["scheduled_policy"] = [False, True]

    with pytest.raises(ValidationError, match="exactly 3 values"):
        ForecastRequest.model_validate(payload)


def test_covariate_type_must_be_consistent(payload_copy) -> None:
    payload = payload_copy()
    payload["futureCovariates"]["scheduled_policy"] = [False, "yes", False]

    with pytest.raises(ValidationError, match="one value type"):
        ForecastRequest.model_validate(payload)


def test_history_must_be_regular(payload_copy) -> None:
    payload = payload_copy()
    payload["timestamps"][2] = "2026-07-23T12:00:00Z"

    with pytest.raises(ValidationError, match="strictly increasing|regular"):
        ForecastRequest.model_validate(payload)


def test_latest_target_must_be_observed(payload_copy) -> None:
    payload = payload_copy()
    payload["target"][-1] = None

    with pytest.raises(ValidationError, match="latest target"):
        ForecastRequest.model_validate(payload)


def test_explicit_future_timestamps_must_align(payload_copy) -> None:
    payload = payload_copy()
    payload["futureTimestamps"] = [
        "2026-07-26T00:00:00Z",
        "2026-07-27T00:00:00Z",
        "2026-07-28T00:00:00Z",
    ]

    with pytest.raises(ValidationError, match="immediately follow"):
        ForecastRequest.model_validate(payload)


def test_scenario_merges_covariates_and_evidence(
    forecast_payload: dict,
) -> None:
    base = deepcopy(forecast_payload)
    base["futureCovariates"] = {"scheduled_policy": [False, False, False]}
    scenario_request = ScenarioForecastRequest.model_validate(
        {
            "base": base,
            "scenarios": [
                {
                    "scenarioId": "scheduled-announcement",
                    "futureCovariates": {"scheduled_policy": [False, True, False]},
                    "evidenceIds": ["evidence:scenario"],
                }
            ],
        }
    )

    derived = scenario_request.request_for(scenario_request.scenarios[0])
    assert derived.future_covariates["scheduled_policy"] == [
        False,
        True,
        False,
    ]
    assert derived.evidence_ids == [
        "evidence:policy-calendar:2026-07",
        "evidence:scenario",
    ]


def test_scenario_ids_must_be_unique(forecast_payload: dict) -> None:
    with pytest.raises(ValidationError, match="scenarioId values must be unique"):
        ScenarioForecastRequest.model_validate(
            {
                "base": forecast_payload,
                "scenarios": [
                    {"scenarioId": "same"},
                    {"scenarioId": "same"},
                ],
            }
        )
