"""Audio CDs in a server drive. cdparanoia verifies reads and aborts on a skipped sector."""

import base64
import hashlib
import os
import re
import subprocess
import threading
import time
import wave
from dataclasses import dataclass
from pathlib import Path

from homejam import media

# cdparanoia -Q reports length and start in CD sectors, followed by bracketed MSF timestamps.
_TRACK = re.compile(r"^\s*(\d+)\.\s+(\d+)\s+\[[^]]+\]\s+(\d+)\s+\[", re.MULTILINE)


@dataclass(frozen=True)
class Disc:
    id: str
    sectors: list[int]


def parse_toc(text: str) -> Disc | None:
    entries = [(int(n), int(length), int(start)) for n, length, start in _TRACK.findall(text)]
    if not entries:
        return None
    if len(entries) > 99 or any(n != i or length <= 0 for i, (n, length, _) in enumerate(entries, 1)):
        raise ValueError("Unsupported CD table of contents")
    # MusicBrainz Disc ID Calculation: 150 sectors of lead-in, 99 offsets padded with zeroes.
    starts = [start + 150 for _, _, start in entries]
    leadout = starts[-1] + entries[-1][1]
    toc = f"01{len(entries):02X}{leadout:08X}" + "".join(f"{start:08X}" for start in starts)
    toc += "00000000" * (99 - len(entries))
    digest = hashlib.sha1(toc.encode("ascii"), usedforsecurity=False).digest()
    disc_id = base64.b64encode(digest, altchars=b"._").decode("ascii").replace("=", "-")
    return Disc(disc_id, [length for _, length, _ in entries])


def query(device: Path) -> Disc | None:
    result = subprocess.run(
        ["cdparanoia", "-d", str(device), "-Q"],
        capture_output=True,
        timeout=30,
        env={**os.environ, "LC_ALL": "C"},
    )
    if result.returncode:
        if result.returncode < 0 or b"permission denied" in result.stderr.lower():
            raise OSError("CD drive access failed")
        # An empty drive is normal.
        return None
    return parse_toc((result.stderr + result.stdout).decode("ascii", "replace"))


def read_track(
    device: Path,
    folder: Path,
    number: int,
    sectors: int,
    tags: dict[str, str],
    stop: threading.Event,
) -> Path:
    wav = folder / "disc.wav"
    dest = folder / f"{number:02d}.flac"
    with subprocess.Popen(
        ["cdparanoia", "-q", "-X", "-d", str(device), str(number), str(wav)],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    ) as process:
        deadline = time.monotonic() + 1800
        while process.poll() is None:
            if stop.wait(0.5) or time.monotonic() >= deadline:
                process.kill()
                raise OSError("CD read interrupted")
        if process.returncode:
            raise OSError("CD read failed")
    with wave.open(str(wav)) as audio:
        if (audio.getnchannels(), audio.getframerate(), audio.getsampwidth()) != (2, 44100, 2):
            raise OSError("Unexpected CD format")
        if audio.getnframes() != sectors * 588:
            raise OSError("Incomplete CD track")
    metadata = [arg for key, value in tags.items() for arg in ("-metadata", f"{key}={value}")]
    media.run_ffmpeg(
        [
            "-protocol_whitelist",
            "file",
            "-f",
            "wav",
            "-xerror",
            "-i",
            str(wav),
            "-c:a",
            "flac",
            *metadata,
            "-metadata",
            f"track={number}",
            str(dest),
        ]
    )
    return dest
