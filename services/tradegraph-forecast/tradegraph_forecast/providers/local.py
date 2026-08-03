from __future__ import annotations

import asyncio
from importlib.metadata import PackageNotFoundError, version
from typing import Any

from tradegraph_forecast.config import Settings
from tradegraph_forecast.contracts import (
    ForecastQuantile,
    ForecastRequest,
    HealthResponse,
    ProbabilisticForecast,
    future_timestamps,
)

from .base import (
    ForecastProvider,
    ProviderInferenceError,
    ProviderInputError,
    ProviderResult,
    ProviderUnavailable,
    build_response,
)


def _installed_chronos_version() -> str | None:
    try:
        return version("chronos-forecasting")
    except PackageNotFoundError:
        return None


class LocalChronosProvider(ForecastProvider):
    """Official Chronos-2 provider loaded from Hugging Face or a local path."""

    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self._pipeline: Any | None = None
        self._ready = False
        self._error: str | None = None
        self._package_version = _installed_chronos_version()
        self._semaphore = asyncio.Semaphore(settings.max_concurrency)

    def _load_pipeline(self) -> Any:
        from chronos import BaseChronosPipeline, Chronos2Pipeline

        kwargs: dict[str, Any] = {
            "revision": self.settings.model_revision,
            "device_map": self.settings.device,
            "local_files_only": self.settings.local_files_only,
        }
        if self.settings.cache_dir is not None:
            kwargs["cache_dir"] = str(self.settings.cache_dir)

        pipeline = BaseChronosPipeline.from_pretrained(
            self.settings.model_id,
            **kwargs,
        )
        if not isinstance(pipeline, Chronos2Pipeline):
            raise TypeError(
                f"{self.settings.model_id!r} did not load as Chronos2Pipeline"
            )
        return pipeline

    async def initialize(self) -> None:
        try:
            self._pipeline = await asyncio.to_thread(self._load_pipeline)
        except Exception as exc:  # noqa: BLE001 - provider readiness boundary
            self._pipeline = None
            self._ready = False
            self._error = f"{type(exc).__name__}: {exc}"
            return

        self._package_version = _installed_chronos_version()
        self._ready = True
        self._error = None

    async def close(self) -> None:
        self._pipeline = None
        self._ready = False

    @property
    def health(self) -> HealthResponse:
        return HealthResponse(
            status="ready" if self._ready else "degraded",
            provider="local",
            ready=self._ready,
            is_mock=False,
            model_id=self.settings.model_id,
            model_revision=self.settings.model_revision,
            package_version=self._package_version,
            device=self.settings.device,
            error=self._error,
        )

    def _forecast_sync(self, request: ForecastRequest) -> ProviderResult:
        import numpy as np
        import pandas as pd

        if self._pipeline is None:
            raise ProviderUnavailable(self._error or "Chronos-2 is not initialized")

        def naive_utc(values: list[Any]) -> Any:
            """tz 를 떼고 UTC 벽시계로 만든다.

            Chronos 의 df_utils.normalize_df 가 `df[ts].to_numpy().view("int64")`
            를 한다. tz-aware 컬럼의 to_numpy() 는 datetime64 가 아니라
            Timestamp 객체의 object 배열을 돌려주므로 view 가
            "Cannot change data-type for array of references." 로 터진다.
            계약(contracts.py)이 항상 UTC 로 정규화하므로 tz 를 떼도 순간은 보존된다.
            """
            index = pd.DatetimeIndex(pd.to_datetime(values, utc=True))
            return index.tz_convert("UTC").tz_localize(None)

        context_length = min(self.settings.context_length, len(request.target))
        start = len(request.target) - context_length
        history: dict[str, Any] = {
            "__item_id": [request.item_id] * context_length,
            "__timestamp": naive_utc(request.timestamps[start:]),
            "__target": [
                np.nan if value is None else value for value in request.target[start:]
            ],
        }
        for name, values in request.past_covariates.items():
            history[name] = values[start:]
        history_df = pd.DataFrame(history)

        forecast_timestamps = future_timestamps(request)
        future_df: pd.DataFrame | None = None
        if request.future_covariates:
            future_data: dict[str, Any] = {
                "__item_id": [request.item_id] * request.prediction_length,
                "__timestamp": naive_utc(forecast_timestamps),
                **request.future_covariates,
            }
            future_df = pd.DataFrame(future_data)

        try:
            prediction = self._pipeline.predict_df(
                history_df,
                future_df=future_df,
                prediction_length=request.prediction_length,
                quantile_levels=[0.1, 0.5, 0.9],
                id_column="__item_id",
                timestamp_column="__timestamp",
                target="__target",
                batch_size=self.settings.batch_size,
                context_length=context_length,
                cross_learning=False,
                validate_inputs=True,
                freq=request.frequency,
            )
        except ValueError as exc:
            raise ProviderInputError(str(exc)) from exc
        except Exception as exc:
            raise ProviderInferenceError(
                f"Chronos-2 inference failed: {type(exc).__name__}: {exc}"
            ) from exc

        if len(prediction) != request.prediction_length:
            raise ProviderInferenceError(
                "Chronos-2 returned an unexpected number of forecast rows"
            )

        points: list[ForecastQuantile] = []
        for row in prediction.to_dict(orient="records"):
            try:
                points.append(
                    ForecastQuantile(
                        # 모델에 tz 를 떼고 넣었으므로 돌려줄 때 UTC 로 복원한다.
                        # 응답 계약은 tz-aware ISO(…Z)를 유지해야 한다.
                        timestamp=pd.Timestamp(row["__timestamp"]).tz_localize("UTC"),
                        p10=float(row["0.1"]),
                        p50=float(row["0.5"]),
                        p90=float(row["0.9"]),
                    )
                )
            except (KeyError, TypeError, ValueError) as exc:
                raise ProviderInferenceError(
                    "Chronos-2 returned malformed quantile output"
                ) from exc

        return ProviderResult(
            model_name=self.settings.model_id,
            model_version=self.settings.model_revision,
            package_version=self._package_version,
            points=points,
            model_confidence=0.0,
            confidence_method="unavailable_requires_rolling_backtest",
            warnings=(
                (
                    "Chronos-2 does not emit model confidence or an OOD score; "
                    "calibrate these in the ensemble layer."
                ),
            ),
        )

    async def forecast(self, request: ForecastRequest) -> ProbabilisticForecast:
        if not self._ready:
            raise ProviderUnavailable(self._error or "Chronos-2 is not ready")
        async with self._semaphore:
            result = await asyncio.to_thread(self._forecast_sync, request)
        return build_response(request, result, provider="local", is_mock=False)
