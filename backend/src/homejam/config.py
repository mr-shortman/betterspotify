"""Runtime configuration from environment variables."""

import ipaddress
import os
import re
from functools import lru_cache
from pathlib import Path
from urllib.parse import urlsplit

from pydantic import Field, ValidationError, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

# `openssl rand -hex 32` makes 64.
MIN_SECRET_LENGTH = 32
LOCAL_HOSTS = frozenset({"localhost", "127.0.0.1", "::1"})


class ConfigError(RuntimeError):
    """A setting is missing or wrong; the message is meant for the person who runs the server."""


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore", hide_input_in_errors=True)

    data_dir: Path = Path("./data")
    max_parallel_downloads: int = 2
    # Uploaded own files converted at the same time, besides the downloads.
    max_parallel_uploads: int = 2
    # Operator-controlled local inputs. Never accept filesystem paths from a client.
    import_folder: Path | None = None
    import_user: str | None = None
    # The former way to name the owner, still valid.
    import_user_id: int | None = Field(default=None, gt=0)
    import_private: bool = True
    import_scan_seconds: int = Field(default=60, ge=5)
    # Leave space for the database and backups when taking in new files.
    min_free_space_mb: int = Field(default=512, ge=0)
    # Minimum seconds between two download starts on average, 0 = no pause (YouTube rate limit).
    download_pause_s: float = 7
    # Minimum seconds between two YouTube Music searches of the Spotify matcher, 0 = no pause.
    search_pause_s: float = 3
    public_url: str = "http://localhost:8000"
    require_https: bool = False
    # Docker supplies the address of the proxy on its own network.
    trusted_proxies: str = "127.0.0.1,::1"
    session_secret: str = Field(default="dev-insecure-change-me", repr=False)
    # In-place package installation is only for a writable installation outside Docker.
    ytdlp_updates: bool = False
    frontend_dist: Path | None = None
    log_level: str = "INFO"
    # Background loops (worker, daily jobs). Tests switch them off.
    run_background_tasks: bool = True
    # The search by a description of the sound needs up to 2 GB of memory while somebody uses it.
    sound_search: bool = True
    spotify_playlist_query_hash: str = "19ff1327c29e99c208c86d7a9d8f1929cfdf3d3202a0ff4253c821f1901aa94d"
    spotify_artist_query_hash: str = "eafb1620d783ece118e72fbfede2b0064483e029d3c1aafafa1c2de0e25a89e7"

    @field_validator("public_url")
    @classmethod
    def _public_origin(cls, value: str) -> str:
        # Also used to build links and the Host rule in Traefik. Accept one unambiguous origin.
        if not re.fullmatch(r"https?://(?:[a-zA-Z0-9.-]+|\[[a-fA-F0-9:]+\])(?::[0-9]{1,5})?/?", value):
            raise ValueError("PUBLIC_URL must be an HTTP(S) origin without a path, credentials or query")
        url = urlsplit(value)
        if not url.hostname or "" in url.hostname.split(".") or url.port == 0:
            raise ValueError("PUBLIC_URL needs a valid host and port")
        return value.rstrip("/").lower()

    @field_validator("trusted_proxies")
    @classmethod
    def _proxy_addresses(cls, value: str) -> str:
        if not value.strip():
            return ""
        networks = [ipaddress.ip_network(item.strip()) for item in value.split(",")]
        if any(network.prefixlen == 0 for network in networks):
            raise ValueError("TRUSTED_PROXIES cannot trust the entire internet")
        return ",".join(str(network) for network in networks)

    @property
    def db_path(self) -> Path:
        return self.data_dir / "homejam.db"

    @property
    def audio_dir(self) -> Path:
        return self.data_dir / "audio"

    @property
    def covers_dir(self) -> Path:
        return self.data_dir / "covers"

    @property
    def uploads_dir(self) -> Path:
        return self.data_dir / "uploads"

    @property
    def models_dir(self) -> Path:
        return self.data_dir / "models"

    @property
    def apps_dir(self) -> Path:
        """The Android app, see `api/apps.py`."""
        return self.data_dir / "apps"

    @property
    def backups_dir(self) -> Path:
        return self.data_dir / "backups"

    @property
    def cookies_path(self) -> Path:
        return self.data_dir / "cookies.txt"

    @property
    def secure_cookies(self) -> bool:
        return self.public_url.lower().startswith("https://")

    @property
    def only_local(self) -> bool:
        """Opened on the computer of the server itself, to try it out. Browsers trust it without HTTPS."""
        return urlsplit(self.public_url).hostname in LOCAL_HOSTS

    @property
    def secret_is_weak(self) -> bool:
        """Too short, or one of the example values (they are all shorter)."""
        return len(self.session_secret.strip()) < MIN_SECRET_LENGTH


def check_settings(settings: Settings) -> None:
    if settings.require_https and not settings.secure_cookies and not settings.only_local:
        raise ConfigError(
            f"PUBLIC_URL is {settings.public_url}, but has to be the https:// address that users open. "
            "Only http://localhost works without HTTPS"
        )
    if settings.secure_cookies and settings.secret_is_weak:
        raise ConfigError(
            f"SESSION_SECRET needs at least {MIN_SECRET_LENGTH} random characters, "
            "for example from `openssl rand -hex 32`"
        )


def check_data_dir(settings: Settings) -> None:
    """Docker creates a missing folder on the host as root. SQLite only says that it cannot open a file."""
    folder = settings.data_dir
    try:
        folder.mkdir(parents=True, exist_ok=True)
    except OSError as exc:
        raise ConfigError(f"The data folder {folder} cannot be created: {exc.strerror}") from exc
    for path, mode in ((folder, os.R_OK | os.W_OK | os.X_OK), (settings.db_path, os.R_OK | os.W_OK)):
        if path.exists() and not os.access(path, mode):
            uid, gid = os.getuid(), os.getgid()
            raise ConfigError(
                f"{path} belongs to user {path.stat().st_uid}, but the server runs as user {uid} "
                f"and has to write there. On the host: sudo chown -R {uid}:{gid} <data folder>"
            )


@lru_cache
def get_settings() -> Settings:
    try:
        return Settings()
    except ValidationError as exc:
        problems = [f"{'.'.join(map(str, e['loc'])).upper()}: {e['msg']}" for e in exc.errors()]
        raise ConfigError("; ".join(problems)) from None
