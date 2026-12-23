"""Configuration from environment variables."""

import os
from collections.abc import Mapping
from dataclasses import dataclass


class ConfigError(Exception):
    """A setting is missing or wrong; the message is meant for the person who runs the analyzer."""


@dataclass(frozen=True)
class Config:
    server_url: str
    token: str
    # "cuda" only when it is asked for: the graphics card may belong to other programs.
    device: str = "cpu"
    threads: int = 4
    descriptions: bool = False
    log_level: str = "INFO"


def _switch(name: str, value: str, default: bool) -> bool:
    if value not in ("", "on", "off"):
        raise ConfigError(f"{name} is not on or off: {value}")
    return value == "on" if value else default


def load_config(env: Mapping[str, str] = os.environ) -> Config:
    server_url = env.get("SERVER_URL", "").strip().rstrip("/")
    if not server_url.startswith(("http://", "https://")):
        raise ConfigError("SERVER_URL is required, for example https://music.example.com")
    token = env.get("ANALYZER_TOKEN", "").strip()
    if not token:
        raise ConfigError("ANALYZER_TOKEN is required; the settings page of betterspotify shows it once")
    device = env.get("DEVICE", "").strip().lower() or "cpu"
    if device not in ("cpu", "cuda"):
        raise ConfigError(f"DEVICE is not cpu or cuda: {device}")
    threads = env.get("THREADS", "").strip() or "4"
    if not threads.isdecimal() or not 0 < int(threads) <= 256:
        raise ConfigError(f"THREADS is not a number of threads: {threads}")
    descriptions = _switch("DESCRIPTIONS", env.get("DESCRIPTIONS", "").strip().lower(), device == "cuda")
    if descriptions and device == "cpu":
        raise ConfigError("DESCRIPTIONS needs DEVICE=cuda: without a graphics card one song takes minutes")
    return Config(
        server_url=server_url,
        token=token,
        device=device,
        threads=int(threads),
        descriptions=descriptions,
        log_level=env.get("LOG_LEVEL", "").strip().upper() or "INFO",
    )
