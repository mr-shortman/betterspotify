"""ffmpeg/ffprobe wrappers (SPEC §3.3): remux or transcode to a fast-start AAC m4a, probe audio
info, measure loudness and make square JPEG covers. ffmpeg only, no audio libraries."""

import json
import os
import subprocess
from dataclasses import dataclass
from pathlib import Path


class MediaError(Exception):
    """ffmpeg/ffprobe failed or returned unusable output; the message ends with the last stderr lines."""


@dataclass(frozen=True)
class AudioInfo:
    codec: str
    bitrate_kbps: int | None
    duration_s: int
    size_bytes: int


def _tail(text: str, count: int = 20) -> str:
    return "\n".join(text.splitlines()[-count:])


def _run(binary: str, args: list[str], timeout: float) -> subprocess.CompletedProcess[str]:
    try:
        proc = subprocess.run([binary, *args], capture_output=True, text=True, timeout=timeout)
    except FileNotFoundError as exc:
        raise MediaError(f"{binary} binary not found") from exc
    except subprocess.TimeoutExpired as exc:
        raise MediaError(f"{binary} timed out after {timeout:g} s") from exc
    if proc.returncode != 0:
        raise MediaError(f"{binary} exited with code {proc.returncode}\n{_tail(proc.stderr)}")
    return proc


def run_ffmpeg(args: list[str], timeout: float = 900) -> subprocess.CompletedProcess[str]:
    """Run ffmpeg with the standard flags; non-zero exit or timeout raises MediaError."""
    return _run("ffmpeg", ["-hide_banner", "-nostdin", "-y", *args], timeout)


def probe_audio(path: Path) -> AudioInfo:
    """Read codec, bitrate, duration and size of the first audio stream in `path`."""
    proc = _run(
        "ffprobe",
        [
            "-v",
            "error",
            "-select_streams",
            "a:0",
            "-show_entries",
            "stream=codec_name,bit_rate:format=duration,size",
            "-of",
            "json",
            str(path),
        ],
        60,
    )
    try:
        data = json.loads(proc.stdout)
    except json.JSONDecodeError as exc:
        raise MediaError(f"ffprobe returned no JSON for {path}") from exc
    streams = data.get("streams") or []
    if not streams:
        raise MediaError(f"ffprobe found no audio stream in {path}")
    stream = streams[0]
    codec = stream.get("codec_name")
    if not codec:
        raise MediaError(f"ffprobe did not report a codec for {path}")
    duration = data.get("format", {}).get("duration")
    if duration is None:
        raise MediaError(f"ffprobe did not report a duration for {path}")
    bit_rate = stream.get("bit_rate") or data.get("format", {}).get("bit_rate")
    size = data.get("format", {}).get("size")
    if size is None:
        size = path.stat().st_size
    return AudioInfo(
        codec=codec,
        bitrate_kbps=round(int(bit_rate) / 1000) if bit_rate else None,
        duration_s=round(float(duration)),
        size_bytes=int(size),
    )


def to_m4a(src: Path, dest: Path) -> None:
    """Make `dest` a fast-start AAC m4a of `src`: copy AAC sources, transcode everything else to
    160 kbit/s. The output goes to a `.part` file next to `dest` and is moved into place, so a
    failure never leaves a half file at the final path."""
    dest.parent.mkdir(parents=True, exist_ok=True)
    info = probe_audio(src)
    part = dest.with_name(dest.name + ".part")
    codec_args = ["-c:a", "copy"] if info.codec == "aac" else ["-c:a", "aac", "-b:a", "160k"]
    try:
        run_ffmpeg(
            [
                "-i",
                str(src),
                *codec_args,
                "-vn",
                "-map",
                "0:a:0",
                "-movflags",
                "+faststart",
                "-f",
                "mp4",
                str(part),
            ]
        )
    except MediaError:
        part.unlink(missing_ok=True)
        raise
    os.replace(part, dest)


def measure_loudness(path: Path) -> float:
    """Integrated loudness (EBU R128, `input_i`) of `path` in LUFS; pure silence is -70.0."""
    proc = run_ffmpeg(["-i", str(path), "-af", "loudnorm=I=-14:print_format=json", "-f", "null", "-"])
    stderr = proc.stderr
    start = stderr.rfind("{")
    end = stderr.rfind("}")
    if start < 0 or end <= start:
        raise MediaError(f"loudnorm did not print JSON for {path}\n{_tail(stderr)}")
    try:
        data = json.loads(stderr[start : end + 1])
    except json.JSONDecodeError as exc:
        raise MediaError(f"loudnorm JSON for {path} is malformed\n{_tail(stderr)}") from exc
    value = data.get("input_i")
    if value is None:
        raise MediaError(f"loudnorm output for {path} has no input_i\n{_tail(stderr)}")
    if value == "-inf":
        return -70.0
    try:
        return float(value)
    except ValueError as exc:
        raise MediaError(f"loudnorm input_i for {path} is not a number: {value}") from exc


def gain_for(lufs: float, target: float = -14.0) -> float:
    """Playback gain (dB) that brings a track at `lufs` to `target` (SPEC §3.3: -14 - loudness)."""
    return round(target - lufs, 2)


def square_jpeg(src: Path, dest: Path, size: int) -> None:
    """Center-crop `src` (jpg, webp or png) to a square and scale it to a `size`x`size` JPEG."""
    dest.parent.mkdir(parents=True, exist_ok=True)
    run_ffmpeg(
        [
            "-i",
            str(src),
            "-vf",
            f"crop='min(iw,ih)':'min(iw,ih)',scale={size}:{size}",
            "-frames:v",
            "1",
            "-q:v",
            "3",
            str(dest),
        ]
    )


def make_covers(src: Path, dest_600: Path, dest_120: Path) -> None:
    """Write the 600 px and 120 px cover JPEGs used by the worker and playlist covers."""
    square_jpeg(src, dest_600, 600)
    square_jpeg(src, dest_120, 120)
