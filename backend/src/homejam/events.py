"""In-process event bus for server-sent events.

Producers (endpoints, worker threads) publish `Event`s; logged-in clients receive them through
`event_stream`. `publish` may be called from any thread: when a loop is bound and the caller is not
the loop thread, the event is handed to the loop with `call_soon_threadsafe`.

No event is lost silently: when the queue of a subscriber is full its stream ends, and the `sync` event of
the next one tells the client which topics changed. For that the bus counts the changes of every topic.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import secrets
import threading
from collections import Counter, defaultdict
from collections.abc import AsyncIterator, Callable
from dataclasses import dataclass
from typing import Any, Literal, Protocol

from fastapi import Request
from fastapi.sse import ServerSentEvent
from sqlalchemy import event as sqlalchemy_event
from sqlalchemy.orm import Session, sessionmaker

from homejam.models import Track

logger = logging.getLogger(__name__)

QUEUE_MAXSIZE = 1000
# Clients answer this event with `POST /api/events/alive`.
PING_INTERVAL_S = 20
# Internal event that ends the streams it is delivered to; never sent to a client.
CLOSE_EVENT = "_close"
CLIENT_ID_HEADER = "x-client-id"
_WAITING = "events_after_commit"

Topic = Literal[
    "library", "playlists", "likes", "history", "me", "devices", "jobs", "spotify_imports", "uploads", "radio"
]
TOPICS: tuple[Topic, ...] = (
    "library",
    "playlists",
    "likes",
    "history",
    "me",
    "devices",
    "jobs",
    "spotify_imports",
    "uploads",
    "radio",
)
# Events that carry the changed data themselves.
_TOPIC_OF_TYPE: dict[str, Topic] = {
    "track": "library",
    "job": "jobs",
    "job_item": "jobs",
    "spotify_import": "spotify_imports",
    "spotify_import_track": "spotify_imports",
}


@dataclass(frozen=True)
class Event:
    type: str  # "job" | "job_item" | "track" | "player" | "changed" | ...
    data: dict[str, Any]
    user_id: int | None = None  # None = everyone
    private: bool = False  # only the user's own clients, admins do not get it
    only_client: str | None = None
    skip_client: str | None = None
    skip_user: int | None = None  # with `user_id` None: everyone but this user

    @property
    def topic(self) -> Topic | None:
        topic: Topic | None = self.data["topic"] if self.type == "changed" else _TOPIC_OF_TYPE.get(self.type)
        return topic


def changed(topic: Topic, user_id: int | None = None, by: str | None = None, **extra: Any) -> Event:
    """Data of a topic changed. With `user_id` only this user hears of it."""
    return Event("changed", {"topic": topic, "by": by, **extra}, user_id=user_id, private=user_id is not None)


def track_event(track: Track) -> Event:
    """The new status of a track, for everybody who sees it. With what the queue of a player shows of it."""
    color = None
    if track.cover_hue is not None and track.cover_saturation is not None:
        color = {"hue": track.cover_hue, "saturation": track.cover_saturation}
    data = {"id": track.id, "youtube_id": track.youtube_id, "status": track.status}
    if track.source_audio and track.status == "ready":
        data["source_audio"] = track.source_audio
    return Event(
        "track",
        {**data, "cover_id": track.cover_id, "cover_color": color},
        user_id=track.private_to,
        private=track.private_to is not None,
    )


def track_deleted_event(
    track_id: int, youtube_id: str, private_to: int | None = None, skip_user: int | None = None
) -> Event:
    return Event(
        "track",
        {"id": track_id, "youtube_id": youtube_id, "status": "deleted"},
        user_id=private_to,
        private=private_to is not None,
        skip_user=skip_user,
    )


def publish_changed(request: Request, topic: Topic, user_id: int | None = None, **extra: Any) -> None:
    """`changed` for a request; the client that sent it is named in `by`, it updated its data itself."""
    bus: EventBus = request.app.state.events
    bus.publish(changed(topic, user_id, request.headers.get(CLIENT_ID_HEADER), **extra))


def publish_after_commit(db: Session, *events: Event) -> None:
    """For changes that happen on the way of another one, like a song that is kept because it is liked:
    whoever commits does not have to know about them."""
    db.info.setdefault(_WAITING, []).extend(events)


def publish_on_commit(factory: sessionmaker[Session], bus: EventPublisher) -> None:
    """Make the sessions of `factory` publish what `publish_after_commit` left in them."""

    def publish(db: Session) -> None:
        for event in db.info.pop(_WAITING, ()):
            bus.publish(event)

    def forget(db: Session) -> None:
        db.info.pop(_WAITING, None)

    sqlalchemy_event.listen(factory, "after_commit", publish)
    sqlalchemy_event.listen(factory, "after_rollback", forget)


class EventPublisher(Protocol):
    """What producers (worker, endpoints) depend on."""

    def publish(self, event: Event) -> None: ...


class Subscriber:
    def __init__(
        self, user_id: int, is_admin: bool, client_id: str | None = None, session_id: str | None = None
    ) -> None:
        self.id = secrets.token_hex(8)
        self.user_id = user_id
        self.is_admin = is_admin
        self.client_id = client_id
        # The login this stream belongs to.
        self.session_id = session_id
        self.queue: asyncio.Queue[Event] = asyncio.Queue(maxsize=QUEUE_MAXSIZE)


class EventBus:
    def __init__(self) -> None:
        self._subscribers: list[Subscriber] = []
        # Reentrant: `first` of `subscribe` reads the versions.
        self._lock = threading.RLock()
        self._loop: asyncio.AbstractEventLoop | None = None
        # How often a topic changed: for everyone, for single users, and what admins see of other users.
        self._for_all: Counter[str] = Counter()
        self._for_user: defaultdict[int, Counter[str]] = defaultdict(Counter)
        self._for_admins: Counter[str] = Counter()

    def bind_loop(self, loop: asyncio.AbstractEventLoop) -> None:
        self._loop = loop

    def subscribe(
        self,
        user_id: int,
        is_admin: bool,
        client_id: str | None = None,
        session_id: str | None = None,
        first: Callable[[Subscriber], Event] | None = None,
    ) -> Subscriber:
        """`first` makes the event that comes before all others. Every change is either known to it or
        delivered after it."""
        subscriber = Subscriber(user_id, is_admin, client_id, session_id)
        with self._lock:
            if first is not None:
                subscriber.queue.put_nowait(first(subscriber))
            self._subscribers.append(subscriber)
        return subscriber

    def unsubscribe(self, subscriber: Subscriber) -> None:
        with self._lock, contextlib.suppress(ValueError):
            self._subscribers.remove(subscriber)

    def stream(self, stream_id: str, user_id: int) -> Subscriber | None:
        with self._lock:
            return next((s for s in self._subscribers if s.id == stream_id and s.user_id == user_id), None)

    # --- versions -----------------------------------------------------------------------------------

    def versions(self, user_id: int, is_admin: bool) -> dict[str, int]:
        with self._lock:
            return {topic: self._version(topic, user_id, is_admin) for topic in TOPICS}

    def _version(self, topic: str, user_id: int, is_admin: bool) -> int:
        own = self._for_user[user_id][topic] if user_id in self._for_user else 0
        return self._for_all[topic] + own + (self._for_admins[topic] if is_admin else 0)

    def _count(self, event: Event) -> None:
        topic = event.topic
        if topic is None:
            return
        with self._lock:
            if event.user_id is None:
                self._for_all[topic] += 1
                return
            self._for_user[event.user_id][topic] += 1
            if not event.private:
                self._for_admins[topic] += 1

    def _event_id(self, event: Event, subscriber: Subscriber) -> str | None:
        """`topic:version`, so that the client knows how far its data is."""
        if event.topic is None:
            return None
        with self._lock:
            version = self._version(event.topic, subscriber.user_id, subscriber.is_admin)
        return f"{event.topic}:{version}"

    # --- delivery -----------------------------------------------------------------------------------

    def _recipients(self, event: Event) -> list[Subscriber]:
        with self._lock:
            if event.user_id is None:
                return [
                    s for s in self._subscribers if event.skip_user is None or s.user_id != event.skip_user
                ]
            return [
                subscriber
                for subscriber in self._subscribers
                if (subscriber.user_id == event.user_id or (subscriber.is_admin and not event.private))
                and (event.only_client is None or subscriber.client_id == event.only_client)
                and (event.skip_client is None or subscriber.client_id != event.skip_client)
            ]

    def _deliver(self, event: Event) -> None:
        for subscriber in self._recipients(event):
            try:
                subscriber.queue.put_nowait(event)
            except asyncio.QueueFull:
                logger.warning(
                    "Closing the stream of subscriber %s: queue full at %s event",
                    subscriber.user_id,
                    event.type,
                )
                self._end(subscriber)

    def _end(self, subscriber: Subscriber) -> None:
        """End the stream after the queued events. A full queue is dropped: `sync` replaces it."""
        self.unsubscribe(subscriber)
        if subscriber.queue.full():
            while not subscriber.queue.empty():
                subscriber.queue.get_nowait()
        subscriber.queue.put_nowait(Event(type=CLOSE_EVENT, data={}))

    def _on_loop(self, run: Callable[[], None]) -> None:
        """No bound loop, or the caller is the loop thread: run directly; otherwise on the loop."""
        loop = self._loop
        try:
            running = asyncio.get_running_loop()
        except RuntimeError:
            running = None
        if loop is not None and running is not loop:
            loop.call_soon_threadsafe(run)
        else:
            run()

    def publish(self, event: Event) -> None:
        """Thread-safe and never raises."""
        try:
            self._count(event)
            self._on_loop(lambda: self._deliver(event))
        except Exception:
            logger.exception("Failed to publish %s event", event.type)

    def close_where(self, condition: Callable[[Subscriber], bool]) -> None:
        """End every open stream that meets the condition."""

        def close() -> None:
            with self._lock:
                closing = [subscriber for subscriber in self._subscribers if condition(subscriber)]
            for subscriber in closing:
                self._end(subscriber)

        try:
            self._on_loop(close)
        except Exception:
            logger.exception("Failed to close event streams")

    def close_streams(self, user_id: int, except_session: str | None = None) -> None:
        """End the open streams of `user_id`, except those of one login."""
        self.close_where(
            lambda subscriber: (
                subscriber.user_id == user_id
                and (except_session is None or subscriber.session_id != except_session)
            )
        )

    def close_sessions(self, session_ids: set[str]) -> None:
        """End the streams of logins that no longer exist."""
        if session_ids:
            self.close_where(lambda subscriber: subscriber.session_id in session_ids)


async def event_stream(
    bus: EventBus, subscriber: Subscriber, ping_interval_s: float | None = None
) -> AsyncIterator[ServerSentEvent]:
    """The events of a subscriber; with `ping_interval_s` also a `ping`, no matter how busy the stream is."""
    loop = asyncio.get_running_loop()
    next_ping = loop.time() + ping_interval_s if ping_interval_s is not None else None
    try:
        while True:
            event: Event | None = None
            if next_ping is None:
                event = await subscriber.queue.get()
            elif (timeout := next_ping - loop.time()) > 0:
                with contextlib.suppress(TimeoutError):
                    event = await asyncio.wait_for(subscriber.queue.get(), timeout)
            if event is None:
                assert ping_interval_s is not None
                next_ping = loop.time() + ping_interval_s
                yield ServerSentEvent(event="ping", data={})
                continue
            if event.type == CLOSE_EVENT:
                return
            yield ServerSentEvent(event=event.type, data=event.data, id=bus._event_id(event, subscriber))
    finally:
        bus.unsubscribe(subscriber)
