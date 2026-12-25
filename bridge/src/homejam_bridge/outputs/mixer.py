"""One continuous stream of raw audio made of tracks: ffmpeg decodes, this module joins them.

For the outputs whose sound the bridge makes itself. The next track is decoded before the current one ends, so
it follows without a gap or, in a crossfade, on top of its end.
"""

from __future__ import annotations

import asyncio
import logging
import math
from array import array
from contextlib import suppress
from dataclasses import dataclass

from homejam_bridge.outputs.base import Media

logger = logging.getLogger(__name__)

SAMPLE_RATE = 48_000
BYTES_PER_MS = SAMPLE_RATE * 4 // 1000
CHUNK_MS = 20
CHUNK_BYTES = CHUNK_MS * BYTES_PER_MS
# Decoded audio kept here. It has to be more than the longest crossfade (12 s), because the end of a track is
# only known once it is decoded; the rest is for interruptions of the connection to the server.
READ_AHEAD_BYTES = 20_000 * BYTES_PER_MS
READ_BYTES = 64 * 1024
# A crossfade shorter than this, for example after a seek, is none; the same as in `player/engine.ts`.
MIN_FADE_MS = 300
# AAC comes in frames of 1024 samples, so the last one is filled up with silence, up to 23 ms at 44.1 kHz.
# ffmpeg does not cut that off, and between two tracks that belong together it would be a gap.
MAX_PADDING_MS = 24
# 16 bits; quieter than this is the filling, which is not exactly zero.
QUIET = 48
# So many tracks are remembered to go on with one of them after a pause.
KNOWN_TRACKS = 5
# The volume changes this often during a crossfade; larger steps can be heard.
_STEP_SAMPLES = 2 * SAMPLE_RATE // 1000


@dataclass(frozen=True)
class Source:
    """`key` tells which track is heard."""

    key: str
    url: str
    gain_db: float = 0.0


def source_of(media: Media) -> Source:
    # Louder than the original would clip.
    return Source(media.secret, media.m4a_url(None), min(media.gain_db or 0.0, 0.0))


def remember[T](known: dict[str, T], key: str, value: T, heard: str) -> None:
    """Add what comes next and forget the oldest ones, but never the track that is `heard`."""
    known[key] = value
    for old in list(known)[:-KNOWN_TRACKS]:
        if old != heard:
            del known[old]


def without_padding(end: bytes) -> int:
    """How many bytes of `end` remain without the silence at its end."""
    samples = array("h", end)
    left = len(samples)
    while left > 0 and abs(samples[left - 1]) <= QUIET:
        left -= 1
    return (left + 1) // 2 * 4


def mix(outgoing: bytes, incoming: bytes, begin: float, end: float) -> bytes:
    """Both at the same time, while the crossfade goes from `begin` to `end` (0 to 1). Equal power, like
    `fadeGains` in `player/crossfade.ts`."""
    old, new, result = array("h", outgoing), array("h", incoming), array("h")
    for start in range(0, len(old), _STEP_SAMPLES):
        angle = (begin + (end - begin) * start / len(old)) * math.pi / 2
        fading, rising = math.cos(angle), math.sin(angle)
        pairs = zip(old[start : start + _STEP_SAMPLES], new[start : start + _STEP_SAMPLES], strict=True)
        samples = [int(a * fading + b * rising) for a, b in pairs]
        try:
            result.extend(samples)
        except OverflowError:
            del result[start:]
            result.extend([max(-32768, min(32767, sample)) for sample in samples])
    return result.tobytes()


class Decoder:
    """Decodes one track ahead, as far as there is room."""

    def __init__(self, source: Source, position_ms: int, changed: asyncio.Event) -> None:
        self.source = source
        self.buffer = bytearray()
        # Everything there is has been decoded.
        self.ended = False
        self.failed = False
        self.empty = True
        self._changed = changed
        self._room = asyncio.Event()
        self._task = asyncio.create_task(self._run(position_ms))

    @property
    def left_ms(self) -> int:
        return len(self.buffer) // BYTES_PER_MS

    @property
    def ready(self) -> bool:
        return self.ended or len(self.buffer) >= CHUNK_BYTES

    def take(self, size: int) -> bytes:
        data = bytes(self.buffer[:size])
        del self.buffer[:size]
        self._room.set()
        return data

    async def close(self) -> None:
        self._task.cancel()
        with suppress(asyncio.CancelledError):
            await self._task

    def _command_line(self, position_ms: int) -> list[str]:
        gain = self.source.gain_db
        volume = ["-af", f"volume={gain:.2f}dB"] if gain < 0 else []
        # "-ss 0" would put 10 ms of silence before the first sample.
        start = ["-ss", str(position_ms / 1000)] if position_ms > 0 else []
        return [
            *("ffmpeg", "-v", "error", "-nostdin"),
            *("-reconnect", "1", "-reconnect_on_network_error", "1", "-reconnect_on_http_error", "5xx"),
            *("-reconnect_delay_max", "10"),
            *start,
            *("-i", self.source.url, "-vn", *volume),
            *("-f", "s16le", "-ar", str(SAMPLE_RATE), "-ac", "2", "-"),
        ]

    async def _run(self, position_ms: int) -> None:
        try:
            self.failed = not await self._decode(position_ms)
        except OSError as error:
            logger.warning("ffmpeg could not be started: %s", error)
            self.failed = True
        self.ended = True
        self._changed.set()

    async def _decode(self, position_ms: int) -> bool:
        process = await asyncio.create_subprocess_exec(
            *self._command_line(position_ms), stdout=asyncio.subprocess.PIPE
        )
        assert process.stdout is not None
        try:
            while data := await process.stdout.read(READ_BYTES):
                self.buffer += data
                self.empty = False
                self._changed.set()
                while len(self.buffer) >= READ_AHEAD_BYTES:
                    self._room.clear()
                    await self._room.wait()
            if await process.wait() != 0:
                return False
            # Only whole samples of both channels.
            size = min(len(self.buffer), MAX_PADDING_MS * BYTES_PER_MS) // 4 * 4
            whole = len(self.buffer) // 4 * 4
            del self.buffer[whole:]
            kept = without_padding(bytes(self.buffer[whole - size :]))
            del self.buffer[whole - size + kept :]
            return True
        finally:
            if process.returncode is None:
                with suppress(ProcessLookupError):
                    process.kill()
            # Reads what is left; the process does not count as ended before.
            await process.communicate()


class Mixer:
    """`read` returns the stream piece by piece. The tracks in it are known by their keys."""

    def __init__(self, source: Source, position_ms: int) -> None:
        self.failed = False
        self.read_ms = 0
        # From when on in the stream which track is heard, and at which position it begins.
        self._parts: list[tuple[int, str, int]] = [(0, source.key, position_ms)]
        self._changed = asyncio.Event()
        self._current = Decoder(source, position_ms, self._changed)
        self._outgoing: Decoder | None = None
        self._fade_ms = 0
        self._faded_ms = 0
        self._next: tuple[Source, int] | None = None
        self._next_decoder: Decoder | None = None

    def at(self, stream_ms: int) -> tuple[str, int]:
        """Key and position of the track at a moment of the stream."""
        begins, key, position_ms = next(
            (part for part in reversed(self._parts) if part[0] <= stream_ms), self._parts[0]
        )
        return key, position_ms + max(0, stream_ms - begins)

    async def set_next(self, source: Source | None, fade_ms: int) -> None:
        """What comes after the track that is read now."""
        wanted = (source, fade_ms) if source is not None else None
        if wanted == self._next:
            return
        old, self._next_decoder, self._next = self._next_decoder, None, wanted
        self._changed.set()
        if old is not None:
            await old.close()

    async def close(self) -> None:
        for decoder in (self._current, self._outgoing, self._next_decoder):
            if decoder is not None:
                await decoder.close()

    async def read(self) -> bytes | None:
        """The next `CHUNK_BYTES`, or None at the end; `failed` then says whether something is missing."""
        while True:
            self._changed.clear()
            chunk = self._try_read()
            if chunk is not None:
                self.read_ms += CHUNK_MS
                return chunk
            if self._at_end():
                self.failed = self._current.failed
                return None
            await self._changed.wait()

    def _at_end(self) -> bool:
        current = self._current
        if self._outgoing is not None or not current.ended or current.buffer:
            return False
        return self._next is None or (current.failed and current.empty)

    def _try_read(self) -> bytes | None:
        if self._outgoing is None:
            self._look_ahead()
        if self._outgoing is not None:
            return self._read_fading()
        current = self._current
        if len(current.buffer) >= CHUNK_BYTES:
            return current.take(CHUNK_BYTES)
        if not current.ended or (current.failed and current.empty):
            return None
        following = self._next_decoder
        if following is None:
            return current.take(CHUNK_BYTES).ljust(CHUNK_BYTES, b"\0") if current.buffer else None
        if not following.ready:
            return None
        # The last samples and the first ones of the next track belong into the same piece.
        rest = current.take(CHUNK_BYTES)
        self._go_on(following)
        if not rest and not following.buffer:
            return None
        return (rest + following.take(CHUNK_BYTES - len(rest))).ljust(CHUNK_BYTES, b"\0")

    def _look_ahead(self) -> None:
        """Start the next track in time, and the crossfade when only its length is left."""
        current = self._current
        if self._next is None or not current.ended or (current.failed and current.empty):
            return
        source, fade_ms = self._next
        if self._next_decoder is None:
            self._next_decoder = Decoder(source, 0, self._changed)
        following = self._next_decoder
        # One that comes late or not at all does not hold up the end of the current track.
        playable = len(following.buffer) >= CHUNK_BYTES
        if playable and MIN_FADE_MS <= current.left_ms <= fade_ms:
            self._fade_ms = current.left_ms
            self._faded_ms = 0
            self._outgoing = current
            self._go_on(following)

    def _go_on(self, following: Decoder) -> None:
        self._current = following
        self._next = self._next_decoder = None
        self._parts.append((self.read_ms, following.source.key, 0))

    def _read_fading(self) -> bytes | None:
        outgoing, current = self._outgoing, self._current
        assert outgoing is not None
        if not current.ready:
            return None
        begin = self._faded_ms / self._fade_ms
        self._faded_ms += CHUNK_MS
        end = min(1.0, self._faded_ms / self._fade_ms)
        old = outgoing.take(CHUNK_BYTES).ljust(CHUNK_BYTES, b"\0")
        new = current.take(CHUNK_BYTES).ljust(CHUNK_BYTES, b"\0")
        if not outgoing.buffer:
            # It has ended by itself, so nothing has to be closed.
            self._outgoing = None
        return mix(old, new, begin, end)
