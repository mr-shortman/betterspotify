"""Server-Sent Events endpoint (SPEC appendix B "Events")."""

import asyncio
from collections.abc import AsyncIterator
from typing import Annotated, Literal

import anyio
from fastapi import APIRouter, Depends, Query, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.sse import EventSourceResponse, ServerSentEvent
from sqlalchemy.orm import Session

from betterspotify.db import get_db
from betterspotify.events import EventBus, Subscriber, event_stream
from betterspotify.models import User
from betterspotify.player import PlayerHub
from betterspotify.security import current_user

router = APIRouter(prefix="/api", tags=["events"])


@router.get("/events", response_class=EventSourceResponse)
async def events(
    request: Request,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
    client_id: Annotated[str | None, Query(min_length=1, max_length=64)] = None,
    device_id: Annotated[str | None, Query(min_length=1, max_length=64)] = None,
    name: Annotated[str, Query(min_length=1, max_length=50)] = "Web",
    client_type: Annotated[Literal["desktop", "phone", "tablet"], Query(alias="type")] = "desktop",
    volume: Annotated[float | None, Query(ge=0, le=1)] = None,
) -> AsyncIterator[ServerSentEvent]:
    """With a `client_id` the connection also registers this page as a playback device (SPEC §5.2)."""
    bus: EventBus = request.app.state.events
    player: PlayerHub = request.app.state.player
    user_id, is_admin = user.id, user.role == "admin"
    # The stream stays open for hours; it must not keep a database connection for that long.
    db.close()
    subscriber: Subscriber = bus.subscribe(user_id, is_admin, client_id)
    client = None
    try:
        if client_id is not None:
            # Shielded: a cancelled registration would leave the page online forever.
            with anyio.CancelScope(shield=True):
                client = await run_in_threadpool(
                    player.connect, user_id, client_id, device_id, name, client_type, volume
                )
        async for sse in event_stream(bus, subscriber):
            yield sse
    finally:
        bus.unsubscribe(subscriber)
        if client is not None:
            asyncio.get_running_loop().run_in_executor(None, player.disconnect, client)
