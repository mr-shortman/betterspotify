"""Configuration from environment variables (SPEC §5.3)."""

import os
import socket
from collections.abc import Mapping
from dataclasses import dataclass

# The control port, not the one for the speakers (1704).
SNAPSERVER_PORT = 1705


class ConfigError(Exception):
    """A setting is missing or wrong; the message is meant for the person who runs the bridge."""


@dataclass(frozen=True)
class Config:
    server_url: str
    token: str
    local_output: str | None = None
    local_name: str = "Bridge"
    http_port: int = 8010
    lan_ip: str | None = None
    snapserver: tuple[str, int] | None = None
    log_level: str = "INFO"


def _snapserver(value: str) -> tuple[str, int] | None:
    if not value:
        return None
    host, _, port = value.removeprefix("tcp://").partition(":")
    port = port or str(SNAPSERVER_PORT)
    if not host or not port.isdecimal() or not 0 < int(port) < 65536:
        raise ConfigError(f"SNAPSERVER is not host or host:port: {value}")
    return host, int(port)


def load_config(env: Mapping[str, str] = os.environ) -> Config:
    server_url = env.get("SERVER_URL", "").strip().rstrip("/")
    if not server_url.startswith(("http://", "https://")):
        raise ConfigError("SERVER_URL is required, for example https://music.example.ts.net")
    token = env.get("BRIDGE_TOKEN", "").strip()
    if not token:
        raise ConfigError("BRIDGE_TOKEN is required; the settings page of betterspotify shows it once")
    port = env.get("HTTP_PORT", "").strip() or "8010"
    if not port.isdecimal() or not 0 < int(port) < 65536:
        raise ConfigError(f"HTTP_PORT is not a port: {port}")
    return Config(
        server_url=server_url,
        token=token,
        local_output=env.get("LOCAL_OUTPUT", "").strip() or None,
        local_name=env.get("LOCAL_NAME", "").strip() or socket.gethostname(),
        http_port=int(port),
        lan_ip=env.get("LAN_IP", "").strip() or None,
        snapserver=_snapserver(env.get("SNAPSERVER", "").strip()),
        log_level=env.get("LOG_LEVEL", "").strip().upper() or "INFO",
    )
