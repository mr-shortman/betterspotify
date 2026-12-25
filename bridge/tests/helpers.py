"""Shared fakes: an output without a speaker and a server without a network."""

import asyncio
from collections.abc import Awaitable, Callable
from typing import Any

from homejam_bridge.audio import AudioServer
from homejam_bridge.outputs.base import Media, Output, Snapshot, Status


class FakeOutput(Output):
    kind = "sonos"
    poll_interval = 0.01

    def __init__(self, external_id: str = "kitchen", name: str = "Kitchen") -> None:
        super().__init__(external_id, name)
        self.calls: list[Any] = []
        self.media: Media | None = None
        self.following: Media | None = None
        self.snapshot = Snapshot(None, volume=0.5)
        self.fail: Exception | None = None

    def _called(self, *call: Any) -> None:
        self.calls.append(call if len(call) > 1 else call[0])
        if self.fail is not None:
            raise self.fail

    async def load(self, media: Media, position_ms: int) -> None:
        self.media = media
        self._called("load", media.track_id, position_ms)
        self.snapshot = Snapshot(Status.PLAYING, position_ms, 200_000, 0.5)

    async def prepare(self, media: Media | None, fade_ms: int) -> None:
        self.following = media
        self._called("prepare", media.track_id if media is not None else None, fade_ms)

    async def play(self) -> None:
        self._called("play")

    async def pause(self) -> None:
        self._called("pause")

    async def seek(self, position_ms: int) -> None:
        self._called("seek", position_ms)

    async def set_volume(self, volume: float) -> None:
        self._called("volume", volume)

    async def stop(self) -> None:
        self._called("stop")
        self.snapshot = Snapshot(None, volume=0.5)

    async def poll(self) -> Snapshot:
        return self.snapshot


class FakeClock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


def media(audio: AudioServer, **values: Any) -> Media:
    data: dict[str, Any] = {
        "track_id": 5,
        "youtube_id": "abcdefghijk",
        "title": "Rock & Roll",
        "artist": "Ärzte <live>",
        "album": "Best",
        "duration_ms": 200_000,
        "gain_db": None,
    } | values
    return Media(audio=audio, secret=audio.publish(data["track_id"], data["youtube_id"]), **data)


def load_command(play_id: str = "p1", track_id: int = 5, position_ms: int = 0) -> dict[str, Any]:
    return {
        "external_id": "kitchen",
        "action": "load",
        "play_id": play_id,
        "position_ms": position_ms,
        "track": {
            "id": track_id,
            "youtube_id": "abcdefghijk",
            "title": "Song",
            "artist": "Artist",
            "album": None,
            "duration_ms": 200_000,
            "gain_db": None,
        },
    }


def run(test: Callable[[], Awaitable[None]]) -> None:
    async def limited() -> None:
        await asyncio.wait_for(test(), 10)

    asyncio.run(limited())


async def until(condition: Callable[[], bool]) -> None:
    for _ in range(500):
        if condition():
            return
        await asyncio.sleep(0.01)
    raise AssertionError("the condition did not become true")
