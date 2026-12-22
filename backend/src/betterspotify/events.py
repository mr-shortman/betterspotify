"""In-process event bus for server-sent events (SPEC appendix B "Events").

Producers (endpoints, worker threads) publish `Event`s; logged-in browsers receive them through
`event_stream`. `publish` may be called from any thread: when a loop is bound and the caller is not
the loop thread, the event is handed to the loop with `call_soon_threadsafe`. Each subscriber has a
bounded queue; when it is full the event is dropped for that subscriber and a warning is logged.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import threading
from collections.abc import AsyncIterator
from dataclasses import dataclass
from typing import Any, Protocol

from fastapi.sse import ServerSentEvent

logger = logging.getLogger(__name__)

QUEUE_MAXSIZE = 1000
# Internal event that ends the streams it is delivered to; never sent to a client.
CLOSE_EVENT = "_close"


@dataclass(frozen=True)
class Event:
    type: str  # "job" | "job_item" | "track" | "player" | ...
    data: dict[str, Any]
    user_id: int | None = None  # None = everyone
    private: bool = False  # only the user's own clients, admins do not get it
    only_client: str | None = None
    skip_client: str | None = None


class EventPublisher(Protocol):
    """What producers (worker, endpoints) depend on."""

    def publish(self, event: Event) -> None: ...


class Subscriber:
    def __init__(self, user_id: int, is_admin: bool, client_id: str | None = None) -> None:
        self.user_id = user_id
        self.is_admin = is_admin
        self.client_id = client_id
        self.queue: asyncio.Queue[Event] = asyncio.Queue(maxsize=QUEUE_MAXSIZE)


class EventBus:
    def __init__(self) -> None:
        self._subscribers: list[Subscriber] = []
        self._lock = threading.Lock()
        self._loop: asyncio.AbstractEventLoop | None = None

    def bind_loop(self, loop: asyncio.AbstractEventLoop) -> None:
        self._loop = loop

    def subscribe(self, user_id: int, is_admin: bool, client_id: str | None = None) -> Subscriber:
        subscriber = Subscriber(user_id, is_admin, client_id)
        with self._lock:
            self._subscribers.append(subscriber)
        return subscriber

    def unsubscribe(self, subscriber: Subscriber) -> None:
        with self._lock, contextlib.suppress(ValueError):
            self._subscribers.remove(subscriber)

    def _recipients(self, event: Event) -> list[Subscriber]:
        with self._lock:
            if event.user_id is None:
                return list(self._subscribers)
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
                    "Dropping %s event for subscriber %s: queue full", event.type, subscriber.user_id
                )

    def publish(self, event: Event) -> None:
        """Thread-safe and never raises: no bound loop, or the caller is the loop thread, deliver
        directly; otherwise hand the event to the loop."""
        try:
            loop = self._loop
            try:
                running = asyncio.get_running_loop()
            except RuntimeError:
                running = None
            if loop is not None and running is not loop:
                loop.call_soon_threadsafe(self._deliver, event)
            else:
                self._deliver(event)
        except Exception:
            logger.exception("Failed to publish %s event", event.type)

    def close_streams(self, user_id: int) -> None:
        """End every open stream of `user_id`; the generator unsubscribes itself."""
        self.publish(Event(type=CLOSE_EVENT, data={}, user_id=user_id, private=True))


async def event_stream(bus: EventBus, subscriber: Subscriber) -> AsyncIterator[ServerSentEvent]:
    try:
        while True:
            event = await subscriber.queue.get()
            if event.type == CLOSE_EVENT:
                return
            yield ServerSentEvent(event=event.type, data=event.data)
    finally:
        bus.unsubscribe(subscriber)
