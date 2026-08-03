from __future__ import annotations

from tradegraph_forecast.config import ConfigurationError, Settings

from .base import ForecastProvider
from .local import LocalChronosProvider
from .mock import MockChronosProvider


def create_provider(settings: Settings) -> ForecastProvider:
    if settings.chronos_provider == "local":
        return LocalChronosProvider(settings)

    if settings.chronos_provider == "mock":
        if settings.tradegraph_mode not in {"demo", "test"}:
            raise ConfigurationError(
                "CHRONOS_PROVIDER=mock is allowed only when "
                "TRADEGRAPH_MODE is demo or test"
            )
        return MockChronosProvider()

    raise ConfigurationError(
        f"Unsupported CHRONOS_PROVIDER: {settings.chronos_provider!r}"
    )
