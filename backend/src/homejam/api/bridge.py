"""Protocol between the server and a bridge in a home network.

Authentication is only the bearer token of the bridge, so the prefix is exempt from the Origin check."""

import asyncio
from collections.abc import AsyncIterator
from typing import Annotated, Literal

import anyio
from fastapi import APIRouter, Depends, Path, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse
from fastapi.sse import EventSourceResponse, ServerSentEvent
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from homejam.api.covers import cover_response
from homejam.api.player import get_player
from homejam.api.tracks import stream_response
from homejam.db import get_db
from homejam.events import EventBus, event_stream
from homejam.models import Bridge
from homejam.player import PlayerHub
from homejam.security import token_bridge

router = APIRouter(prefix="/api/bridge", tags=["bridge"])
MAX_ID = 2**63 - 1


class OutputIn(BaseModel):
    external_id: str = Field(min_length=1, max_length=200)
    kind: Literal["local", "cast", "sonos", "dlna", "snapcast"]
    name: str = Field(min_length=1, max_length=200)
    model: str | None = Field(default=None, max_length=200)
    is_group: bool = False
    volume: float | None = Field(default=None, ge=0, le=1)
    # Whether it goes on to the next track by itself, and lets two tracks overlap. Older bridges do neither.
    follows: bool = False
    fades: bool = False


class ReportIn(BaseModel):
    external_id: str
    # null: nothing loaded by the server, only the volume counts.
    play_id: str | None
    status: Literal["playing", "paused", "ended", "error", "taken_over"]
    position_ms: int = Field(default=0, ge=0, le=MAX_ID)
    duration_ms: int | None = Field(default=None, ge=0, le=MAX_ID)
    volume: float | None = Field(default=None, ge=0, le=1)


@router.get("/events", response_class=EventSourceResponse)
async def bridge_events(
    request: Request,
    bridge: Bridge = Depends(token_bridge),
    db: Session = Depends(get_db),
) -> AsyncIterator[ServerSentEvent]:
    bus: EventBus = request.app.state.bridge_events
    player: PlayerHub = request.app.state.player
    bridge_id = bridge.id
    # The stream stays open for days; it must not keep a database connection for that long.
    db.close()
    bus.close_streams(bridge_id)
    subscriber = bus.subscribe(bridge_id, is_admin=False)
    connection = None
    try:
        # Shielded: a cancelled registration would leave the bridge online forever.
        with anyio.CancelScope(shield=True):
            connection = await run_in_threadpool(player.outputs.connect, bridge_id)
        # The bridge reports what it plays only after this line: from now on it is known to be connected.
        yield ServerSentEvent(comment="connected")
        async for sse in event_stream(bus, subscriber):
            yield sse
    finally:
        bus.unsubscribe(subscriber)
        if connection is not None:
            asyncio.get_running_loop().run_in_executor(None, player.outputs.disconnect, connection)


@router.put("/outputs", status_code=204)
def put_outputs(
    body: Annotated[list[OutputIn], Field(max_length=200)],
    bridge: Bridge = Depends(token_bridge),
    player: PlayerHub = Depends(get_player),
) -> None:
    """The complete list, after the reports of all running outputs when the bridge (re)connects."""
    player.outputs.set_outputs(bridge.id, [output.model_dump() for output in body])


@router.post("/report", status_code=204)
def report(
    body: ReportIn,
    bridge: Bridge = Depends(token_bridge),
    player: PlayerHub = Depends(get_player),
) -> None:
    player.outputs.report(
        bridge.id,
        body.external_id,
        body.play_id,
        body.status,
        body.position_ms,
        body.duration_ms,
        body.volume,
    )


@router.get("/tracks/{track_id}/stream")
def bridge_stream(
    request: Request,
    track_id: int = Path(..., ge=0, le=MAX_ID),
    bridge: Bridge = Depends(token_bridge),
    db: Session = Depends(get_db),
    player: PlayerHub = Depends(get_player),
) -> FileResponse:
    return stream_response(db, request.app.state.settings, track_id, player.outputs.listeners(bridge.id))


@router.get("/covers/{youtube_id}")
def bridge_cover(
    youtube_id: str,
    request: Request,
    size: int = 600,
    bridge: Bridge = Depends(token_bridge),
    db: Session = Depends(get_db),
    player: PlayerHub = Depends(get_player),
) -> FileResponse:
    listeners = player.outputs.listeners(bridge.id)
    return cover_response(db, request.app.state.settings, youtube_id, size, listeners)
