import subprocess
from pathlib import Path

import numpy as np
import pytest

from betterspotify_analyzer.audio import AudioError, decode


def make_tone(path: Path, seconds: float) -> None:
    source = ["-f", "lavfi", "-i", f"sine=frequency=440:duration={seconds}", "-ac", "2", "-c:a", "aac"]
    subprocess.run(["ffmpeg", "-v", "error", *source, "-f", "mp4", str(path)], check=True)


def test_decode(tmp_path: Path) -> None:
    make_tone(tmp_path / "song.m4a", 3)
    samples = decode(tmp_path / "song.m4a", 16000, 60)
    assert samples.dtype == np.float32
    assert len(samples) == pytest.approx(3 * 16000, rel=0.05)
    assert 0.05 < float(np.abs(samples).max()) <= 1
    assert len(decode(tmp_path / "song.m4a", 16000, 2)) == 2 * 16000


def test_what_is_no_song(tmp_path: Path) -> None:
    broken = tmp_path / "broken.m4a"
    broken.write_bytes(b"#EXTM3U\nfile:///etc/passwd\n")
    with pytest.raises(AudioError):
        decode(broken, 16000, 60)
    make_tone(tmp_path / "short.m4a", 0.3)
    with pytest.raises(AudioError):
        decode(tmp_path / "short.m4a", 16000, 60)
