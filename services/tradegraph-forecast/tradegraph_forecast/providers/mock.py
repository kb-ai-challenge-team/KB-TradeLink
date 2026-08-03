from __future__ import annotations

import hashlib
import json
import math
from itertools import pairwise
from statistics import pstdev

from tradegraph_forecast.contracts import (
    ForecastQuantile,
    ForecastRequest,
    HealthResponse,
    ProbabilisticForecast,
    future_timestamps,
)

from .base import ForecastProvider, ProviderResult, build_response


class MockChronosProvider(ForecastProvider):
    """Deterministic demo/test provider. It never identifies itself as Chronos."""

    MODEL_NAME = "mock-random-walk"
    MODEL_VERSION = "fixture-v1"
    _Z_10_90 = 1.2815515655446004

    def __init__(self) -> None:
        self._ready = False

    async def initialize(self) -> None:
        self._ready = True

    @property
    def health(self) -> HealthResponse:
        return HealthResponse(
            status="ready" if self._ready else "degraded",
            provider="mock",
            ready=self._ready,
            is_mock=True,
            model_id=self.MODEL_NAME,
            model_revision=self.MODEL_VERSION,
            package_version=None,
            device="cpu",
            error=None if self._ready else "mock provider is not initialized",
        )

    @staticmethod
    def _scenario_bias(request: ForecastRequest, sigma: float) -> float:
        payload = {
            "itemId": request.item_id,
            "covariateFrameId": request.covariate_frame_id,
            "futureCovariates": request.future_covariates,
        }
        digest = hashlib.sha256(
            json.dumps(
                payload,
                sort_keys=True,
                separators=(",", ":"),
                ensure_ascii=False,
            ).encode("utf-8")
        ).digest()
        unit_interval = int.from_bytes(digest[:8], "big") / (2**64 - 1)
        return (unit_interval - 0.5) * sigma * 0.2

    async def forecast(self, request: ForecastRequest) -> ProbabilisticForecast:
        observed = [float(value) for value in request.target if value is not None]
        log_returns = [
            math.log(current / previous) for previous, current in pairwise(observed)
        ]
        sigma = pstdev(log_returns[-256:]) if len(log_returns) > 1 else 0.0
        sigma = min(max(sigma, 0.002), 0.2)
        bias = self._scenario_bias(request, sigma)
        last_value = observed[-1]

        points: list[ForecastQuantile] = []
        for step, timestamp in enumerate(future_timestamps(request), start=1):
            scale = sigma * math.sqrt(step)
            center = bias * step
            points.append(
                ForecastQuantile(
                    timestamp=timestamp,
                    p10=last_value * math.exp(center - self._Z_10_90 * scale),
                    p50=last_value * math.exp(center),
                    p90=last_value * math.exp(center + self._Z_10_90 * scale),
                )
            )

        result = ProviderResult(
            model_name=self.MODEL_NAME,
            model_version=self.MODEL_VERSION,
            package_version=None,
            points=points,
            model_confidence=0.0,
            confidence_method="mock_not_a_model_confidence",
            warnings=(
                (
                    "Demo/test output from a deterministic mock random walk; "
                    "it is not a Chronos-2 forecast."
                ),
            ),
        )
        return build_response(request, result, provider="mock", is_mock=True)
