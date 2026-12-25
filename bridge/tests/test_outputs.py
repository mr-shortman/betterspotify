"""The drivers against stand-ins for the objects of their libraries."""

import asyncio
import sys
from collections.abc import Callable
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast
from uuid import UUID
from xml.etree import ElementTree

import pytest
from async_upnp_client.exceptions import UpnpError
from async_upnp_client.profiles.dlna import DmrDevice, TransportState
from pychromecast.config import APP_MEDIA_RECEIVER
from pychromecast.controllers.media import MediaStatus
from pychromecast.socket_client import ConnectionStatus
from soco.exceptions import SoCoUPnPException

from homejam_bridge.audio import AudioServer
from homejam_bridge.discovery import MISSES, Watch
from homejam_bridge.outputs.base import OutputError, Snapshot, Status
from homejam_bridge.outputs.cast import CastOutput
from homejam_bridge.outputs.dlna import DlnaOutput, plays_aac
from homejam_bridge.outputs.local import LocalOutput
from homejam_bridge.outputs.sonos import SonosOutput, group_name
from homejam_bridge.outputs.transport import (
    TransportTracker,
    clock_time,
    didl,
    parse_clock_time,
)
from tests.helpers import FakeOutput, media, run, until

# --- shared by Sonos and DLNA ------------------------------------------------------------


def test_times() -> None:
    assert clock_time(3_723_999) == "01:02:03"
    assert parse_clock_time("0:01:02") == 62_000
    assert parse_clock_time("0:01:02.500") == 62_500
    assert parse_clock_time("NOT_IMPLEMENTED") is None
    assert parse_clock_time(None) is None


def test_didl_is_valid_xml(audio: AudioServer) -> None:
    track = media(audio)
    root = ElementTree.fromstring(didl(track, track.m4a_url("x"), track.cover_url("x"), "audio/mp4"))
    texts = {element.tag.partition("}")[2]: element.text for element in root.iter()}
    assert texts["title"] == "Rock & Roll"
    assert texts["artist"] == "Ärzte <live>"
    assert texts["res"] == f"http://192.168.1.2:{audio.port}/a/{track.secret}/5.m4a"


def test_tracker(audio: AudioServer) -> None:
    track = media(audio)
    ours, other = track.m4a_url("x"), "x-sonos-spotify:track"

    def tracker(position_ms: int = 0) -> TransportTracker:
        return TransportTracker(track, position_ms)

    loading = tracker()
    assert loading.update("STOPPED", [ours], None) is Status.LOADING
    assert loading.update("PLAYING", [other], 5000) is Status.LOADING
    assert loading.update("TRANSITIONING", [ours], None) is Status.LOADING
    assert loading.update("PLAYING", [ours], 1000) is Status.PLAYING
    assert loading.update("PAUSED_PLAYBACK", [ours], 2000) is Status.PAUSED
    assert loading.update("PLAYING", [other], 5000) is Status.TAKEN_OVER

    finished = tracker()
    finished.update("PLAYING", [ours], 198_000)
    assert finished.update("STOPPED", [ours], 0) is Status.ENDED

    stopped = tracker()
    stopped.update("PLAYING", [ours], 90_000)
    assert stopped.update("STOPPED", [ours], 0) is Status.PAUSED
    assert stopped.interrupted
    assert stopped.position_ms == 90_000


def test_tracker_goes_on(audio: AudioServer) -> None:
    tracks = [media(audio, track_id=number, duration_ms=number * 1000) for number in (100, 200, 300)]
    first, second, third = (track.m4a_url("x") for track in tracks)
    tracker = TransportTracker(tracks[0], 0)
    tracker.update("PLAYING", [first], 1000)
    tracker.follow(tracks[1])
    assert tracker.untold
    tracker.follow(tracks[2])
    # Some renderers keep the address they were given first. And it had already begun the replaced one.
    assert tracker.update("TRANSITIONING", [first, second], None) is Status.PLAYING
    assert (tracker.media, tracker.duration_ms, tracker.untold) == (tracks[1], 200_000, False)
    assert tracker.update("PLAYING", [first, second], 2000) is Status.PLAYING
    assert tracker.update("PLAYING", [third], 0) is Status.TAKEN_OVER


# --- Sonos ------------------------------------------------------------


class Zone:
    def __init__(self, uid: str = "RINCON_1", name: str = "Kitchen") -> None:
        self.uid = uid
        self.player_name = name
        self.ip_address = "192.168.1.60"
        self.is_visible = True
        self.volume = 30
        self.group: Any = None
        self.calls: list[Any] = []
        self.uri = ""
        self.state = "STOPPED"
        self.position = "0:00:00"
        self.seek_needs_playing = False
        self.next: tuple[str, str] | None = None
        self.avTransport = SimpleNamespace(SetNextAVTransportURI=self._set_next)

    def _set_next(self, arguments: list[tuple[str, Any]]) -> None:
        values = dict(arguments)
        self.next = values["NextURI"], values["NextURIMetaData"]

    def play_uri(self, uri: str, meta: str, start: bool) -> None:
        self.uri = uri
        self.calls.append(("uri", start))

    def play(self) -> None:
        self.state = "PLAYING"
        self.calls.append("play")

    def pause(self) -> None:
        self.state = "PAUSED_PLAYBACK"
        self.calls.append("pause")

    def stop(self) -> None:
        self.state = "STOPPED"
        self.calls.append("stop")

    def seek(self, position: str) -> None:
        if self.seek_needs_playing and self.state != "PLAYING":
            raise SoCoUPnPException("Transition not available", "701", "")
        self.position = position
        self.calls.append(("seek", position))

    def get_current_transport_info(self) -> dict[str, str]:
        return {"current_transport_state": self.state}

    def get_current_track_info(self) -> dict[str, str]:
        return {"uri": self.uri, "position": self.position, "duration": "0:03:20"}


def test_sonos_plays_from_the_position(audio: AudioServer) -> None:
    async def test() -> None:
        zone = Zone()
        output = SonosOutput(zone, "Kitchen", "Era 100", False)
        await output.load(media(audio), 65_000)
        assert zone.calls == [("uri", False), ("seek", "00:01:05"), "play"]
        snapshot = await output.poll()
        assert (snapshot.status, snapshot.position_ms, snapshot.duration_ms) == ("playing", 65_000, 200_000)
        assert snapshot.volume == 0.3
        await output.set_volume(0.55)
        assert zone.volume == 55
        zone.uri = "x-rincon-stream:other"
        assert (await output.poll()).status is Status.TAKEN_OVER

    run(test)


def test_sonos_models_that_only_seek_while_playing(audio: AudioServer) -> None:
    async def test() -> None:
        zone = Zone()
        zone.seek_needs_playing = True
        await SonosOutput(zone, "Kitchen", None, False).load(media(audio), 65_000)
        assert zone.calls == [("uri", False), "play", ("seek", "00:01:05")]

    run(test)


def test_sonos_groups_play_through_their_coordinator(audio: AudioServer) -> None:
    async def test() -> None:
        zone, coordinator, third = Zone(), Zone("RINCON_2", "Bath"), Zone("RINCON_3", "Hall")
        group = SimpleNamespace(coordinator=coordinator, members={zone, coordinator, third}, volume=20)
        zone.group = group
        assert group_name(zone) == ("Kitchen + 2", True)
        output = SonosOutput(zone, "Kitchen + 2", None, True)
        await output.load(media(audio), 0)
        assert zone.calls == []
        assert coordinator.calls == [("uri", False), "play"]
        assert (await output.poll()).volume == 0.2
        await output.set_volume(0.4)
        assert group.volume == 40

    run(test)


def test_sonos_goes_on_after_it_was_stopped(audio: AudioServer) -> None:
    async def test() -> None:
        zone = Zone()
        output = SonosOutput(zone, "Kitchen", None, False)
        await output.load(media(audio), 65_000)
        await output.poll()
        zone.stop()
        assert (await output.poll()).status is Status.PAUSED
        zone.calls.clear()
        await output.play()
        assert zone.calls == [("uri", False), ("seek", "00:01:05"), "play"]

    run(test)


def test_sonos_goes_on_by_itself(audio: AudioServer) -> None:
    async def test() -> None:
        zone = Zone()
        output = SonosOutput(zone, "Kitchen", None, False)
        first, second = media(audio), media(audio, track_id=6, title="Second")
        await output.load(first, 0)
        await output.prepare(second, 0)
        assert zone.next is None
        assert (await output.poll()).secret == first.secret
        assert zone.next is not None and "/6.m4a" in zone.next[0] and "Second" in zone.next[1]
        # A track that was interrupted is loaded again, and so is what follows.
        zone.stop()
        await output.poll()
        zone.next = None
        await output.play()
        await output.poll()
        assert zone.next is not None
        zone.uri, zone.position = zone.next[0], "0:00:01"
        snapshot = await output.poll()
        assert (snapshot.status, snapshot.secret, snapshot.position_ms) == ("playing", second.secret, 1000)
        await output.prepare(first, 0)
        await output.prepare(None, 0)
        await output.poll()
        assert zone.next == ("", "")

    run(test)


def test_sonos_errors_are_output_errors(audio: AudioServer) -> None:
    async def test() -> None:
        zone = Zone()

        def fail() -> None:
            raise OSError("unreachable")

        zone.pause = fail  # type: ignore[method-assign]
        with pytest.raises(OutputError, match="unreachable"):
            await SonosOutput(zone, "Kitchen", None, False).pause()

    run(test)


# --- DLNA ------------------------------------------------------------


class Renderer:
    udn, name, model_name = "uuid:1", "TV", "Model"
    can_stop = has_pause = has_seek_rel_time = has_volume_level = True
    volume_level = 0.25
    profile_device = SimpleNamespace(device_url="http://192.168.1.70:80/desc.xml")

    def __init__(self) -> None:
        self.calls: list[Any] = []
        self.transport_state: Any = TransportState.STOPPED
        self.av_transport_uri: str | None = None
        self.current_track_uri: str | None = None
        self.media_position: int | None = None
        self.has_next_transport_uri = True
        self.next = ""

    async def async_set_next_transport_uri(self, url: str, title: str, metadata: str) -> None:
        self.next = url
        if title == "refused":
            raise UpnpError("no")

    async def async_stop(self) -> None:
        self.calls.append("stop")

    async def async_set_transport_uri(self, url: str, title: str, metadata: str) -> None:
        self.av_transport_uri = url
        self.calls.append(("uri", url.rpartition("/")[2]))

    async def async_wait_for_can_play(self) -> None: ...

    async def async_play(self) -> None:
        self.transport_state = TransportState.PLAYING
        self.media_position = 0
        self.calls.append("play")

    async def async_pause(self) -> None:
        self.calls.append("pause")

    async def async_seek_rel_time(self, time: Any) -> None:
        self.media_position = int(time.total_seconds())
        self.calls.append(("seek", time.total_seconds()))

    async def async_set_volume_level(self, volume: float) -> None:
        raise UpnpError("no")

    async def async_update(self, do_ping: bool) -> None: ...


def test_dlna_with_aac(audio: AudioServer) -> None:
    async def test() -> None:
        renderer = Renderer()
        output = DlnaOutput(cast(DmrDevice, renderer), aac=True)
        await output.load(media(audio), 30_000)
        assert renderer.calls == ["stop", ("uri", "5.m4a"), "play", ("seek", 30.0)]
        snapshot = await output.poll()
        assert (snapshot.status, snapshot.position_ms, snapshot.volume) == ("playing", 30_000, 0.25)
        with pytest.raises(OutputError):
            await output.set_volume(0.1)

    run(test)


def test_dlna_without_aac_converts_from_the_position(audio: AudioServer) -> None:
    async def test() -> None:
        renderer = Renderer()
        output = DlnaOutput(cast(DmrDevice, renderer), aac=False)
        await output.load(media(audio), 30_000)
        assert renderer.calls == ["stop", ("uri", "5.mp3"), "play"]
        assert renderer.av_transport_uri is not None and "/30000/5.mp3" in renderer.av_transport_uri
        renderer.media_position = 4
        assert (await output.poll()).position_ms == 34_000
        await output.seek(90_000)
        assert "/90000/5.mp3" in renderer.av_transport_uri
        assert (await output.poll()).position_ms == 90_000

    run(test)


def test_dlna_goes_on_by_itself(audio: AudioServer) -> None:
    async def test() -> None:
        renderer = Renderer()
        output = DlnaOutput(cast(DmrDevice, renderer), aac=False)
        assert output.describe()["follows"] is True
        second = media(audio, track_id=6)
        await output.load(media(audio), 30_000)
        await output.prepare(second, 0)
        await output.poll()
        assert "/0/6.mp3" in renderer.next
        # Jumping loads an MP3 again.
        renderer.next = ""
        await output.seek(90_000)
        await output.poll()
        assert "/0/6.mp3" in renderer.next
        renderer.current_track_uri = renderer.next
        renderer.media_position = 3
        snapshot = await output.poll()
        assert (snapshot.secret, snapshot.position_ms) == (second.secret, 3000)
        await output.prepare(media(audio, title="refused"), 0)
        assert (await output.poll()).status is Status.PLAYING

    run(test)


def test_protocol_info() -> None:
    assert plays_aac(["http-get:*:audio/mpeg:*", "http-get:*:audio/mp4:DLNA.ORG_PN=AAC_ISO"])
    assert plays_aac(["http-get:*:*:*"])
    assert not plays_aac(["http-get:*:audio/mpeg:*", "http-get:*:video/mp4:*"])
    assert not plays_aac([])


# --- Chromecast ------------------------------------------------------------


class Controller:
    def __init__(self) -> None:
        self.status = MediaStatus()
        self.calls: list[Any] = []
        self.messages: list[dict[str, Any]] = []

    def register_status_listener(self, listener: Any) -> None: ...

    def play_media(self, url: str, content_type: str, **values: Any) -> None:
        self.url = url
        self.calls.append(("load", content_type, values["current_time"], values["metadata"]["title"]))

    def play(self) -> None:
        self.calls.append("play")

    def pause(self) -> None:
        self.calls.append("pause")

    def seek(self, position: float) -> None:
        self.calls.append(("seek", position))

    def send_message(self, message: dict[str, Any], inc_session_id: bool, callback_function: Any) -> None:
        self.messages.append(message)
        if callback_function is not None:
            entry = {"itemId": 10 + len(self.messages), "media": message["items"][0]["media"]}
            callback_function(True, {"status": [{"items": [{"itemId": 1}, entry]}]})

    def update(self, state: str, position: float = 0, **values: Any) -> None:
        content = values.pop("url", None) or self.url
        content_info = {"contentId": content, "duration": 200}
        self.status.update(
            {"status": [{"playerState": state, "currentTime": position, "media": content_info, **values}]}
        )


def cast_output() -> tuple[CastOutput, Controller, Any]:
    controller = Controller()
    cast_device = SimpleNamespace(
        cast_info=SimpleNamespace(
            uuid=UUID(int=1),
            friendly_name="House",
            host="192.168.1.80",
            model_name="Group",
            cast_type="group",
        ),
        media_controller=controller,
        status=SimpleNamespace(volume_level=0.6),
        app_id=APP_MEDIA_RECEIVER,
        quits=0,
        register_status_listener=lambda listener: None,
        register_connection_listener=lambda listener: None,
    )

    def quit_app() -> None:
        cast_device.quits += 1

    cast_device.quit_app = quit_app
    output = CastOutput(cast_device)
    output.new_connection_status(ConnectionStatus("CONNECTED", None, None))
    return output, controller, cast_device


def test_cast_life_of_a_track(audio: AudioServer) -> None:
    async def test() -> None:
        output, controller, _ = cast_output()
        assert output.is_group
        assert (await output.poll()).volume == 0.6
        await output.load(media(audio), 12_000)
        assert controller.calls == [("load", "audio/mp4", 12.0, "Rock & Roll")]
        assert (await output.poll()).status is Status.LOADING
        controller.update("IDLE", url="http://old", idleReason="FINISHED")
        assert (await output.poll()).status is Status.LOADING
        controller.update("BUFFERING", 12)
        assert (await output.poll()).status is Status.LOADING
        controller.update("PLAYING", 12)
        snapshot = await output.poll()
        assert snapshot.status is Status.PLAYING
        assert snapshot.position_ms == pytest.approx(12_000, abs=100)
        assert snapshot.duration_ms == 200_000
        controller.update("PAUSED", 20)
        assert (await output.poll()).status is Status.PAUSED
        await output.seek(50_000)
        assert controller.calls[-2:] == [("seek", 50.0), "pause"]
        controller.update("IDLE", idleReason="FINISHED")
        assert (await output.poll()).status is Status.ENDED

    run(test)


@pytest.mark.parametrize(
    ("reason", "expected"), [("ERROR", "error"), ("INTERRUPTED", "taken_over"), ("CANCELLED", "paused")]
)
def test_cast_reasons_to_stop(audio: AudioServer, reason: str, expected: str) -> None:
    async def test() -> None:
        output, controller, _ = cast_output()
        await output.load(media(audio), 0)
        controller.update("PLAYING", 1)
        await output.poll()
        controller.update("IDLE", idleReason=reason)
        assert (await output.poll()).status == expected

    run(test)


def test_cast_after_the_receiver_closed(audio: AudioServer) -> None:
    async def test() -> None:
        output, controller, device = cast_output()
        await output.load(media(audio), 0)
        controller.update("PAUSED", 40)
        await output.poll()
        controller.status = MediaStatus()
        device.app_id = None
        snapshot = await output.poll()
        assert (snapshot.status, snapshot.position_ms) == ("paused", 40_000)
        await output.play()
        assert controller.calls[-1] == ("load", "audio/mp4", 40.0, "Rock & Roll")
        controller.update("PLAYING", 40)
        await output.poll()
        controller.status = MediaStatus()
        device.app_id = "Spotify"
        assert (await output.poll()).status is Status.TAKEN_OVER
        await output.stop()
        assert device.quits == 0

    run(test)


def test_cast_goes_on_by_itself(audio: AudioServer, monkeypatch: pytest.MonkeyPatch) -> None:
    async def test() -> None:
        output, controller, _ = cast_output()
        first, second, third = (media(audio, track_id=number) for number in (5, 6, 7))
        await output.load(first, 0)
        await output.prepare(second, 0)
        await output.poll()
        assert controller.messages == []
        controller.update("PLAYING", 1)
        assert (await output.poll()).secret == first.secret
        [insert] = controller.messages
        assert (insert["type"], insert["items"][0]["preloadTime"]) == ("QUEUE_INSERT", 20)
        await output.prepare(third, 0)
        await output.poll()
        assert [m["type"] for m in controller.messages[1:]] == ["QUEUE_REMOVE", "QUEUE_INSERT"]
        assert controller.messages[1]["itemIds"] == [11]
        # Idle between two tracks is not the end, unless it lasts.
        controller.update("IDLE", idleReason="FINISHED")
        assert (await output.poll()).status is Status.PLAYING
        controller.update("PLAYING", 2, url=output._address(third))
        snapshot = await output.poll()
        assert (snapshot.status, snapshot.secret) == ("playing", third.secret)
        await output.prepare(second, 0)
        await output.poll()
        monkeypatch.setattr("homejam_bridge.outputs.cast.CHANGE_WITHIN_S", 0)
        controller.update("IDLE", url=output._address(third), idleReason="FINISHED")
        assert (await output.poll()).status is Status.ENDED

    run(test)


def test_cast_without_a_connection(audio: AudioServer) -> None:
    async def test() -> None:
        output, _, _ = cast_output()
        output.new_connection_status(ConnectionStatus("LOST", None, None))
        with pytest.raises(OutputError):
            await output.poll()

    run(test)


# --- local output ------------------------------------------------------------

# Reads the stream much faster than it would play. "time-pos" is what it has read, "pause" stops it.
FAKE_MPV = """#!{python}
import json, os, socket, sys, threading, time
path = next(a for a in sys.argv if a.startswith("--input-ipc-server=")).partition("=")[2]
server = socket.socket(socket.AF_UNIX)
server.bind(path)
server.listen()
connection = server.accept()[0]
stream = connection.makefile("rw")
values = {{"volume": 100.0, "pause": False}}
current = []
lock = threading.Lock()

def say(*messages):
    with lock:
        stream.write("".join(json.dumps(message) + "\\n" for message in messages))
        stream.flush()

def play(file):
    with open(file, "rb") as audio:
        read = 0
        while current[-1] == file:
            if values["pause"]:
                time.sleep(0.001)
                continue
            data = audio.read(3840)
            if not data:
                break
            if not read:
                say({{"event": "playback-restart"}})
            read += len(data)
            values["time-pos"] = read / 192000
            time.sleep(0.001)
    if current[-1] == file:
        say({{"event": "end-file", "reason": "eof"}})

for line in stream:
    request = json.loads(line)
    name, *args = request["command"]
    reply = {{"request_id": request["request_id"], "error": "success", "data": None}}
    if name == "set_property":
        values[args[0]] = args[1]
    elif name == "get_property":
        if args[0] in values:
            reply["data"] = values[args[0]]
        else:
            reply["error"] = "property unavailable"
    if name == "crash":
        os._exit(1)
    say(reply)
    if name == "loadfile":
        current.append(args[0])
        values.pop("time-pos", None)
        threading.Thread(target=play, args=(args[0],), daemon=True).start()
    elif name == "stop":
        current.append(None)
"""
# Track 404 is broken; the number of all others is their length in seconds.
FAKE_FFMPEG = """#!{python}
import sys
seconds = int(sys.argv[sys.argv.index("-i") + 1].rpartition("/")[2].removesuffix(".m4a"))
if seconds == 404:
    sys.exit(1)
left = seconds - (float(sys.argv[sys.argv.index("-ss") + 1]) if "-ss" in sys.argv else 0)
sys.stdout.buffer.write(bytes(4) * int(left * 48000))
"""


@pytest.fixture
def mpv(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    for name, text in (("mpv", FAKE_MPV), ("ffmpeg", FAKE_FFMPEG)):
        script = tmp_path / name
        script.write_text(text.format(python=sys.executable))
        script.chmod(0o755)
    monkeypatch.setenv("PATH", str(tmp_path), prepend=":")


async def reaches(output: LocalOutput, condition: Callable[[Snapshot], bool]) -> Snapshot:
    for _ in range(500):
        snapshot = await output.poll()
        if condition(snapshot):
            return snapshot
        await asyncio.sleep(0.01)
    raise AssertionError("the output did not get there")


def test_local_output(audio: AudioServer, mpv: None) -> None:
    async def test() -> None:
        output = LocalOutput("Stereo", "default")
        assert "--audio-device=alsa/default" in output.command_line()
        try:
            track = media(audio, track_id=200)
            await output.load(track, 30_000)
            snapshot = await reaches(output, lambda now: now.status is Status.PLAYING)
            assert 30_000 <= snapshot.position_ms < 60_000
            assert (snapshot.duration_ms, snapshot.secret) == (200_000, track.secret)
            await output.pause()
            paused = await output.poll()
            assert paused.status is Status.PAUSED
            await output.play()
            await reaches(output, lambda now: now.position_ms > paused.position_ms)
            # A jump while it is paused is only heard after "play".
            await output.pause()
            await output.seek(100_000)
            await output.set_volume(0.4)
            snapshot = await output.poll()
            assert (snapshot.status, snapshot.position_ms, snapshot.volume) == ("paused", 100_000, 0.4)
            await output.play()
            await reaches(output, lambda now: now.status is Status.PLAYING and now.position_ms > 100_000)
            await output.seek(199_000)
            await reaches(output, lambda now: now.status is Status.ENDED)
            await output.load(track, 0)
            assert (await output.poll()).status in (Status.LOADING, Status.PLAYING)
            await output.stop()
        finally:
            await output.close()

    run(test)


def test_local_output_goes_on_by_itself(audio: AudioServer, mpv: None) -> None:
    async def test() -> None:
        output = LocalOutput("Stereo", "default")
        try:
            first, second = media(audio, track_id=30), media(audio, track_id=100)
            await output.load(first, 15_000)
            await output.prepare(second, 5000)
            snapshot = await reaches(output, lambda now: now.secret == second.secret)
            assert (snapshot.status, snapshot.duration_ms) == ("playing", 200_000)
            assert snapshot.position_ms < 10_000
            # After a jump only the second one is there.
            await output.seek(99_000)
            snapshot = await reaches(output, lambda now: now.status is Status.ENDED)
            assert snapshot.secret == second.secret
        finally:
            await output.close()

    run(test)


def test_local_output_reports_broken_tracks_and_restarts(audio: AudioServer, mpv: None) -> None:
    async def test() -> None:
        output = LocalOutput("Stereo", "default")
        try:
            await output.load(media(audio, track_id=404), 0)
            await reaches(output, lambda now: now.status is Status.ERROR)
            await output.set_volume(0.3)
            with pytest.raises(OutputError):
                await output._command("crash")
            await until(lambda: output._writer is None)
            await output.load(media(audio, track_id=100), 0)
            assert (await output.poll()).volume == 0.3
        finally:
            await output.close()

    run(test)


def test_a_missing_mpv_is_an_output_error(audio: AudioServer, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("PATH", "/nonexistent")

    async def test() -> None:
        output = LocalOutput("Stereo", "default")
        with pytest.raises(OutputError, match="mpv could not be started"):
            await output.load(media(audio), 0)
        await output.close()

    run(test)


# --- discovery ------------------------------------------------------------


def test_an_output_is_gone_after_three_missed_searches() -> None:
    async def test() -> None:
        events: list[str] = []

        class Recorder:
            def add(self, output: FakeOutput) -> None:
                events.append(f"add {output.name}")

            async def remove(self, external_id: str) -> None:
                events.append(f"remove {external_id}")

            def changed(self) -> None:
                events.append("changed")

        kitchen = FakeOutput()
        found: dict[str, FakeOutput] = {"kitchen": kitchen}

        async def search(known: dict[str, FakeOutput]) -> dict[str, FakeOutput]:
            if "kitchen" in found and known:
                kitchen.name = "Kitchen + 1"
            return dict(found)

        watch = Watch(cast(Any, Recorder()), search)
        await watch.once()
        await watch.once()
        await watch.once()
        assert events == ["add Kitchen", "changed"]
        found.clear()
        for _ in range(MISSES - 1):
            await watch.once()
        assert events[-1] == "changed"
        await watch.once()
        assert events[-1] == "remove kitchen"

    run(test)
