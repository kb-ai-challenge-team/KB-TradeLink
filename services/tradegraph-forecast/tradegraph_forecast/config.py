from __future__ import annotations

import os
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path

DEFAULT_MODEL_ID = "amazon/chronos-2"
DEFAULT_MODEL_REVISION = "29ec3766d36d6f73f0696f85560a422f50e8498c"


class ConfigurationError(ValueError):
    """Raised when service configuration is invalid."""


def _parse_bool(value: str, *, key: str) -> bool:
    normalized = value.strip().lower()
    if normalized in {"1", "true", "yes", "on"}:
        return True
    if normalized in {"0", "false", "no", "off"}:
        return False
    raise ConfigurationError(f"{key} must be a boolean value")


def _parse_int(
    value: str,
    *,
    key: str,
    minimum: int,
    maximum: int,
) -> int:
    try:
        parsed = int(value)
    except ValueError as exc:
        raise ConfigurationError(f"{key} must be an integer") from exc
    if not minimum <= parsed <= maximum:
        raise ConfigurationError(f"{key} must be between {minimum} and {maximum}")
    return parsed


@dataclass(frozen=True, slots=True)
class Settings:
    tradegraph_mode: str = "development"
    chronos_provider: str = "local"
    model_id: str = DEFAULT_MODEL_ID
    model_revision: str = DEFAULT_MODEL_REVISION
    device: str = "cpu"
    cache_dir: Path | None = None
    local_files_only: bool = False
    batch_size: int = 16
    context_length: int = 2048
    max_concurrency: int = 1

    @classmethod
    def from_env(cls, env: Mapping[str, str] | None = None) -> Settings:
        source = os.environ if env is None else env

        provider = source.get("CHRONOS_PROVIDER", "local").strip().lower()
        if provider not in {"local", "mock"}:
            raise ConfigurationError("CHRONOS_PROVIDER must be 'local' or 'mock'")

        mode = source.get("TRADEGRAPH_MODE", "development").strip().lower()
        if not mode:
            raise ConfigurationError("TRADEGRAPH_MODE must not be empty")

        model_id = source.get("CHRONOS_MODEL_ID", DEFAULT_MODEL_ID).strip()
        if not model_id:
            raise ConfigurationError("CHRONOS_MODEL_ID must not be empty")

        model_revision = source.get(
            "CHRONOS_MODEL_REVISION", DEFAULT_MODEL_REVISION
        ).strip()
        if not model_revision:
            raise ConfigurationError("CHRONOS_MODEL_REVISION must not be empty")

        device = source.get("CHRONOS_DEVICE", "cpu").strip().lower()
        if device not in {"cpu", "cuda", "mps"}:
            raise ConfigurationError("CHRONOS_DEVICE must be cpu, cuda, or mps")

        cache_dir_value = source.get("CHRONOS_CACHE_DIR", "").strip()
        cache_dir = Path(cache_dir_value).expanduser() if cache_dir_value else None

        return cls(
            tradegraph_mode=mode,
            chronos_provider=provider,
            model_id=model_id,
            model_revision=model_revision,
            device=device,
            cache_dir=cache_dir,
            local_files_only=_parse_bool(
                source.get("CHRONOS_LOCAL_FILES_ONLY", "false"),
                key="CHRONOS_LOCAL_FILES_ONLY",
            ),
            batch_size=_parse_int(
                source.get("CHRONOS_BATCH_SIZE", "16"),
                key="CHRONOS_BATCH_SIZE",
                minimum=1,
                maximum=1024,
            ),
            context_length=_parse_int(
                source.get("CHRONOS_CONTEXT_LENGTH", "2048"),
                key="CHRONOS_CONTEXT_LENGTH",
                minimum=16,
                maximum=8192,
            ),
            max_concurrency=_parse_int(
                source.get("CHRONOS_MAX_CONCURRENCY", "1"),
                key="CHRONOS_MAX_CONCURRENCY",
                minimum=1,
                maximum=32,
            ),
        )
