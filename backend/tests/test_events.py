"""Event bus and SSE endpoint (SPEC appendix B "Events")."""

import asyncio
import threading
from collections.abc import AsyncGenerator
from typing import cast

import pytest
from fastapi.sse import ServerSentEvent
from fastapi.testclient import TestClient

from betterspotify.events import Event, EventBus, Subscriber, changed, event_stream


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


@pytest.mark.anyio
async def test_full_queue_ends_the_stream_instead_of_losing_events() -> None:
    bus = EventBus()
    subscriber = bus.subscribe(1, is_admin=False)
    other = bus.subscribe(2, is_admin=False)

    for index in range(1000):
        bus.publish(Event(type="track", data={"id": index}))
        other.queue.get_nowait()
    assert subscriber.queue.qsize() == 1000
    bus.publish(Event(type="track", data={"id": 1000}))

    assert [sse async for sse in event_stream(bus, subscriber)] == []
    assert bus.stream(subscriber.id, 1) is None
    # The next stream tells the client that it missed something.
    assert bus.versions(1, is_admin=False)["library"] == 1001
    assert [event.data for event in drain(other)] == [{"id": 1000}]


def test_versions_count_what_a_user_may_see() -> None:
    bus = EventBus()
    bus.publish(changed("likes", 1))
    bus.publish(changed("playlists"))
    bus.publish(Event(type="job", data={}, user_id=1))
    bus.publish(Event(type="player", data={}, user_id=1, private=True))

    def nonzero(user_id: int, is_admin: bool) -> dict[str, int]:
        return {topic: count for topic, count in bus.versions(user_id, is_admin).items() if count}

    assert nonzero(1, False) == {"likes": 1, "playlists": 1, "jobs": 1}
    assert nonzero(2, False) == {"playlists": 1}
    assert nonzero(3, True) == {"playlists": 1, "jobs": 1}


@pytest.mark.anyio
async def test_events_of_a_topic_carry_its_version() -> None:
    bus = EventBus()
    subscriber = bus.subscribe(1, is_admin=False)
    stream = cast("AsyncGenerator[ServerSentEvent, None]", event_stream(bus, subscriber))
    bus.publish(changed("likes", 1, by="phone", track_id=5, liked=True))
    sse = await anext(stream)
    assert (sse.event, sse.id) == ("changed", "likes:1")
    assert sse.data == {"topic": "likes", "by": "phone", "track_id": 5, "liked": True}
    bus.publish(Event(type="track", data={"id": 5}))
    assert (await anext(stream)).id == "library:1"
    bus.publish(Event(type="player", data={}, user_id=1, private=True))
    assert (await anext(stream)).id is None
    await stream.aclose()


@pytest.mark.anyio
async def test_a_busy_stream_still_pings() -> None:
    bus = EventBus()
    subscriber = bus.subscribe(1, is_admin=False)
    stream = cast("AsyncGenerator[ServerSentEvent, None]", event_stream(bus, subscriber, 0.05))
    assert (await anext(stream)).event == "ping"
    seen: list[str | None] = []
    for _ in range(20):
        bus.publish(Event(type="track", data={"id": 1}))
        seen.append((await anext(stream)).event)
        await asyncio.sleep(0.01)
    assert {"ping", "track"} <= set(seen)
    await stream.aclose()


def test_closing_the_streams_of_one_login() -> None:
    bus = EventBus()
    phone = bus.subscribe(1, is_admin=False, session_id="phone")
    pc = bus.subscribe(1, is_admin=False, session_id="pc")
    bus.close_sessions({"phone"})
    assert [event.type for event in drain(phone)] == ["_close"]
    assert drain(pc) == []
    bus.close_streams(1, except_session="pc")
    assert drain(pc) == []
    bus.close_streams(1)
    assert [event.type for event in drain(pc)] == ["_close"]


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
