"""Runtime configuration from environment variables (SPEC section 8)."""

from functools import lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    data_dir: Path = Path("./data")
    max_parallel_downloads: int = 2
    # Minimum seconds between two download starts, 0 = no pause (YouTube rate limit, SPEC §3.3).
    download_pause_s: float = 10
    public_url: str = "http://localhost:8000"
    session_secret: str = "dev-insecure-change-me"
    frontend_dist: Path | None = None
    log_level: str = "INFO"
    # Background loops (worker, daily jobs). Tests switch them off.
    run_background_tasks: bool = True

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
    def backups_dir(self) -> Path:
        return self.data_dir / "backups"

    @property
    def cookies_path(self) -> Path:
        return self.data_dir / "cookies.txt"

    @property
    def secure_cookies(self) -> bool:
        return self.public_url.startswith("https://")


@lru_cache
def get_settings() -> Settings:
    return Settings()
