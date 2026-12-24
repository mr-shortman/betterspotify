"""File locations below DATA_DIR. The database stores paths relative to DATA_DIR."""

import re
import shutil
from pathlib import Path

from homejam.config import Settings

COVER_SIZES = (600, 120)
_MEDIA_ID = re.compile(r"[A-Za-z0-9_-]{1,128}")


def _check_id(value: str) -> None:
    # Includes numeric SoundCloud ids and hashes of uploads and cuts.
    if not _MEDIA_ID.fullmatch(value):
        raise ValueError("Invalid media id")


def audio_rel_path(youtube_id: str) -> str:
    _check_id(youtube_id)
    return f"audio/{youtube_id[:2]}/{youtube_id}.m4a"


def original_rel_path(source_id: str) -> str:
    """The unmodified input, including potentially private tags. Never served directly."""
    _check_id(source_id)
    return f"audio/{source_id[:2]}/{source_id}.original"


def flac_rel_path(audio_id: str) -> str:
    _check_id(audio_id)
    return f"audio/{audio_id[:2]}/{audio_id}.flac"


def cover_rel_path(youtube_id: str, size: int) -> str:
    _check_id(youtube_id)
    if size not in COVER_SIZES:
        raise ValueError(f"unsupported cover size {size}")
    return f"covers/{youtube_id}_{size}.jpg"


def playlist_cover_rel_path(playlist_id: int) -> str:
    return f"covers/playlist_{playlist_id}.jpg"


def upload_rel_path(source_id: str) -> str:
    """The original of an own music file until it is processed."""
    _check_id(source_id)
    return f"uploads/{source_id}"


def absolute(settings: Settings, rel_path: str) -> Path:
    """Only media files belong here. The same volume holds cookies, the database and backups."""
    relative = Path(rel_path)
    if len(relative.parts) < 2 or relative.parts[0] not in {"audio", "covers", "uploads"}:
        raise ValueError("Invalid media path")
    target = settings.data_dir / relative
    if ".." in relative.parts or target.resolve() != settings.data_dir.resolve() / relative:
        raise ValueError("Invalid media path")
    return target


def has_space(settings: Settings, incoming: int = 0) -> bool:
    return shutil.disk_usage(settings.data_dir).free >= settings.min_free_space_mb * 1024**2 + incoming


def tmp_dir(settings: Settings) -> Path:
    return settings.data_dir / "tmp"
