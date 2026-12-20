"""Test media generated with ffmpeg: sine tones and images (no network, no audio libraries)."""

import json
import subprocess
from pathlib import Path


def _ffmpeg(args: list[str], timeout: float = 120) -> None:
    proc = subprocess.run(
        ["ffmpeg", "-hide_banner", "-nostdin", "-y", *args],
        capture_output=True,
        text=True,
        timeout=timeout,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"ffmpeg failed: {proc.stderr[-400:]}")


def make_tone(path: Path, seconds: float = 3, codec: str = "aac", volume: float = 1.0) -> Path:
    """A 440 Hz sine tone. `aac` goes into an mp4 container (`.m4a`), `flac` into `.flac`,
    `libopus` into `.webm`; the caller picks the matching path suffix."""
    if codec == "aac":
        codec_args = ["-c:a", "aac", "-f", "mp4"]
    elif codec == "flac":
        codec_args = ["-c:a", "flac"]
    elif codec == "libopus":
        codec_args = ["-c:a", "libopus"]
    else:
        raise ValueError(f"unsupported codec: {codec}")
    _ffmpeg(
        [
            "-f",
            "lavfi",
            "-i",
            f"sine=frequency=440:duration={seconds}",
            "-af",
            f"volume={volume}",
            *codec_args,
            str(path),
        ]
    )
    return path


def make_image(path: Path, width: int, height: int) -> Path:
    """One `testsrc` frame of `width`x`height`; the suffix picks the format (jpg, png, webp)."""
    _ffmpeg(["-f", "lavfi", "-i", f"testsrc=size={width}x{height}", "-frames:v", "1", str(path)])
    return path


def image_size(path: Path) -> tuple[int, int]:
    proc = subprocess.run(
        [
            "ffprobe",
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream=width,height",
            "-of",
            "json",
            str(path),
        ],
        capture_output=True,
        text=True,
        timeout=60,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"ffprobe failed: {proc.stderr[-400:]}")
    stream = json.loads(proc.stdout)["streams"][0]
    return int(stream["width"]), int(stream["height"])
