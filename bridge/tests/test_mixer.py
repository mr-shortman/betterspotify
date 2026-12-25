"""The stream made of several tracks; a script takes the place of ffmpeg."""

import math
import sys
from array import array
from collections.abc import Awaitable, Callable
from itertools import pairwise
from pathlib import Path

import pytest

from homejam_bridge.outputs.mixer import (
    BYTES_PER_MS,
    CHUNK_BYTES,
    MAX_PADDING_MS,
    Mixer,
    Source,
    mix,
    remember,
    without_padding,
)
from tests.helpers import run, until

# `{level}-{ms}`: every sample is `level`. "broken" has no audio at all.
FAKE_FFMPEG = """#!{python}
import array, sys
name = sys.argv[sys.argv.index("-i") + 1]
if name == "broken":
    sys.exit(1)
level, length = map(int, name.split("-"))
left = length - (round(float(sys.argv[sys.argv.index("-ss") + 1]) * 1000) if "-ss" in sys.argv else 0)
sys.stdout.buffer.write(array.array("h", [level]).tobytes() * 96 * left)
"""


@pytest.fixture(autouse=True)
def ffmpeg(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    script = tmp_path / "ffmpeg"
    script.write_text(FAKE_FFMPEG.format(python=sys.executable))
    script.chmod(0o755)
    monkeypatch.setenv("PATH", str(tmp_path), prepend=":")


def source(name: str) -> Source:
    return Source(name, name)


async def levels(mixer: Mixer) -> list[int]:
    """The first sample of every millisecond that is left."""
    data = bytearray()
    while (chunk := await mixer.read()) is not None:
        assert len(chunk) == CHUNK_BYTES
        data += chunk
    return list(array("h", bytes(data)))[::96]


async def follow(mixer: Mixer, name: str, fade_ms: int) -> None:
    """The next track is decoded in time, as when the music plays at its normal speed."""
    await mixer.set_next(source(name), fade_ms)
    await until(lambda: mixer._current.ended)
    mixer._look_ahead()
    await until(lambda: mixer._outgoing is not None or (mixer._next_decoder or mixer._current).ready)


def mixer_test(first: str, test: Callable[[Mixer], Awaitable[None]], position_ms: int = 0) -> None:
    async def body() -> None:
        mixer = Mixer(source(first), position_ms)
        try:
            await test(mixer)
        finally:
            await mixer.close()

    run(body)


def test_tracks_follow_without_a_gap() -> None:
    async def test(mixer: Mixer) -> None:
        # 1010 ms are no whole number of pieces.
        await mixer.set_next(source("2000-500"), 0)
        assert await levels(mixer) == [1000] * 1010 + [2000] * 500 + [0] * 10
        assert not mixer.failed
        assert mixer.at(999) == ("1000-1010", 999)
        assert mixer.at(1100) == ("2000-500", 100)

    mixer_test("1000-1010", test)


def test_the_padding_of_aac_is_no_gap() -> None:
    async def test(mixer: Mixer) -> None:
        await follow(mixer, "2000-100", 0)
        # The end of the first one is quiet as a whole, but only so much can be padding.
        assert await levels(mixer) == [5] * (500 - MAX_PADDING_MS) + [2000] * 100 + [0] * 4

    mixer_test("5-500", test)
    samples = array("h", [900, -900, 0, 700, 3, -40, 0, 0])
    assert without_padding(samples.tobytes()) == 8
    assert without_padding(bytes(400)) == 0


def test_crossfade() -> None:
    async def test(mixer: Mixer) -> None:
        await follow(mixer, "8000-3000", 1000)
        heard = await levels(mixer)
        # The second begins 1 s before the end of the first.
        assert len(heard) == 2000 + 3000 - 1000
        assert heard[:1000] == [8000] * 1000
        assert heard[1500] == pytest.approx(8000 * math.sqrt(2), abs=20)
        assert heard[2000:] == [8000] * 2000
        assert max(abs(a - b) for a, b in pairwise(heard)) < 50
        assert mixer.at(1000) == ("8000-3000", 0)

    mixer_test("8000-2000", test)


def test_a_seek_shortly_before_the_end_shortens_the_crossfade() -> None:
    async def test(mixer: Mixer) -> None:
        await follow(mixer, "2000-5000", 3000)
        assert len(await levels(mixer)) == 5000

    async def without(mixer: Mixer) -> None:
        await follow(mixer, "2000-5000", 3000)
        assert await levels(mixer) == [1000] * 100 + [2000] * 5000

    mixer_test("1000-4000", test, position_ms=3000)
    mixer_test("1000-4000", without, position_ms=3900)


def test_what_follows_can_change() -> None:
    async def test(mixer: Mixer) -> None:
        await mixer.set_next(source("2000-500"), 0)
        await mixer.read()
        await mixer.set_next(source("3000-500"), 0)
        assert await levels(mixer) == [1000] * 480 + [3000] * 500

    async def nothing(mixer: Mixer) -> None:
        await mixer.set_next(source("2000-500"), 0)
        await mixer.read()
        await mixer.set_next(None, 0)
        assert await levels(mixer) == [1000] * 480

    mixer_test("1000-500", test)
    mixer_test("1000-500", nothing)


def test_broken_tracks() -> None:
    async def first(mixer: Mixer) -> None:
        await mixer.set_next(source("2000-500"), 0)
        assert await levels(mixer) == []
        assert mixer.failed
        assert mixer.at(0) == ("broken", 0)

    async def second(mixer: Mixer) -> None:
        await mixer.set_next(source("broken"), 1000)
        assert await levels(mixer) == [1000] * 2000
        assert mixer.failed
        assert mixer.at(mixer.read_ms) == ("broken", 0)

    mixer_test("broken", first)
    mixer_test("1000-2000", second)


def test_mix_does_not_overflow() -> None:
    loud = array("h", [32000] * 960).tobytes()
    assert max(array("h", mix(loud, loud, 0.5, 0.5))) == 32767
    quiet = array("h", [-32768] * 960).tobytes()
    assert min(array("h", mix(quiet, quiet, 0.5, 0.5))) == -32768
    assert len(loud) == 10 * BYTES_PER_MS


def test_the_heard_track_is_never_forgotten() -> None:
    known = {"heard": 0}
    for number in range(10):
        remember(known, str(number), number, "heard")
    assert list(known) == ["heard", "5", "6", "7", "8", "9"]
