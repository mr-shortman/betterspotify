"""Helpers for the player session and bridge tests: a clock, two browsers and a recorded event bus."""

import asyncio
from collections.abc import Sequence
from typing import Any, cast

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select

from betterspotify.events import Event, EventBus, Subscriber
from betterspotify.models import Track, User
from betterspotify.player import PlayerHub, Registration
from tests.helpers import create_track, db_session


class FakeClock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


class Player:
    """The hub of the app with a fake clock; `drain` returns the events of a subscriber so far."""

    def __init__(self, client: TestClient) -> None:
        app = cast(FastAPI, client.app)
        self.http = client
        self.hub: PlayerHub = app.state.player
        self.bus: EventBus = app.state.events
        self.bridge_bus: EventBus = app.state.bridge_events
        # Without a loop events are delivered at once instead of some time later.
        self.bus._loop = None
        self.bridge_bus._loop = None
        self.clock = FakeClock()
        self.hub.clock = self.clock
        self.browsers: list[Browser] = []

    def advance(self, seconds: float, tick: bool = True) -> None:
        """Time passes; open pages have answered the last ping."""
        self.clock.now += seconds
        for browser in self.browsers:
            if browser.answers:
                browser.alive()
        if tick:
            self.hub.tick()

    def user_id(self, username: str) -> int:
        with db_session(self.http) as db:
            user_id = db.scalar(select(User.id).where(User.username == username))
        assert user_id is not None
        return user_id


def drain(subscriber: Subscriber) -> list[Event]:
    events: list[Event] = []
    while True:
        try:
            events.append(subscriber.queue.get_nowait())
        except asyncio.QueueEmpty:
            return events


def make_tracks(client: TestClient, count: int, duration_s: int = 200, **values: Any) -> list[int]:
    """Ready tracks without files."""
    app = cast(FastAPI, client.app)
    ids = []
    with db_session(client) as db:
        for number in range(count):
            track = create_track(
                db, app.state.settings, f"pl{number:09d}", title=f"Song {number}", with_file=False
            )
            track.duration_s = duration_s
            for name, value in values.items():
                setattr(track, name, value)
            db.commit()
            ids.append(track.id)
    return ids


def set_status(client: TestClient, track_id: int, status: str) -> None:
    with db_session(client) as db:
        track = db.get(Track, track_id)
        assert track is not None
        track.status = status
        db.commit()


class Browser:
    """One open page: registers like the event stream does and talks to the API."""

    def __init__(
        self,
        player: Player,
        http: TestClient,
        username: str,
        client_id: str,
        device_id: str | None = None,
        name: str | None = None,
        volume: float | None = 1.0,
        kind: str = "desktop",
    ) -> None:
        self.player = player
        self.http = http
        self.id = client_id
        self.user_id = player.user_id(username)
        self.registration = Registration(
            client_id, device_id or f"device-{client_id}", name or f"Browser {client_id}", kind, volume
        )
        self.answers = True
        self.connect()
        player.browsers.append(self)

    def connect(self) -> None:
        self.connection = self.player.hub.connect(self.user_id, registration=self.registration)
        self.events = self.connection.subscriber

    def disconnect(self) -> None:
        self.answers = False
        self.player.bus.unsubscribe(self.events)
        self.player.hub.disconnect(self.connection)

    def alive(self) -> dict[str, Any]:
        return self.player.hub.alive(self.user_id, False, self.events.id)

    def session(self) -> dict[str, Any]:
        response = self.http.get("/api/player")
        assert response.status_code == 200
        return cast(dict[str, Any], response.json())

    def patch(self, *, base: int | None = None, automatic: bool = False, **changes: Any) -> Any:
        revision = base if base is not None else self.session()["revision"]
        return self.http.patch(
            "/api/player",
            json={
                "client_id": self.id,
                "base_revision": revision,
                "automatic": automatic,
                "changes": changes,
            },
        )

    def play(self, queue: Sequence[int], index: int = 0, **changes: Any) -> dict[str, Any]:
        response = self.patch(
            queue=list(queue),
            original_queue=None,
            index=index,
            context={"type": "tracks", "id": None},
            is_playing=True,
            position_ms=0,
            **changes,
        )
        assert response.status_code == 200, response.text
        return cast(dict[str, Any], response.json())

    def report(self, position_ms: int, *, revision: int | None = None, volume: float | None = 1.0) -> Any:
        if revision is None:
            revision = self.session()["position_revision"]
        return self.http.post(
            "/api/player/progress",
            json={
                "client_id": self.id,
                "position_revision": revision,
                "position_ms": position_ms,
                "duration_ms": 200000,
                "is_playing": True,
                "volume": volume,
            },
        )

    def transfer(self, kind: str, target: str) -> Any:
        return self.http.post("/api/player/transfer", json={"kind": kind, "id": target, "client_id": self.id})
