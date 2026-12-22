"""Server-Sent Events endpoint and the answer to its pings."""

import asyncio
from collections.abc import AsyncIterator
from typing import Annotated, Any, Literal

import anyio
from fastapi import APIRouter, Depends, Query, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.sse import EventSourceResponse, ServerSentEvent
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from betterspotify.api.player import get_player
from betterspotify.db import get_db
from betterspotify.events import PING_INTERVAL_S, EventBus, event_stream
from betterspotify.models import User, UserSession
from betterspotify.player import PlayerHub, Registration
from betterspotify.security import current_session, current_user

router = APIRouter(prefix="/api", tags=["events"])


class AliveIn(BaseModel):
    stream_id: str = Field(max_length=64)


class AliveOut(BaseModel):
    epoch: str
    seq: int
    party_seq: int
    versions: dict[str, int]


@router.get("/events", response_class=EventSourceResponse)
async def events(
    request: Request,
    user: User = Depends(current_user),
    session: UserSession = Depends(current_session),
    db: Session = Depends(get_db),
    client_id: Annotated[str | None, Query(min_length=1, max_length=64)] = None,
    device_id: Annotated[str | None, Query(min_length=1, max_length=64)] = None,
    name: Annotated[str, Query(min_length=1, max_length=50)] = "Web",
    client_type: Annotated[Literal["desktop", "phone", "tablet"], Query(alias="type")] = "desktop",
    volume: Annotated[float | None, Query(ge=0, le=1)] = None,
    party: bool = False,
) -> AsyncIterator[ServerSentEvent]:
    """The first event is `sync`. With a `client_id` the connection also registers this page as a playback
    device."""
    bus: EventBus = request.app.state.events
    player: PlayerHub = request.app.state.player
    user_id, is_admin, session_id = user.id, user.role == "admin", session.id
    # The stream stays open for hours; it must not keep a database connection for that long.
    db.close()
    registration = None
    if client_id is not None:
        registration = Registration(client_id, device_id, name, client_type, volume, party)
    connection = None
    try:
        # Shielded: a cancelled registration would leave the page online forever.
        with anyio.CancelScope(shield=True):
            connection = await run_in_threadpool(player.connect, user_id, is_admin, session_id, registration)
        if connection is None:
            return
        async for sse in event_stream(bus, connection.subscriber, PING_INTERVAL_S):
            yield sse
    finally:
        if connection is not None:
            bus.unsubscribe(connection.subscriber)
            asyncio.get_running_loop().run_in_executor(None, player.disconnect, connection)


@router.post("/events/alive", response_model=AliveOut)
def alive(
    body: AliveIn, user: User = Depends(current_user), player: PlayerHub = Depends(get_player)
) -> dict[str, Any]:
    """The answer to a `ping`. 410 `stream_gone` tells the client to connect again."""
    return player.alive(user.id, user.role == "admin", body.stream_id)
