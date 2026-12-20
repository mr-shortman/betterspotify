"""Tests for the ffmpeg wrappers in `betterspotify.media` (task 007, SPEC §3.3)."""

import subprocess
from pathlib import Path

import pytest

from betterspotify.media import (
    MediaError,
    gain_for,
    make_covers,
    measure_loudness,
    probe_audio,
    run_ffmpeg,
    to_m4a,
)
from tests.media_helpers import image_size, make_image, make_tone


def test_to_m4a_copies_an_aac_source(tmp_path: Path) -> None:
    src = make_tone(tmp_path / "src.m4a", seconds=3, codec="aac")
    dest = tmp_path / "out" / "track.m4a"
    to_m4a(src, dest)
    source_info = probe_audio(src)
    info = probe_audio(dest)
    assert info.codec == "aac"
    assert info.duration_s == 3
    assert source_info.bitrate_kbps is not None
    assert info.bitrate_kbps is not None
    assert abs(info.bitrate_kbps - source_info.bitrate_kbps) <= 5


def test_to_m4a_transcodes_flac_to_aac(tmp_path: Path) -> None:
    src = make_tone(tmp_path / "src.flac", seconds=3, codec="flac")
    dest = tmp_path / "out" / "track.m4a"
    to_m4a(src, dest)
    info = probe_audio(dest)
    assert info.codec == "aac"
    assert info.duration_s == 3
    assert info.bitrate_kbps is not None
    assert 120 <= info.bitrate_kbps <= 200


def test_to_m4a_output_is_fast_start(tmp_path: Path) -> None:
    src = make_tone(tmp_path / "src.m4a", codec="aac")
    dest = tmp_path / "track.m4a"
    to_m4a(src, dest)
    data = dest.read_bytes()[: 64 * 1024]
    assert data.find(b"moov") < data.find(b"mdat")


def test_to_m4a_leaves_no_part_file(tmp_path: Path) -> None:
    src = make_tone(tmp_path / "src.m4a", codec="aac")
    dest = tmp_path / "track.m4a"
    to_m4a(src, dest)
    assert dest.exists()
    assert not dest.with_name(dest.name + ".part").exists()


def test_to_m4a_failure_cleans_up(tmp_path: Path) -> None:
    src = tmp_path / "not-media.txt"
    src.write_text("this is not a media file\n")
    dest = tmp_path / "track.m4a"
    with pytest.raises(MediaError):
        to_m4a(src, dest)
    assert not dest.exists()
    assert not dest.with_name(dest.name + ".part").exists()


def test_measure_loudness_scales_with_volume(tmp_path: Path) -> None:
    quiet = make_tone(tmp_path / "quiet.flac", codec="flac", volume=1.0)
    loud = make_tone(tmp_path / "loud.flac", codec="flac", volume=4.0)
    quiet_lufs = measure_loudness(quiet)
    loud_lufs = measure_loudness(loud)
    assert -40 <= quiet_lufs <= 0
    assert -40 <= loud_lufs <= 0
    assert 10.5 <= loud_lufs - quiet_lufs <= 13.5


def test_measure_loudness_of_silence(tmp_path: Path) -> None:
    silent = tmp_path / "silence.flac"
    subprocess.run(
        [
            "ffmpeg",
            "-hide_banner",
            "-nostdin",
            "-y",
            "-f",
            "lavfi",
            "-i",
            "anullsrc=r=44100:cl=mono:d=2",
            "-c:a",
            "flac",
            str(silent),
        ],
        capture_output=True,
        text=True,
        timeout=60,
        check=True,
    )
    assert measure_loudness(silent) == -70.0


def test_gain_for() -> None:
    assert gain_for(-8.0) == -6.0
    assert gain_for(-20.5) == 6.5


def test_make_covers(tmp_path: Path) -> None:
    src = make_image(tmp_path / "src.png", 1280, 720)
    dest_600 = tmp_path / "covers" / "track_600.jpg"
    dest_120 = tmp_path / "covers" / "track_120.jpg"
    make_covers(src, dest_600, dest_120)
    assert image_size(dest_600) == (600, 600)
    assert image_size(dest_120) == (120, 120)


def test_probe_audio_missing_file(tmp_path: Path) -> None:
    with pytest.raises(MediaError):
        probe_audio(tmp_path / "missing.m4a")


def test_run_ffmpeg_missing_binary(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("PATH", "")
    with pytest.raises(MediaError):
        run_ffmpeg(["-version"])
