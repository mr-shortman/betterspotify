import asyncio
import json
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import suppress
from typing import Any

import httpx

from betterspotify_bridge import bridge as bridge_module
from betterspotify_bridge.audio import AudioServer
from betterspotify_bridge.bridge import STOP_AFTER_S, Bridge, sse_events
from betterspotify_bridge.config import Config
from tests.helpers import FakeClock, FakeOutput, load_command, run, until


class FakeServer:
    """The bridge protocol; `events` is the open stream, None ends it."""

    def __init__(self) -> None:
        self.log: list[tuple[str, Any]] = []
        self.events: asyncio.Queue[str | None] = asyncio.Queue()
        self.connections = 0
        self.status = 200

    def __call__(self, request: httpx.Request) -> httpx.Response:
        assert request.headers["authorization"] == "Bearer bb_token"
        if request.url.path == "/api/bridge/events":
            if self.status != 200:
                return httpx.Response(self.status)
            self.connections += 1
            return httpx.Response(200, content=self._stream())
        self.log.append((request.url.path.rpartition("/")[2], json.loads(request.content)))
        return httpx.Response(204)

    async def _stream(self) -> AsyncIterator[bytes]:
        yield b": connected\n\n"
        while (event := await self.events.get()) is not None:
            yield event.encode()

    def command(self, command: dict[str, Any]) -> None:
        self.events.put_nowait(f"event: command\ndata: {json.dumps(command)}\n\n")

    def of(self, kind: str) -> list[Any]:
        return [body for name, body in self.log if name == kind]


def bridge_test(audio: AudioServer, test: Callable[[FakeServer, Bridge], Awaitable[None]]) -> None:
    async def body() -> None:
        server = FakeServer()
        config = Config("http://server.invalid", "bb_token")
        bridge = Bridge(config, audio, httpx.MockTransport(server))
        task = asyncio.create_task(bridge.run())
        try:
            await test(server, bridge)
        finally:
            task.cancel()
            with suppress(asyncio.CancelledError):
                await task

    run(body)


def test_announces_outputs_and_their_changes(audio: AudioServer, monkeypatch: Any) -> None:
    monkeypatch.setattr(bridge_module, "OUTPUTS_DELAY_S", 0.01)

    async def test(server: FakeServer, bridge: Bridge) -> None:
        await until(lambda: server.of("outputs") == [[]])
        bridge.add(FakeOutput())
        await until(lambda: len(server.of("outputs")) == 2)
        [kitchen] = server.of("outputs")[1]
        assert (kitchen["external_id"], kitchen["kind"], kitchen["name"]) == ("kitchen", "sonos", "Kitchen")
        await bridge.remove("kitchen")
        await until(lambda: server.of("outputs")[-1] == [])

    bridge_test(audio, test)


def test_runs_commands(audio: AudioServer) -> None:
    async def test(server: FakeServer, bridge: Bridge) -> None:
        output = FakeOutput()
        bridge.add(output)
        await until(lambda: bridge.connected)
        server.command(load_command())
        await until(lambda: any(r["play_id"] == "p1" for r in server.of("report")))
        server.command(load_command() | {"external_id": "unknown"})
        server.command({"external_id": "kitchen", "action": "pause", "play_id": "p1"})
        await until(lambda: output.calls == [("load", 5, 0), "pause"])

    bridge_test(audio, test)


def test_reports_what_plays_before_the_list_after_a_reconnect(audio: AudioServer, monkeypatch: Any) -> None:
    monkeypatch.setattr(bridge_module, "RETRY_S", (0.01,))

    async def test(server: FakeServer, bridge: Bridge) -> None:
        bridge.add(FakeOutput())
        await until(lambda: bridge.connected)
        server.command(load_command())
        await until(lambda: any(r["play_id"] == "p1" for r in server.of("report")))
        server.log.clear()
        server.events.put_nowait(None)
        await until(lambda: server.connections == 2 and len(server.of("outputs")) == 1)
        names = [name for name, body in server.log if name == "outputs" or body["play_id"] == "p1"]
        assert names == ["report", "outputs"]

    bridge_test(audio, test)


def test_stops_when_offline_for_45_s(audio: AudioServer, monkeypatch: Any) -> None:
    monkeypatch.setattr(bridge_module, "RETRY_S", (60,))

    async def test(server: FakeServer, bridge: Bridge) -> None:
        clock = FakeClock()
        bridge.clock = clock
        output = FakeOutput()
        bridge.add(output)
        await until(lambda: bridge.connected)
        server.command(load_command())
        await until(lambda: output.calls == [("load", 5, 0)])
        server.events.put_nowait(None)
        await until(lambda: not bridge.connected)
        clock.now += STOP_AFTER_S - 1
        bridge.stop_when_offline()
        await asyncio.sleep(0.03)
        assert "stop" not in output.calls
        clock.now += 1
        bridge.stop_when_offline()
        await until(lambda: "stop" in output.calls)

    bridge_test(audio, test)


def test_a_refused_token_is_not_retried_quickly(audio: AudioServer, caplog: Any) -> None:
    async def body() -> None:
        server = FakeServer()
        server.status = 401
        bridge = Bridge(Config("http://server.invalid", "bb_token"), audio, httpx.MockTransport(server))
        task = asyncio.create_task(bridge.run())
        await until(lambda: "refuses BRIDGE_TOKEN" in caplog.text)
        assert not bridge.connected
        task.cancel()
        with suppress(asyncio.CancelledError):
            await task

    run(body)


def test_sse_events() -> None:
    async def lines() -> AsyncIterator[str]:
        for line in (": ping", "", "event: command", "data: {", "data: }", "", "data:x", "", "event: a", ""):
            yield line

    async def body() -> None:
        events = [event async for event in sse_events(lines())]
        assert events == [(None, "ping"), ("command", "{\n}"), ("message", "x")]

    run(body)
