"""What every kind of output has in common."""

from __future__ import annotations

from abc import ABC, abstractmethod
from collections.abc import Callable
from dataclasses import dataclass
from enum import StrEnum

from homejam_bridge.audio import AudioServer


class OutputError(Exception):
    """The output did not do what it was told, or does not answer at the moment."""


class Status(StrEnum):
    LOADING = "loading"  # never reported: nothing can be heard yet
    PLAYING = "playing"
    PAUSED = "paused"
    ENDED = "ended"
    ERROR = "error"
    TAKEN_OVER = "taken_over"


# After these the track is over for the output; the server decides what comes next.
FINAL = frozenset({Status.ENDED, Status.ERROR, Status.TAKEN_OVER})


@dataclass(frozen=True)
class Snapshot:
    """`status` None: nothing is loaded, only the volume counts."""

    status: Status | None
    position_ms: int = 0
    duration_ms: int | None = None
    volume: float | None = None
    # `Media.secret` of the track it is about; None: the loaded one. Another one than before means that the
    # output went on to the track it was prepared for.
    secret: str | None = None


@dataclass(frozen=True)
class Media:
    """One loaded track with the addresses under which speakers find it."""

    audio: AudioServer
    secret: str
    track_id: int
    youtube_id: str
    title: str
    artist: str
    album: str | None
    duration_ms: int | None
    gain_db: float | None

    def m4a_url(self, speaker: str | None) -> str:
        return f"{self.audio.base_url(speaker)}/a/{self.secret}/{self.track_id}.m4a"

    def mp3_url(self, speaker: str, start_ms: int) -> str:
        return f"{self.audio.base_url(speaker)}/a/{self.secret}/{start_ms}/{self.track_id}.mp3"

    def cover_url(self, speaker: str) -> str:
        return f"{self.audio.base_url(speaker)}/c/{self.secret}/{self.youtube_id}.jpg"


class Output(ABC):
    """A speaker. All calls come one after the other from the task of its channel."""

    kind: str
    # Seconds between two calls of `poll` while a track is loaded.
    poll_interval = 1.0
    # It goes on to the prepared track by itself, and lets two tracks overlap.
    follows = False
    fades = False

    def __init__(self, external_id: str, name: str, model: str | None = None, is_group: bool = False) -> None:
        self.external_id = external_id
        self.name = name
        self.model = model
        self.is_group = is_group
        self.volume: float | None = None
        # Asks the channel to poll at once; set by the channel.
        self.wake: Callable[[], None] = lambda: None

    @abstractmethod
    async def load(self, media: Media, position_ms: int) -> None:
        """Replace whatever plays and start at the position."""

    async def prepare(self, media: Media | None, fade_ms: int) -> None:  # noqa: B027
        """What follows the loaded track by itself; None: nothing. Only called when `follows`."""

    @abstractmethod
    async def play(self) -> None: ...

    @abstractmethod
    async def pause(self) -> None: ...

    @abstractmethod
    async def seek(self, position_ms: int) -> None: ...

    @abstractmethod
    async def set_volume(self, volume: float) -> None: ...

    @abstractmethod
    async def stop(self) -> None: ...

    @abstractmethod
    async def poll(self) -> Snapshot: ...

    async def close(self) -> None:  # noqa: B027
        """The output disappears or the bridge ends."""

    def describe(self) -> dict[str, object]:
        return {
            "external_id": self.external_id,
            "kind": self.kind,
            "name": self.name[:200],
            "model": self.model[:200] if self.model else None,
            "is_group": self.is_group,
            "volume": self.volume,
            "follows": self.follows,
            "fades": self.fades,
        }
