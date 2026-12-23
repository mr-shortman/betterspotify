"""Songs as numbers."""

import subprocess
from pathlib import Path

import numpy as np
import numpy.typing as npt

Samples = npt.NDArray[np.float32]


class AudioError(Exception):
    """The file cannot be read."""


def decode(path: Path, rate: int, max_s: int) -> Samples:
    """One channel with values from -1 to 1. Only audio containers: a playlist could name other files."""
    command = ["ffmpeg", "-nostdin", "-v", "error", "-f", "mov", "-i", str(path), "-t", str(max_s)]
    command += ["-vn", "-ac", "1", "-ar", str(rate), "-f", "f32le", "-"]
    done = subprocess.run(command, capture_output=True, check=False)
    samples = np.frombuffer(done.stdout[: len(done.stdout) // 4 * 4], np.float32).copy()
    if done.returncode != 0 or len(samples) < rate:
        raise AudioError(done.stderr.decode(errors="replace").strip()[-300:] or "shorter than a second")
    return samples
