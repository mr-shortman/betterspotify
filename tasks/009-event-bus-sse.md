# 009 Event bus and SSE endpoint

Status: open
Depends on: 003
Milestone: M1

## Goal

The server can push job progress and track changes to logged-in browsers over Server-Sent Events. Code running in worker
threads can publish events safely.

## Background

- SPEC appendix B "Events": event types `job`, `job_item`, `track`, who receives what, `: ping` keep-alive.
- FastAPI has native SSE: `from fastapi.sse import EventSourceResponse, ServerSentEvent`; an endpoint with
  `response_class=EventSourceResponse` that is an async generator yields `ServerSentEvent(event=..., data=...)`. FastAPI
  inserts `: ping` keep-alive comments by itself while the generator waits, so no own ping loop is needed.
- Delivery rule: `user_id is None` → every subscriber; otherwise subscribers with that user id **and** all admin
  subscribers.
- `publish` is called from worker threads (task 012). It must hand the event to the event loop with
  `loop.call_soon_threadsafe` when called outside the loop thread. Each subscriber has an `asyncio.Queue(maxsize=1000)`;
  when a queue is full the event is dropped for that subscriber and a warning is logged.
- Testing a never-ending HTTP stream with TestClient blocks, so test the bus and the stream generator directly with
  `pytest.mark.anyio` (anyio's pytest plugin is installed with Starlette; add an `anyio_backend` fixture returning
  `"asyncio"` in the test file).

## Files

- `backend/src/betterspotify/events.py` (new):
  ```python
  @dataclass(frozen=True)
  class Event:
      type: str                      # "job" | "job_item" | "track"
      data: dict[str, Any]
      user_id: int | None = None     # None = everyone

  class EventPublisher(Protocol):              # what producers (worker, endpoints) depend on
      def publish(self, event: Event) -> None: ...

  class Subscriber:
      user_id: int
      is_admin: bool
      queue: asyncio.Queue[Event]

  class EventBus:
      def bind_loop(self, loop: asyncio.AbstractEventLoop) -> None: ...
      def subscribe(self, user_id: int, is_admin: bool) -> Subscriber: ...
      def unsubscribe(self, subscriber: Subscriber) -> None: ...
      def publish(self, event: Event) -> None: ...     # thread-safe, never raises; no bound loop → deliver directly

  async def event_stream(bus: EventBus, subscriber: Subscriber) -> AsyncIterator[ServerSentEvent]: ...
      # yields ServerSentEvent(event=e.type, data=e.data) forever; unsubscribes in `finally`
  ```
- `backend/src/betterspotify/api/events.py` (new): `GET /api/events`, `response_class=EventSourceResponse`, depends on
  `current_user`, subscribes and delegates to `event_stream`
- `backend/src/betterspotify/main.py`: `app.state.events = EventBus()` in `create_app`; in `lifespan`
  `app.state.events.bind_loop(asyncio.get_running_loop())`
- `backend/tests/test_events.py` (new)

## Acceptance criteria

- [ ] Event with `user_id=1` reaches subscriber (1, admin=False) and (2, admin=True), not (3, admin=False)
- [ ] Event with `user_id=None` reaches all three
- [ ] `publish` from a `threading.Thread` while the loop runs delivers the event (await `queue.get()` with a 1 s timeout)
- [ ] Full queue: publishing 1001 events to one subscriber keeps 1000 and does not raise
- [ ] `event_stream` yields `ServerSentEvent` with `event == "track"` and the data dict for a published event; after the
      generator is closed (`aclose()`), the subscriber is no longer registered
- [ ] `GET /api/events` without login → 401 `not_authenticated`
- [ ] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No WebSockets, no Redis, no `sse-starlette` (not a dependency).
- No own ping loop.

## Report

(written by the implementer)

## Review

(written by the reviewer)
