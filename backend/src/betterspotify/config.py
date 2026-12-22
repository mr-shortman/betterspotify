"""Runtime configuration from environment variables (SPEC section 8)."""

from functools import lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    data_dir: Path = Path("./data")
    max_parallel_downloads: int = 2
    # Uploaded own files converted at the same time, besides the downloads (SPEC §3.10).
    max_parallel_uploads: int = 2
    # Minimum seconds between two download starts, 0 = no pause (YouTube rate limit, SPEC §3.3).
    download_pause_s: float = 10
    # Minimum seconds between two YouTube Music searches of the Spotify matcher, 0 = no pause (SPEC §3.6).
    search_pause_s: float = 3
    public_url: str = "http://localhost:8000"
    session_secret: str = "dev-insecure-change-me"
    frontend_dist: Path | None = None
    log_level: str = "INFO"
    # Background loops (worker, daily jobs). Tests switch them off.
    run_background_tasks: bool = True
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
