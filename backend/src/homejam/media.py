"""ffmpeg/ffprobe wrappers: remux or transcode to a fast-start AAC m4a, probe audio
info, measure loudness and make square JPEG covers. ffmpeg only, no audio libraries."""

import json
import os
import secrets
import subprocess
from dataclasses import dataclass
from pathlib import Path

# Maximum size of one ffmpeg allocation, in bytes.
MAX_ALLOCATION = ("-max_alloc", "268435456")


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
        proc = subprocess.run(
            [binary, *MAX_ALLOCATION, *args],
            capture_output=True,
            text=True,
            errors="replace",
            timeout=timeout,
        )
    except FileNotFoundError as exc:
        raise MediaError(f"{binary} binary not found") from exc
    except subprocess.TimeoutExpired as exc:
        raise MediaError(f"{binary} timed out after {timeout:g} s") from exc
    if proc.returncode != 0:
        raise MediaError(f"{binary} exited with code {proc.returncode}\n{_tail(proc.stderr)}")
    return proc


# The server only opens files on its own disk; nothing inside them may make ffmpeg fetch another address.
_ONLY_FILES = ("-protocol_whitelist", "file", "-max_streams", "32")
# ffmpeg recognizes files by their content. Playlist formats (HLS, concat, …) would let an uploaded text file
# read other files of the server, so only real audio containers are opened.
UPLOAD_FORMATS = "mp3,flac,ogg,wav,w64,aiff,aac,mov,matroska,asf,ape,wv,mpc,mpc8,tta,dsf,caf"
# What yt-dlp may leave behind as well.
_SOURCE_FORMATS = f"{UPLOAD_FORMATS},mpegts,flv"
# A small picture file can unpack to gigabytes.
_MAX_PIXELS = ("-max_pixels", "50000000")
_AUDIO_INPUT = (*_ONLY_FILES, *_MAX_PIXELS, "-format_whitelist", _SOURCE_FORMATS)
IMAGE_INPUT = (*_ONLY_FILES, *_MAX_PIXELS, "-format_whitelist", "jpeg_pipe,png_pipe,webp_pipe,image2")
# Lyrics, comments, locations and other embedded metadata are not part of the stream.
_STRIP_METADATA = ("-map_metadata", "-1", "-map_metadata:s:a", "-1", "-map_chapters", "-1")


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
            *_AUDIO_INPUT,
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


@dataclass(frozen=True)
class UploadInfo:
    duration_s: int
    tags: dict[str, str]
    cover_stream: int | None


def probe_upload(path: Path) -> UploadInfo:
    """Duration, tags (lower-case names) and embedded cover of a file that a user uploaded."""
    proc = _run(
        "ffprobe",
        [
            "-v",
            "error",
            *_ONLY_FILES,
            *_MAX_PIXELS,
            "-format_whitelist",
            UPLOAD_FORMATS,
            "-show_entries",
            "stream=index,codec_type:stream_disposition=attached_pic:stream_tags:format=duration:format_tags",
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
    audio = next((stream for stream in streams if stream.get("codec_type") == "audio"), None)
    if audio is None:
        raise MediaError(f"ffprobe found no audio stream in {path}")
    container = data.get("format", {})
    try:
        duration = float(container.get("duration"))
    except (TypeError, ValueError) as exc:
        raise MediaError(f"ffprobe did not report a duration for {path}") from exc
    # Ogg files keep their tags at the stream, all others at the container.
    tags = {**audio.get("tags", {}), **container.get("tags", {})}
    cover = next(
        (stream["index"] for stream in streams if stream.get("disposition", {}).get("attached_pic")), None
    )
    return UploadInfo(
        duration_s=round(duration),
        tags={name.lower(): value for name, value in tags.items()},
        cover_stream=cover,
    )


def extract_cover(src: Path, stream: int, dest: Path) -> None:
    """Write the embedded cover of `src` to `dest` (.png)."""
    limits = [*_ONLY_FILES, *_MAX_PIXELS, "-format_whitelist", UPLOAD_FORMATS]
    run_ffmpeg(
        [*limits, "-i", str(src), "-map", f"0:{stream}", "-frames:v", "1", "-update", "1", str(dest)], 60
    )


def to_m4a(src: Path, dest: Path, bitrate_kbps: int = 160) -> None:
    """Make `dest` a fast-start AAC m4a of `src`: copy AAC sources, transcode everything else to
    `bitrate_kbps`, at most stereo and 48 kHz because iOS plays no more. The output goes
    to a `.part` file next to `dest` and is moved into place, so a failure never leaves a half file at the
    final path."""
    dest.parent.mkdir(parents=True, exist_ok=True)
    info = probe_audio(src)
    # A name of its own: two users may load the same source at the same time.
    part = dest.with_name(f"{dest.name}.{secrets.token_hex(4)}.part")
    codec_args = (
        ["-c:a", "copy"]
        if info.codec == "aac"
        else [
            "-c:a",
            "aac",
            "-b:a",
            f"{bitrate_kbps}k",
            "-af",
            "aformat=sample_rates=44100|48000:channel_layouts=stereo|mono",
        ]
    )
    try:
        run_ffmpeg(
            [
                *_AUDIO_INPUT,
                "-i",
                str(src),
                *codec_args,
                "-vn",
                "-map",
                "0:a:0",
                *_STRIP_METADATA,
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


def duration_ms(path: Path) -> int:
    proc = _run(
        "ffprobe",
        ["-v", "error", *_AUDIO_INPUT, "-show_entries", "format=duration", "-of", "csv=p=0", str(path)],
        60,
    )
    try:
        return round(float(proc.stdout) * 1000)
    except ValueError as exc:
        raise MediaError(f"ffprobe did not report a duration for {path}") from exc


def cut_audio(src: Path, dest: Path, start_ms: int, end_ms: int | None) -> None:
    """Make `dest` the part of the m4a `src` between the two times. The AAC packets are copied, so it does not
    sound worse; the times are exact to one packet (about 20 ms)."""
    if start_ms >= duration_ms(src):
        raise MediaError(f"The cut starts after the end of {src}")
    dest.parent.mkdir(parents=True, exist_ok=True)
    part = dest.with_name(f"{dest.name}.{secrets.token_hex(4)}.part")
    length = [] if end_ms is None else ["-t", f"{(end_ms - start_ms) / 1000:.3f}"]
    try:
        run_ffmpeg(
            [
                "-ss",
                f"{start_ms / 1000:.3f}",
                *length,
                *_AUDIO_INPUT,
                "-i",
                str(src),
                "-map",
                "0:a:0",
                *_STRIP_METADATA,
                "-c:a",
                "copy",
                "-avoid_negative_ts",
                "make_zero",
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
    proc = run_ffmpeg(
        [*_AUDIO_INPUT, "-i", str(path), "-af", "loudnorm=I=-14:print_format=json", "-f", "null", "-"]
    )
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
    """Playback gain (dB) that brings a track at `lufs` to `target` (-14 - loudness)."""
    return round(target - lufs, 2)


def square_jpeg(src: Path, dest: Path, size: int) -> None:
    """Center-crop `src` (jpg, webp or png) to a square and scale it to a `size`x`size` JPEG."""
    dest.parent.mkdir(parents=True, exist_ok=True)
    run_ffmpeg(
        [
            *IMAGE_INPUT,
            "-i",
            str(src),
            "-vf",
            f"crop='min(iw,ih)':'min(iw,ih)',scale={size}:{size}",
            "-frames:v",
            "1",
            "-q:v",
            "3",
            "-map_metadata",
            "-1",
            str(dest),
        ],
        timeout=60,
    )


def make_covers(src: Path, dest_600: Path, dest_120: Path) -> None:
    """Write the 600 px and 120 px cover JPEGs used by the worker and playlist covers."""
    square_jpeg(src, dest_600, 600)
    square_jpeg(src, dest_120, 120)
