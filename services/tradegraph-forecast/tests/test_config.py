from __future__ import annotations

import pytest
from tradegraph_forecast.config import (
    DEFAULT_MODEL_ID,
    DEFAULT_MODEL_REVISION,
    ConfigurationError,
    Settings,
)
from tradegraph_forecast.providers.factory import create_provider
from tradegraph_forecast.providers.local import LocalChronosProvider
from tradegraph_forecast.providers.mock import MockChronosProvider


def test_defaults_pin_official_model_and_revision() -> None:
    settings = Settings.from_env({})

    assert settings.chronos_provider == "local"
    assert settings.model_id == DEFAULT_MODEL_ID == "amazon/chronos-2"
    assert (
        settings.model_revision
        == DEFAULT_MODEL_REVISION
        == "29ec3766d36d6f73f0696f85560a422f50e8498c"
    )
    assert isinstance(create_provider(settings), LocalChronosProvider)


@pytest.mark.parametrize("mode", ["demo", "test"])
def test_mock_is_explicitly_allowed_in_demo_and_test(mode: str) -> None:
    settings = Settings.from_env({"TRADEGRAPH_MODE": mode, "CHRONOS_PROVIDER": "mock"})

    assert isinstance(create_provider(settings), MockChronosProvider)


@pytest.mark.parametrize("mode", ["development", "production", "staging"])
def test_mock_is_rejected_outside_demo_and_test(mode: str) -> None:
    settings = Settings.from_env({"TRADEGRAPH_MODE": mode, "CHRONOS_PROVIDER": "mock"})

    with pytest.raises(ConfigurationError, match="demo or test"):
        create_provider(settings)


def test_invalid_provider_is_rejected_during_configuration() -> None:
    with pytest.raises(ConfigurationError, match="local.*mock"):
        Settings.from_env({"CHRONOS_PROVIDER": "automatic"})


def test_environment_overrides_local_settings() -> None:
    settings = Settings.from_env(
        {
            "CHRONOS_PROVIDER": "local",
            "CHRONOS_MODEL_ID": "/models/chronos-2",
            "CHRONOS_MODEL_REVISION": "revision-123",
            "CHRONOS_DEVICE": "cpu",
            "CHRONOS_LOCAL_FILES_ONLY": "true",
            "CHRONOS_BATCH_SIZE": "8",
            "CHRONOS_CONTEXT_LENGTH": "1024",
            "CHRONOS_MAX_CONCURRENCY": "2",
        }
    )

    assert settings.model_id == "/models/chronos-2"
    assert settings.model_revision == "revision-123"
    assert settings.local_files_only is True
    assert settings.batch_size == 8
    assert settings.context_length == 1024
    assert settings.max_concurrency == 2
