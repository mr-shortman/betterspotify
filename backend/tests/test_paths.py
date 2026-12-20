import pytest

from betterspotify.paths import audio_rel_path, cover_rel_path, playlist_cover_rel_path


def test_paths() -> None:
    assert audio_rel_path("dQw4w9WgXcQ") == "audio/dQ/dQw4w9WgXcQ.m4a"
    assert cover_rel_path("dQw4w9WgXcQ", 120) == "covers/dQw4w9WgXcQ_120.jpg"
    assert playlist_cover_rel_path(7) == "covers/playlist_7.jpg"
    with pytest.raises(ValueError):
        cover_rel_path("dQw4w9WgXcQ", 300)
