"""Runtime configuration from environment variables."""

from functools import lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

# `openssl rand -hex 32` makes 64.
MIN_SECRET_LENGTH = 32


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    data_dir: Path = Path("./data")
    max_parallel_downloads: int = 2
    # Uploaded own files converted at the same time, besides the downloads.
    max_parallel_uploads: int = 2
    # Minimum seconds between two download starts, 0 = no pause (YouTube rate limit).
    download_pause_s: float = 10
    # Minimum seconds between two YouTube Music searches of the Spotify matcher, 0 = no pause.
    search_pause_s: float = 3
    public_url: str = "http://localhost:8000"
    # Addresses of the reverse proxy. Only its `X-Forwarded-For` counts: otherwise anybody could invent
    # an address per attempt and get around the limits for logins and guests. Default: private networks.
    trusted_proxies: str = "127.0.0.1,::1,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,fc00::/7"
    session_secret: str = "dev-insecure-change-me"
    frontend_dist: Path | None = None
    log_level: str = "INFO"
    # Background loops (worker, daily jobs). Tests switch them off.
    run_background_tasks: bool = True
    # The search by a description of the sound needs up to 2 GB of memory while somebody uses it.
    sound_search: bool = True
    spotify_playlist_query_hash: str = "19ff1327c29e99c208c86d7a9d8f1929cfdf3d3202a0ff4253c821f1901aa94d"
    spotify_artist_query_hash: str = "eafb1620d783ece118e72fbfede2b0064483e029d3c1aafafa1c2de0e25a89e7"

    @property
    def db_path(self) -> Path:
        return self.data_dir / "betterspotify.db"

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
    def backups_dir(self) -> Path:
        return self.data_dir / "backups"

    @property
    def cookies_path(self) -> Path:
        return self.data_dir / "cookies.txt"

    @property
    def secure_cookies(self) -> bool:
        return self.public_url.lower().startswith("https://")

    @property
    def secret_is_weak(self) -> bool:
        """Too short, or one of the example values (they are all shorter)."""
        return len(self.session_secret) < MIN_SECRET_LENGTH


@lru_cache
def get_settings() -> Settings:
    return Settings()
