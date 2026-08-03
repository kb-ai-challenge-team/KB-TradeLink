from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass
from datetime import datetime, timezone

from tradegraph_forecast.contracts import (
    ForecastDiagnostics,
    ForecastQuantile,
    ForecastRequest,
    HealthResponse,
    ProbabilisticForecast,
)


class ProviderError(RuntimeError):
    """Base class for provider failures."""


class ProviderUnavailable(ProviderError):
    """Raised when the selected provider is not ready."""


class ProviderInputError(ProviderError):
    """Raised when the provider rejects otherwise valid API input."""


class ProviderInferenceError(ProviderError):
    """Raised when model inference fails."""


@dataclass(frozen=True, slots=True)
class ProviderResult:
    model_name: str
    model_version: str
    package_version: str | None
    points: list[ForecastQuantile]
    model_confidence: float = 0.0
    out_of_distribution_score: float | None = None
    confidence_method: str = "unavailable_requires_backtest"
    warnings: tuple[str, ...] = ()


def input_completeness(request: ForecastRequest) -> float:
    values: list[object | None] = [*request.target]
    for covariate in request.past_covariates.values():
        values.extend(covariate)
    for covariate in request.future_covariates.values():
        values.extend(covariate)
    if not values:
        return 0.0
    observed = sum(value is not None for value in values)
    return observed / len(values)


def build_response(
    request: ForecastRequest,
    result: ProviderResult,
    *,
    provider: str,
    is_mock: bool,
) -> ProbabilisticForecast:
    as_of = request.timestamps[-1]
    horizon_days = [
        (point.timestamp.date() - as_of.date()).days for point in result.points
    ]
    return ProbabilisticForecast(
        model_name=result.model_name,
        model_version=result.model_version,
        generated_at=datetime.now(timezone.utc),
        as_of=as_of,
        horizon_days=horizon_days,
        quantiles=result.points,
        diagnostics=ForecastDiagnostics(
            input_completeness=input_completeness(request),
            model_confidence=result.model_confidence,
            out_of_distribution_score=result.out_of_distribution_score,
            provider=provider,
            is_mock=is_mock,
            package_version=result.package_version,
            confidence_method=result.confidence_method,
            warnings=list(result.warnings),
        ),
        evidence_ids=request.evidence_ids,
        covariate_frame_id=request.covariate_frame_id,
    )


class ForecastProvider(ABC):
    @abstractmethod
    async def initialize(self) -> None:
        """Initialize the selected provider without changing provider type."""

    async def close(self) -> None:
        """Release resources held by the provider."""

    @property
    @abstractmethod
    def health(self) -> HealthResponse:
        """Return provider readiness and provenance."""

    @abstractmethod
    async def forecast(self, request: ForecastRequest) -> ProbabilisticForecast:
        """Generate one probabilistic forecast."""
