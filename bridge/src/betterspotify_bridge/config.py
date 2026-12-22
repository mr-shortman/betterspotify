"""Configuration from environment variables (SPEC §5.3)."""

import os
import socket
from collections.abc import Mapping
from dataclasses import dataclass

# The control port, not the one for the speakers (1704).
SNAPSERVER_PORT = 1705
# The default of `buffer` in snapserver.conf.
SNAPSERVER_BUFFER_MS = 1000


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
    snapserver_buffer_ms: int = SNAPSERVER_BUFFER_MS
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
    buffer_ms = env.get("SNAPSERVER_BUFFER", "").strip() or str(SNAPSERVER_BUFFER_MS)
    if not buffer_ms.isdecimal():
        raise ConfigError(f"SNAPSERVER_BUFFER is not a number of milliseconds: {buffer_ms}")
    return Config(
        server_url=server_url,
        token=token,
        local_output=env.get("LOCAL_OUTPUT", "").strip() or None,
        local_name=env.get("LOCAL_NAME", "").strip() or socket.gethostname(),
        http_port=int(port),
        lan_ip=env.get("LAN_IP", "").strip() or None,
        snapserver=_snapserver(env.get("SNAPSERVER", "").strip()),
        snapserver_buffer_ms=int(buffer_ms),
        log_level=env.get("LOG_LEVEL", "").strip().upper() or "INFO",
    )
