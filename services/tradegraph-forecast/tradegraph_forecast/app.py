from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import datetime, timezone

from fastapi import FastAPI, HTTPException, Response, status

from tradegraph_forecast import __version__
from tradegraph_forecast.config import Settings
from tradegraph_forecast.contracts import (
    ForecastRequest,
    HealthResponse,
    ProbabilisticForecast,
    ScenarioForecastRequest,
    ScenarioForecastResponse,
    ScenarioForecastResult,
)
from tradegraph_forecast.providers.base import (
    ForecastProvider,
    ProviderInferenceError,
    ProviderInputError,
    ProviderUnavailable,
)
from tradegraph_forecast.providers.factory import create_provider


def _provider_http_error(exc: Exception) -> HTTPException:
    if isinstance(exc, ProviderUnavailable):
        return HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={"code": "chronos_unavailable", "message": str(exc)},
        )
    if isinstance(exc, ProviderInputError):
        return HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail={"code": "provider_input_invalid", "message": str(exc)},
        )
    if isinstance(exc, ProviderInferenceError):
        return HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail={"code": "forecast_inference_failed", "message": str(exc)},
        )
    return HTTPException(
        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        detail={"code": "forecast_failed", "message": "Forecast generation failed"},
    )


def create_app(
    settings: Settings | None = None,
    provider: ForecastProvider | None = None,
) -> FastAPI:
    resolved_settings = settings or Settings.from_env()
    resolved_provider = provider or create_provider(resolved_settings)

    @asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        await resolved_provider.initialize()
        yield
        await resolved_provider.close()

    app = FastAPI(
        title="TradeGraph Forecast",
        version=__version__,
        description=(
            "Conditional probabilistic FX forecasts using an explicitly selected "
            "local Chronos-2 or demo/test mock provider."
        ),
        lifespan=lifespan,
    )
    app.state.settings = resolved_settings
    app.state.provider = resolved_provider

    @app.get("/health", response_model=HealthResponse)
    async def health(response: Response) -> HealthResponse:
        provider_health = resolved_provider.health
        if not provider_health.ready:
            response.status_code = status.HTTP_503_SERVICE_UNAVAILABLE
        return provider_health

    @app.post("/forecast", response_model=ProbabilisticForecast)
    async def forecast(request: ForecastRequest) -> ProbabilisticForecast:
        try:
            return await resolved_provider.forecast(request)
        except (ProviderUnavailable, ProviderInputError, ProviderInferenceError) as exc:
            raise _provider_http_error(exc) from exc

    @app.post("/forecast/scenarios", response_model=ScenarioForecastResponse)
    async def forecast_scenarios(
        request: ScenarioForecastRequest,
    ) -> ScenarioForecastResponse:
        forecasts: list[ScenarioForecastResult] = []
        for scenario in request.scenarios:
            scenario_request = request.request_for(scenario)
            try:
                result = await resolved_provider.forecast(scenario_request)
            except (
                ProviderUnavailable,
                ProviderInputError,
                ProviderInferenceError,
            ) as exc:
                raise _provider_http_error(exc) from exc
            forecasts.append(
                ScenarioForecastResult(
                    scenario_id=scenario.scenario_id,
                    forecast=result,
                )
            )
        return ScenarioForecastResponse(
            generated_at=datetime.now(timezone.utc),
            forecasts=forecasts,
        )

    return app


app = create_app()
