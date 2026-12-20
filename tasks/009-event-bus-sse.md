# 009 Event bus and SSE endpoint

Status: done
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

- [x] Event with `user_id=1` reaches subscriber (1, admin=False) and (2, admin=True), not (3, admin=False)
- [x] Event with `user_id=None` reaches all three
- [x] `publish` from a `threading.Thread` while the loop runs delivers the event (await `queue.get()` with a 1 s timeout)
- [x] Full queue: publishing 1001 events to one subscriber keeps 1000 and does not raise
- [x] `event_stream` yields `ServerSentEvent` with `event == "track"` and the data dict for a published event; after the
      generator is closed (`aclose()`), the subscriber is no longer registered
- [x] `GET /api/events` without login → 401 `not_authenticated`
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No WebSockets, no Redis, no `sse-starlette` (not a dependency).
- No own ping loop.

## Report

(written by the implementer)

### Changed files

- `backend/src/betterspotify/events.py` (new): `Event`, `EventPublisher` protocol, `Subscriber`, thread-safe `EventBus`
  (`bind_loop`, `subscribe`, `unsubscribe`, `publish` via `call_soon_threadsafe`, queue-full drop with warning) and
  `event_stream` that yields `ServerSentEvent`s and unsubscribes in `finally`.
- `backend/src/betterspotify/api/events.py` (new): `GET /api/events` with `response_class=EventSourceResponse`, depends on
  `current_user`, subscribes to `app.state.events` and delegates to `event_stream`.
- `backend/src/betterspotify/main.py`: `app.state.events = EventBus()` in `create_app`; `bind_loop` in `lifespan`.
- `backend/tests/test_events.py` (new): six tests, one per acceptance criterion except the two bus criteria covered by
  two tests; `anyio_backend` fixture returning `"asyncio"`.

### Check commands

- `scripts/check.sh`: green — backend ruff/mypy clean, backend 165 passed (1 deselected network), frontend tsc + 5 vitest
  tests + build ok.

### Acceptance criteria

- user_id=1 routing (owner + admins, not others): met — `test_user_event_reaches_owner_and_admins_not_others`.
- user_id=None broadcast: met — `test_broadcast_event_reaches_every_subscriber`.
- thread publish while loop runs: met — `test_publish_from_thread_while_loop_runs_delivers`, `asyncio.wait_for(..., 1.0)`.
- full queue: met — `test_full_queue_drops_extra_events_without_raising` (1001 published, qsize 1000, warning logged).
- event_stream yields and cleans up: met — `test_event_stream_yields_events_and_unsubscribes_on_close`; also verified
  end-to-end over real HTTP (below).
- 401 without login: met — `test_events_endpoint_requires_login`.
- `scripts/check.sh` green: met (see above).

### Deviations and open questions

- The task sketch has the endpoint return `EventSourceResponse(event_stream(...))`. FastAPI 0.165 does not support that:
  with `response_class=EventSourceResponse` the routing layer treats the endpoint's return value itself as the stream and
  fails with `'EventSourceResponse' object is not iterable` (verified). The endpoint is therefore an async generator that
  subscribes and delegates via `async for sse in event_stream(...)`. Verified end-to-end with a streaming TestClient
  request (manual, not added to the suite because the stream is infinite): response 200 `text/event-stream`, wire output
  `event: track` / `data: {"id": 1, ...}`, subscribers back to 0 after the response closes. `: ping` keep-alive comes from
  FastAPI itself, no own ping loop.
- `event_stream` keeps the spec signature `-> AsyncIterator[ServerSentEvent]`; the test casts to `AsyncGenerator` to call
  `aclose()` (mypy has no `aclose` on `AsyncIterator`).
- `publish` wraps everything in try/except and logs, per the "never raises" requirement; a closed/unrunning bound loop
  silently drops the event instead of raising.

## Review

### Round 1 (DeepSeek, 2025-12-20)
Checks: scripts/check.sh green, backend 165 passed (1 deselected network), frontend 5 passed, ruff/mypy/tsc/build clean
