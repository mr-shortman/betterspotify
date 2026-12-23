from pathlib import Path

import pytest

from betterspotify.config import Settings
from betterspotify.paths import (
    absolute,
    audio_rel_path,
    cover_rel_path,
    playlist_cover_rel_path,
    upload_rel_path,
)


def test_paths() -> None:
    assert audio_rel_path("dQw4w9WgXcQ") == "audio/dQ/dQw4w9WgXcQ.m4a"
    assert cover_rel_path("dQw4w9WgXcQ", 120) == "covers/dQw4w9WgXcQ_120.jpg"
    assert playlist_cover_rel_path(7) == "covers/playlist_7.jpg"
    with pytest.raises(ValueError):
        cover_rel_path("dQw4w9WgXcQ", 300)


@pytest.mark.parametrize("name", ["", "a/b", ".", "..", "a" * 129])
def test_media_ids_are_single_names(name: str) -> None:
    with pytest.raises(ValueError):
        audio_rel_path(name)
    with pytest.raises(ValueError):
        cover_rel_path(name, 600)
    with pytest.raises(ValueError):
        upload_rel_path(name)


def test_only_regular_media_paths(settings: Settings, tmp_path: Path) -> None:
    settings.audio_dir.mkdir(parents=True, exist_ok=True)
    (settings.audio_dir / "link").symlink_to(tmp_path, target_is_directory=True)
    assert absolute(settings, "audio/ab/abc.m4a") == settings.audio_dir / "ab/abc.m4a"
    for path in ("betterspotify.db", "backups/a.db", "audio/../cookies.txt", "/audio/file", "audio/link/a"):
        with pytest.raises(ValueError):
            absolute(settings, path)
