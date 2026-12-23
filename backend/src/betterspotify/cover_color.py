"""Color of a cover: the hue the apps tint themselves with while its track plays. It is measured
once on the server, so the web, Android and desktop apps always agree. ffmpeg decodes, no image library."""

import logging
import math
import subprocess
from dataclasses import dataclass
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.orm import Session, sessionmaker

from betterspotify import paths
from betterspotify.config import Settings
from betterspotify.media import IMAGE_INPUT, MAX_ALLOCATION, MediaError
from betterspotify.models import Track

logger = logging.getLogger(__name__)

_EDGE = 48
_BIN_DEGREES = 10
_BINS = 360 // _BIN_DEGREES
# Pixels below this OKLab chroma are gray, dark or white noise without a color of their own.
_MIN_CHROMA = 0.03
# Mean chroma of the winning hue over the whole picture: below the first value the cover counts as gray, from
# the second one on it is fully colored.
_GRAY = 0.004
_COLORFUL = 0.02


@dataclass(frozen=True)
class CoverColor:
    """OKLCH hue in degrees (0-359) and how colorful the cover is, from 0 (gray) to 1."""

    hue: int
    saturation: float


def _linear(value: int) -> float:
    channel = value / 255
    return channel / 12.92 if channel <= 0.04045 else ((channel + 0.055) / 1.055) ** 2.4


_LINEAR = [_linear(value) for value in range(256)]


def _oklab_ab(red: int, green: int, blue: int) -> tuple[float, float]:
    """The two color axes of OKLab; the lightness is not needed."""
    r, g, b = _LINEAR[red], _LINEAR[green], _LINEAR[blue]
    long = math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
    medium = math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
    short = math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
    return (
        1.9779984951 * long - 2.4285922050 * medium + 0.4505937099 * short,
        0.0259040371 * long + 0.7827717662 * medium - 0.8086757660 * short,
    )


def dominant_color(pixels: bytes) -> CoverColor:
    """The most present hue of RGB24 `pixels`; strong colors count more than pale ones."""
    weights = [0.0] * _BINS
    sums = [(0.0, 0.0)] * _BINS
    for offset in range(0, len(pixels) - 2, 3):
        a, b = _oklab_ab(pixels[offset], pixels[offset + 1], pixels[offset + 2])
        chroma = math.hypot(a, b)
        if chroma < _MIN_CHROMA:
            continue
        index = int(math.degrees(math.atan2(b, a)) % 360 // _BIN_DEGREES) % _BINS
        weight = chroma**1.5
        weights[index] += weight
        sums[index] = (sums[index][0] + a, sums[index][1] + b)
    # A hue often lies on the border of two bins, so the neighbors count as well.
    best = max(range(_BINS), key=lambda i: weights[i] + 0.6 * (weights[i - 1] + weights[(i + 1) % _BINS]))
    near = [sums[(best + step) % _BINS] for step in (-1, 0, 1)]
    a_sum, b_sum = sum(a for a, _ in near), sum(b for _, b in near)
    strength = math.hypot(a_sum, b_sum) / max(1, len(pixels) // 3)
    return CoverColor(
        hue=round(math.degrees(math.atan2(b_sum, a_sum))) % 360,
        saturation=round(min(1.0, max(0.0, (strength - _GRAY) / (_COLORFUL - _GRAY))), 2),
    )


def measure_cover(path: Path) -> CoverColor:
    """Decode the cover at `path` in a small size and find its color; raises MediaError."""
    command = [
        "ffmpeg",
        "-hide_banner",
        "-nostdin",
        "-v",
        "error",
        *MAX_ALLOCATION,
        *IMAGE_INPUT,
        "-i",
        str(path),
    ]
    command += ["-vf", f"scale={_EDGE}:{_EDGE}", "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]
    try:
        proc = subprocess.run(command, capture_output=True, timeout=60)
    except (FileNotFoundError, subprocess.TimeoutExpired) as exc:
        raise MediaError(f"ffmpeg could not read {path}") from exc
    if proc.returncode != 0 or len(proc.stdout) != _EDGE * _EDGE * 3:
        raise MediaError(f"ffmpeg could not read {path}")
    return dominant_color(proc.stdout)


def set_cover_color(settings: Settings, track: Track) -> None:
    """Measure the cover of `track`, if it has one; a failure is only logged."""
    track.cover_hue = None
    track.cover_saturation = None
    if not track.has_cover:
        return
    try:
        color = measure_cover(paths.absolute(settings, paths.cover_rel_path(track.youtube_id, 120)))
    except MediaError:
        logger.warning("No color for the cover of %s", track.youtube_id, exc_info=True)
        return
    track.cover_hue = color.hue
    track.cover_saturation = color.saturation


def fill_missing_colors(session_factory: sessionmaker[Session], settings: Settings) -> int:
    """Measure all covers without a color: those from before migration 0011. Returns how many got one."""
    with session_factory() as db:
        ids = list(db.scalars(select(Track.id).where(Track.has_cover.is_(True), Track.cover_hue.is_(None))))
    filled = 0
    for track_id in ids:
        with session_factory() as db:
            track = db.get(Track, track_id)
            if track is None:
                continue
            set_cover_color(settings, track)
            filled += track.cover_hue is not None
            db.commit()
    return filled
