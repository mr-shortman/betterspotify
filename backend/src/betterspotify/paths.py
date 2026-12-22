"""File locations below DATA_DIR (SPEC section 4). The database stores paths relative to DATA_DIR."""

from pathlib import Path

from betterspotify.config import Settings

COVER_SIZES = (600, 120)


def audio_rel_path(youtube_id: str) -> str:
    return f"audio/{youtube_id[:2]}/{youtube_id}.m4a"


def cover_rel_path(youtube_id: str, size: int) -> str:
    if size not in COVER_SIZES:
        raise ValueError(f"unsupported cover size {size}")
    return f"covers/{youtube_id}_{size}.jpg"


def playlist_cover_rel_path(playlist_id: int) -> str:
    return f"covers/playlist_{playlist_id}.jpg"


def upload_rel_path(source_id: str) -> str:
    """The original of an own music file until it is processed (SPEC §3.10)."""
    return f"uploads/{source_id}"


def absolute(settings: Settings, rel_path: str) -> Path:
    return settings.data_dir / rel_path


def tmp_dir(settings: Settings) -> Path:
    return settings.data_dir / "tmp"
