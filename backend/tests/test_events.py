"""Event bus and SSE endpoint (SPEC appendix B "Events")."""

import asyncio
import threading
from collections.abc import AsyncGenerator
from typing import cast

import pytest
from fastapi.sse import ServerSentEvent
from fastapi.testclient import TestClient

from betterspotify.events import Event, EventBus, Subscriber, event_stream


@pytest.fixture
def anyio_backend() -> str:
    return "asyncio"


def drain(subscriber: Subscriber) -> list[Event]:
    events: list[Event] = []
    while True:
        try:
            events.append(subscriber.queue.get_nowait())
        except asyncio.QueueEmpty:
            return events


def test_user_event_reaches_owner_and_admins_not_others() -> None:
    bus = EventBus()
    subscriber_1 = bus.subscribe(1, is_admin=False)
    subscriber_2 = bus.subscribe(2, is_admin=True)
    subscriber_3 = bus.subscribe(3, is_admin=False)

    bus.publish(Event(type="job", data={"job_id": 7}, user_id=1))

    assert [event.type for event in drain(subscriber_1)] == ["job"]
    assert [event.type for event in drain(subscriber_2)] == ["job"]
    assert drain(subscriber_3) == []


def test_private_event_reaches_only_the_user() -> None:
    bus = EventBus()
    owner = bus.subscribe(1, is_admin=False, client_id="a")
    other_page = bus.subscribe(1, is_admin=False, client_id="b")
    admin = bus.subscribe(2, is_admin=True)

    bus.publish(Event(type="player", data={}, user_id=1, private=True))
    bus.publish(Event(type="player_volume", data={}, user_id=1, private=True, skip_client="a"))
    bus.publish(Event(type="devices", data={}, user_id=1, private=True, only_client="a"))

    assert [event.type for event in drain(owner)] == ["player", "devices"]
    assert [event.type for event in drain(other_page)] == ["player", "player_volume"]
    assert drain(admin) == []


@pytest.mark.anyio
async def test_close_streams_ends_the_stream() -> None:
    bus = EventBus()
    subscriber = bus.subscribe(1, is_admin=False)
    bus.close_streams(1)
    assert [sse async for sse in event_stream(bus, subscriber)] == []


def test_broadcast_event_reaches_every_subscriber() -> None:
    bus = EventBus()
    subscribers = [bus.subscribe(user_id, is_admin=False) for user_id in (1, 2, 3)]

    bus.publish(Event(type="track", data={"id": 5, "youtube_id": "abc", "status": "ready"}))

    for subscriber in subscribers:
        events = drain(subscriber)
        assert len(events) == 1
        assert events[0].type == "track"
        assert events[0].data == {"id": 5, "youtube_id": "abc", "status": "ready"}


@pytest.mark.anyio
async def test_publish_from_thread_while_loop_runs_delivers() -> None:
    bus = EventBus()
    loop = asyncio.get_running_loop()
    bus.bind_loop(loop)
    subscriber = bus.subscribe(9, is_admin=False)
    delivered = threading.Event()

    def worker() -> None:
        bus.publish(Event(type="job_item", data={"job_id": 1, "item": {"id": 2}}))
        delivered.set()

    thread = threading.Thread(target=worker)
    thread.start()
    event = await asyncio.wait_for(subscriber.queue.get(), timeout=1.0)
    thread.join(timeout=1.0)

    assert delivered.is_set()
    assert event.type == "job_item"
    assert event.data == {"job_id": 1, "item": {"id": 2}}


def test_full_queue_drops_extra_events_without_raising() -> None:
    bus = EventBus()
    subscriber = bus.subscribe(1, is_admin=False)

    for index in range(1001):
        bus.publish(Event(type="track", data={"id": index}))

    assert subscriber.queue.qsize() == 1000


@pytest.mark.anyio
async def test_event_stream_yields_events_and_unsubscribes_on_close() -> None:
    bus = EventBus()
    subscriber = bus.subscribe(1, is_admin=False)
    stream = cast("AsyncGenerator[ServerSentEvent, None]", event_stream(bus, subscriber))

    bus.publish(Event(type="track", data={"id": 3, "youtube_id": "xyz", "status": "ready"}))
    sse = await anext(stream)
    assert sse.event == "track"
    assert sse.data == {"id": 3, "youtube_id": "xyz", "status": "ready"}

    await stream.aclose()

    bus.publish(Event(type="track", data={"id": 4}))
    assert subscriber.queue.qsize() == 0


def test_events_endpoint_requires_login(client: TestClient) -> None:
    response = client.get("/api/events")
    assert response.status_code == 401
    assert response.json()["error"]["code"] == "not_authenticated"
