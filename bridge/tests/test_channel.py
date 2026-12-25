import asyncio
from collections.abc import Awaitable, Callable
from typing import Any

from homejam_bridge.audio import AudioServer
from homejam_bridge.channel import LOAD_TIMEOUT_S, REPORT_INTERVAL_S, Channel
from homejam_bridge.outputs.base import Media, OutputError, Snapshot, Status
from tests.helpers import FakeClock, FakeOutput, load_command, run, until


class Setup:
    def __init__(self, audio: AudioServer) -> None:
        self.output = FakeOutput()
        self.reports: list[dict[str, Any]] = []
        self.online = True
        self.clock = FakeClock()
        self.channel = Channel(self.output, audio, self._send)
        self.channel.clock = self.clock

    async def _send(self, report: dict[str, Any]) -> bool:
        if self.online:
            self.reports.append(report)
        return self.online

    def states(self) -> list[tuple[str | None, str, int]]:
        return [(r["play_id"], str(r["status"]), r["position_ms"]) for r in self.reports if r["play_id"]]


def channel_test(audio: AudioServer, test: Callable[[Setup], Awaitable[None]]) -> None:
    async def body() -> None:
        setup = Setup(audio)
        setup.channel.start()
        try:
            await test(setup)
        finally:
            await setup.channel.close()

    run(body)


def test_load_reports_playing_and_then_every_5_s(audio: AudioServer) -> None:
    async def test(setup: Setup) -> None:
        setup.channel.put(load_command(position_ms=3000))
        await until(lambda: setup.states() == [("p1", "playing", 3000)])
        assert setup.output.calls == [("load", 5, 3000)]
        setup.clock.now += 2
        setup.output.snapshot = Snapshot(Status.PLAYING, 5000, 200_000, 0.5)
        await asyncio.sleep(0.05)
        assert len(setup.states()) == 1
        setup.clock.now += REPORT_INTERVAL_S - 2
        setup.output.snapshot = Snapshot(Status.PLAYING, 8000, 200_000, 0.5)
        await until(lambda: setup.states()[1:] == [("p1", "playing", 8000)])

    channel_test(audio, test)


def test_changes_at_the_speaker_are_reported_at_once(audio: AudioServer) -> None:
    async def test(setup: Setup) -> None:
        setup.channel.put(load_command())
        await until(lambda: len(setup.states()) == 1)
        setup.output.snapshot = Snapshot(Status.PAUSED, 100, 200_000, 0.5)
        await until(lambda: setup.states()[-1] == ("p1", "paused", 100))
        setup.output.snapshot = Snapshot(Status.PAUSED, 100, 200_000, 0.8)
        await until(lambda: setup.reports[-1]["volume"] == 0.8)
        setup.output.snapshot = Snapshot(Status.PAUSED, 60_000, 200_000, 0.8)
        await until(lambda: setup.states()[-1] == ("p1", "paused", 60_000))

    channel_test(audio, test)


def test_commands_for_another_track_are_ignored(audio: AudioServer) -> None:
    async def test(setup: Setup) -> None:
        setup.channel.put(load_command("p1"))
        for action in ("pause", "stop"):
            setup.channel.put({"action": action, "play_id": "old"})
        setup.channel.put({"action": "seek", "play_id": "p1", "position_ms": 9000})
        setup.channel.put({"action": "volume", "play_id": None, "volume": 0.2})
        await until(lambda: len(setup.output.calls) == 3)
        assert setup.output.calls == [("load", 5, 0), ("seek", 9000), ("volume", 0.2)]

    channel_test(audio, test)


def test_the_end_is_reported_once(audio: AudioServer) -> None:
    async def test(setup: Setup) -> None:
        setup.channel.put(load_command())
        await until(lambda: len(setup.states()) == 1)
        setup.output.snapshot = Snapshot(Status.ENDED)
        await until(lambda: setup.states()[-1][1] == "ended")
        setup.output.wake()
        await asyncio.sleep(0.05)
        assert [state[1] for state in setup.states()] == ["playing", "ended"]
        assert not setup.channel.loaded

    channel_test(audio, test)


def test_a_failed_load_is_an_error(audio: AudioServer) -> None:
    async def test(setup: Setup) -> None:
        setup.output.fail = OutputError("no")
        setup.channel.put(load_command())
        await until(lambda: setup.states() == [("p1", "error", 0)])

    channel_test(audio, test)


def test_a_speaker_that_never_starts_is_an_error(audio: AudioServer) -> None:
    async def test(setup: Setup) -> None:
        async def load(media: Media, position_ms: int) -> None:
            setup.output.snapshot = Snapshot(Status.LOADING)

        setup.output.load = load  # type: ignore[method-assign]
        setup.channel.put(load_command())
        await asyncio.sleep(0.05)
        assert setup.states() == []
        setup.clock.now += LOAD_TIMEOUT_S + 1
        await until(lambda: setup.states() == [("p1", "error", 0)])

    channel_test(audio, test)


def test_resync_repeats_the_state_after_a_lost_connection(audio: AudioServer) -> None:
    async def test(setup: Setup) -> None:
        await setup.channel.resync()
        assert setup.states() == []
        setup.channel.put(load_command())
        await until(lambda: len(setup.states()) == 1)
        setup.output.snapshot = Snapshot(Status.PLAYING, 1000, 200_000, 0.5)
        await setup.channel.resync()
        assert setup.states()[-1] == ("p1", "playing", 1000)

    channel_test(audio, test)


def test_an_end_during_an_interruption_is_reported_afterwards(audio: AudioServer) -> None:
    async def test(setup: Setup) -> None:
        setup.channel.put(load_command())
        await until(lambda: len(setup.states()) == 1)
        setup.online = False
        setup.output.snapshot = Snapshot(Status.ENDED)
        await until(lambda: not setup.channel.loaded)
        setup.online = True
        await setup.channel.resync()
        assert setup.states()[-1] == ("p1", "ended", 0)

    channel_test(audio, test)


def test_a_new_load_retires_the_old_address(audio: AudioServer) -> None:
    async def test(setup: Setup) -> None:
        setup.channel.put(load_command("p1"))
        await until(lambda: setup.output.media is not None)
        first = setup.output.media
        assert first is not None
        setup.channel.put(load_command("p2", 6))
        await until(lambda: len(setup.output.calls) == 2)
        entry = audio.lookup(first.secret)
        assert entry is not None and entry.expires_at is not None
        assert setup.output.media is not None and setup.output.media.secret != first.secret

    channel_test(audio, test)


def test_the_volume_of_an_idle_speaker_is_reported(audio: AudioServer) -> None:
    async def test(setup: Setup) -> None:
        await until(lambda: len(setup.reports) == 1)
        setup.output.snapshot = Snapshot(None, volume=0.9)
        setup.output.wake()
        await until(lambda: len(setup.reports) == 2)
        assert setup.reports[-1]["play_id"] is None
        assert setup.reports[-1]["volume"] == 0.9

    channel_test(audio, test)


def next_command(play_id: str, following: str | None, track_id: int = 6, fade_ms: int = 0) -> dict[str, Any]:
    track = load_command(track_id=track_id)["track"]
    return {
        "external_id": "kitchen",
        "action": "next",
        "play_id": play_id,
        "following": None if following is None else {"play_id": following, "track": track},
        "fade_ms": fade_ms,
    }


def test_going_on_to_the_next_track(audio: AudioServer) -> None:
    async def test(setup: Setup) -> None:
        output = setup.output
        setup.channel.put(load_command("p1"))
        setup.channel.put(next_command("p1", "p2", 6, 4000))
        await until(lambda: ("prepare", 6, 4000) in output.calls)
        first, second = output.media, output.following
        assert first is not None and second is not None
        output.snapshot = Snapshot(Status.PLAYING, 300, 100_000, 0.5, second.secret)
        await until(lambda: setup.states()[-1] == ("p2", "playing", 300))
        entry = audio.lookup(first.secret)
        assert entry is not None and entry.expires_at is not None
        # What was meant for the track before does nothing.
        setup.channel.put({"action": "pause", "play_id": "p1"})
        setup.channel.put(next_command("p1", "p3"))
        setup.channel.put({"action": "pause", "play_id": "p2"})
        await until(lambda: output.calls[-1] == "pause")
        assert output.calls == [("load", 5, 0), ("prepare", 6, 4000), "pause"]
        output.snapshot = Snapshot(Status.ENDED, secret=second.secret)
        await until(lambda: setup.states()[-1] == ("p2", "ended", 0))

    channel_test(audio, test)


def test_the_output_begins_a_track_that_was_replaced_meanwhile(audio: AudioServer) -> None:
    async def test(setup: Setup) -> None:
        output = setup.output
        setup.channel.put(load_command("p1"))
        setup.channel.put(next_command("p1", "p2"))
        await until(lambda: output.following is not None)
        old = output.following
        assert old is not None
        setup.channel.put(next_command("p1", "p3", 7))
        setup.channel.put(next_command("p1", None))
        await until(lambda: output.calls[-1] == ("prepare", None, 0))
        output.snapshot = Snapshot(Status.PLAYING, 0, 100_000, 0.5, old.secret)
        await until(lambda: setup.states()[-1][:2] == ("p2", "playing"))

    channel_test(audio, test)
