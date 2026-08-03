from __future__ import annotations

import math
from datetime import datetime, timezone
from typing import Annotated, Literal, TypeAlias

import pandas as pd
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


def _to_camel(value: str) -> str:
    first, *rest = value.split("_")
    return first + "".join(part.capitalize() for part in rest)


class APIModel(BaseModel):
    model_config = ConfigDict(
        alias_generator=_to_camel,
        populate_by_name=True,
        extra="forbid",
        allow_inf_nan=False,
    )


CovariateValue: TypeAlias = float | str | bool | None
Covariates: TypeAlias = dict[str, list[CovariateValue]]
RESERVED_COLUMNS = {"__item_id", "__timestamp", "__target"}


def _utc_index(values: list[datetime]) -> pd.DatetimeIndex:
    return pd.DatetimeIndex(pd.to_datetime(values, utc=True))


def _future_index(
    last_timestamp: datetime,
    *,
    prediction_length: int,
    frequency: str,
) -> pd.DatetimeIndex:
    start = pd.Timestamp(last_timestamp)
    return pd.date_range(
        start=start,
        periods=prediction_length + 1,
        freq=frequency,
    )[1:]


def future_timestamps(request: ForecastRequest) -> list[datetime]:
    if request.future_timestamps is not None:
        return request.future_timestamps
    return [
        timestamp.to_pydatetime()
        for timestamp in _future_index(
            request.timestamps[-1],
            prediction_length=request.prediction_length,
            frequency=request.frequency,
        )
    ]


def _value_kind(values: list[CovariateValue]) -> str | None:
    kinds: set[str] = set()
    for value in values:
        if value is None:
            continue
        if isinstance(value, bool):
            kinds.add("boolean")
        elif isinstance(value, (int, float)):
            if not math.isfinite(float(value)):
                raise ValueError("covariate values must be finite or null")
            kinds.add("numeric")
        elif isinstance(value, str):
            kinds.add("string")
        else:
            raise TypeError(f"unsupported covariate type: {type(value).__name__}")
    if len(kinds) > 1:
        raise ValueError(
            "each covariate must contain one value type: numeric, string, or boolean"
        )
    return next(iter(kinds), None)


def _validate_covariates(
    covariates: Covariates,
    *,
    expected_length: int,
    label: str,
) -> dict[str, str | None]:
    if len(covariates) > 64:
        raise ValueError(f"{label} supports at most 64 covariates")

    kinds: dict[str, str | None] = {}
    for name, values in covariates.items():
        if not name.strip():
            raise ValueError(f"{label} contains an empty covariate name")
        if name in RESERVED_COLUMNS:
            raise ValueError(f"{label} uses reserved covariate name '{name}'")
        if len(values) != expected_length:
            raise ValueError(
                f"{label}.{name} must contain exactly {expected_length} values"
            )
        kinds[name] = _value_kind(values)
    return kinds


class ForecastRequest(APIModel):
    """One regularly-spaced FX rate series and its optional covariates."""

    item_id: Annotated[str, Field(min_length=1, max_length=128)]
    timestamps: Annotated[list[datetime], Field(min_length=5, max_length=8192)]
    target: Annotated[list[float | None], Field(min_length=5, max_length=8192)]
    past_covariates: Covariates = Field(default_factory=dict)
    future_timestamps: list[datetime] | None = None
    future_covariates: Covariates = Field(default_factory=dict)
    prediction_length: Annotated[int, Field(ge=1, le=1024)]
    frequency: Annotated[str, Field(min_length=1, max_length=32)] = "D"
    evidence_ids: list[str] = Field(default_factory=list, max_length=256)
    covariate_frame_id: Annotated[str, Field(min_length=1, max_length=256)]

    @field_validator("item_id", "covariate_frame_id", "frequency")
    @classmethod
    def strip_non_empty(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("value must not be empty")
        return value

    @field_validator("evidence_ids")
    @classmethod
    def evidence_ids_are_unique(cls, values: list[str]) -> list[str]:
        normalized = [value.strip() for value in values]
        if any(not value for value in normalized):
            raise ValueError("evidenceIds must not contain empty values")
        if len(normalized) != len(set(normalized)):
            raise ValueError("evidenceIds must be unique")
        return normalized

    @model_validator(mode="after")
    def validate_time_series(self) -> ForecastRequest:
        if len(self.timestamps) != len(self.target):
            raise ValueError("timestamps and target must have the same length")

        if self.target[-1] is None:
            raise ValueError("the latest target value must be observed")
        non_null_targets = [value for value in self.target if value is not None]
        if len(non_null_targets) < 5:
            raise ValueError("target must contain at least five observed values")
        if any(value is not None and value <= 0 for value in self.target):
            raise ValueError("FX target values must be greater than zero")

        try:
            offset = pd.tseries.frequencies.to_offset(self.frequency)
        except ValueError as exc:
            raise ValueError("frequency must be a valid pandas frequency") from exc
        if offset.n <= 0:
            raise ValueError("frequency must advance time")

        history_index = _utc_index(self.timestamps)
        if not history_index.is_monotonic_increasing or not history_index.is_unique:
            raise ValueError("timestamps must be strictly increasing")

        expected_history = pd.date_range(
            start=history_index[0],
            periods=len(history_index),
            freq=self.frequency,
        )
        if not history_index.equals(expected_history):
            raise ValueError(
                "timestamps must be regular at the declared frequency; "
                "resample and mark missing observations explicitly"
            )

        past_kinds = _validate_covariates(
            self.past_covariates,
            expected_length=len(self.target),
            label="pastCovariates",
        )
        future_kinds = _validate_covariates(
            self.future_covariates,
            expected_length=self.prediction_length,
            label="futureCovariates",
        )

        unknown = set(self.future_covariates) - set(self.past_covariates)
        if unknown:
            raise ValueError(
                "futureCovariates keys must be a subset of pastCovariates keys: "
                + ", ".join(sorted(unknown))
            )
        for name, future_kind in future_kinds.items():
            past_kind = past_kinds[name]
            if (
                past_kind is not None
                and future_kind is not None
                and past_kind != future_kind
            ):
                raise ValueError(
                    f"past and future values for covariate '{name}' "
                    "must use the same value type"
                )

        expected_future = _future_index(
            self.timestamps[-1],
            prediction_length=self.prediction_length,
            frequency=self.frequency,
        )
        if self.future_timestamps is not None:
            if len(self.future_timestamps) != self.prediction_length:
                raise ValueError(
                    "futureTimestamps must contain exactly predictionLength values"
                )
            if not _utc_index(self.future_timestamps).equals(
                _utc_index([value.to_pydatetime() for value in expected_future])
            ):
                raise ValueError(
                    "futureTimestamps must immediately follow history at the "
                    "declared frequency"
                )

        return self


class ScenarioDefinition(APIModel):
    scenario_id: Annotated[str, Field(min_length=1, max_length=128)]
    future_timestamps: list[datetime] | None = None
    future_covariates: Covariates = Field(default_factory=dict)
    evidence_ids: list[str] = Field(default_factory=list, max_length=256)

    @field_validator("scenario_id")
    @classmethod
    def strip_scenario_id(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("scenarioId must not be empty")
        return value

    @field_validator("evidence_ids")
    @classmethod
    def validate_evidence_ids(cls, values: list[str]) -> list[str]:
        normalized = [value.strip() for value in values]
        if any(not value for value in normalized):
            raise ValueError("evidenceIds must not contain empty values")
        if len(normalized) != len(set(normalized)):
            raise ValueError("evidenceIds must be unique")
        return normalized


class ScenarioForecastRequest(APIModel):
    base: ForecastRequest
    scenarios: Annotated[list[ScenarioDefinition], Field(min_length=1, max_length=20)]

    @model_validator(mode="after")
    def validate_scenarios(self) -> ScenarioForecastRequest:
        scenario_ids = [scenario.scenario_id for scenario in self.scenarios]
        if len(scenario_ids) != len(set(scenario_ids)):
            raise ValueError("scenarioId values must be unique")

        past_kinds = _validate_covariates(
            self.base.past_covariates,
            expected_length=len(self.base.target),
            label="pastCovariates",
        )
        expected_future = future_timestamps(self.base)

        for scenario in self.scenarios:
            combined = {
                **self.base.future_covariates,
                **scenario.future_covariates,
            }
            future_kinds = _validate_covariates(
                combined,
                expected_length=self.base.prediction_length,
                label=f"scenarios.{scenario.scenario_id}.futureCovariates",
            )
            unknown = set(combined) - set(self.base.past_covariates)
            if unknown:
                raise ValueError(
                    f"scenario '{scenario.scenario_id}' contains future covariates "
                    "without historical values: " + ", ".join(sorted(unknown))
                )
            for name, future_kind in future_kinds.items():
                past_kind = past_kinds[name]
                if (
                    past_kind is not None
                    and future_kind is not None
                    and past_kind != future_kind
                ):
                    raise ValueError(
                        f"scenario '{scenario.scenario_id}' changes the value type "
                        f"of covariate '{name}'"
                    )

            if scenario.future_timestamps is not None:
                if len(scenario.future_timestamps) != self.base.prediction_length:
                    raise ValueError(
                        f"scenario '{scenario.scenario_id}' futureTimestamps must "
                        "contain exactly predictionLength values"
                    )
                if not _utc_index(scenario.future_timestamps).equals(
                    _utc_index(expected_future)
                ):
                    raise ValueError(
                        f"scenario '{scenario.scenario_id}' futureTimestamps do not "
                        "match the forecast horizon"
                    )

        return self

    def request_for(self, scenario: ScenarioDefinition) -> ForecastRequest:
        data = self.base.model_dump(mode="python")
        data["future_covariates"] = {
            **self.base.future_covariates,
            **scenario.future_covariates,
        }
        if scenario.future_timestamps is not None:
            data["future_timestamps"] = scenario.future_timestamps
        data["evidence_ids"] = list(
            dict.fromkeys([*self.base.evidence_ids, *scenario.evidence_ids])
        )
        return ForecastRequest.model_validate(data)


class ForecastQuantile(APIModel):
    timestamp: datetime
    p10: float
    p50: float
    p90: float

    @model_validator(mode="after")
    def quantiles_are_ordered(self) -> ForecastQuantile:
        if not self.p10 <= self.p50 <= self.p90:
            raise ValueError("forecast quantiles must satisfy p10 <= p50 <= p90")
        return self


class ForecastDiagnostics(APIModel):
    input_completeness: Annotated[float, Field(ge=0, le=1)]
    model_confidence: Annotated[float, Field(ge=0, le=1)]
    out_of_distribution_score: Annotated[float | None, Field(ge=0, le=1)] = None
    provider: Literal["local", "mock"]
    is_mock: bool
    package_version: str | None = None
    confidence_method: str
    warnings: list[str] = Field(default_factory=list)


class ProbabilisticForecast(APIModel):
    model_name: str
    model_version: str
    generated_at: datetime
    as_of: datetime
    horizon_days: list[int]
    quantiles: list[ForecastQuantile]
    diagnostics: ForecastDiagnostics
    evidence_ids: list[str]
    covariate_frame_id: str


class ScenarioForecastResult(APIModel):
    scenario_id: str
    forecast: ProbabilisticForecast


class ScenarioForecastResponse(APIModel):
    generated_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    forecasts: list[ScenarioForecastResult]


class HealthResponse(APIModel):
    status: Literal["ready", "degraded"]
    provider: Literal["local", "mock"]
    ready: bool
    is_mock: bool
    model_id: str
    model_revision: str
    package_version: str | None = None
    device: str
    error: str | None = None
