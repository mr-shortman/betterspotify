"""Player session endpoints (SPEC §5.2, appendix B "Player")."""

from __future__ import annotations

from collections.abc import Callable, Coroutine
from typing import Any, Literal

from fastapi import APIRouter, Depends, Request, Response
from fastapi.routing import APIRoute
from pydantic import BaseModel, Field

from betterspotify.errors import AppError
from betterspotify.models import User
from betterspotify.player import PlayerHub
from betterspotify.security import current_user

# The queue is capped at 1000 track ids; the request body may not exceed 256 KB.
MAX_QUEUE = 1000
MAX_BODY_BYTES = 256 * 1024
MAX_ID = 2**63 - 1


class _BodyLimitRoute(APIRoute):
    """Reject oversized bodies from `content-length` before FastAPI parses or validates them."""

    def get_route_handler(self) -> Callable[[Request], Coroutine[Any, Any, Response]]:
        original = super().get_route_handler()

        async def route_handler(request: Request) -> Response:
            _reject_oversized_body(request)
            return await original(request)

        return route_handler


def _reject_oversized_body(request: Request) -> None:
    length = request.headers.get("content-length")
    if length is not None and length.isdecimal() and int(length) > MAX_BODY_BYTES:
        raise AppError(413, "too_large", "Request body too large")


router = APIRouter(prefix="/api/player", tags=["player"], route_class=_BodyLimitRoute)

ContextType = Literal["playlist", "album", "artist", "liked", "tracks", "search"]
RepeatMode = Literal["off", "all", "one"]
TrackIds = list[int]


class PlayerContext(BaseModel):
    type: ContextType | None = None
    id: int | None = None


class TargetOut(BaseModel):
    kind: Literal["client", "output"]
    id: str
    device_id: str | None
    name: str
    type: Literal["desktop", "phone", "tablet", "player", "cast", "sonos", "dlna", "snapcast"]
    volume: float | None


class PlayerSessionOut(BaseModel):
    revision: int
    queue_revision: int
    index: int
    track_id: int | None
    context: PlayerContext
    shuffle: bool
    repeat: RepeatMode
    is_playing: bool
    position_ms: int
    position_revision: int
    duration_ms: int | None
    active: TargetOut | None
    notice: Literal["target_lost", "taken_over", "play_blocked", "tracks_failed"] | None
    notice_name: str | None


class PlayerQueueOut(BaseModel):
    queue_revision: int
    queue: TrackIds
    original_queue: TrackIds | None


class PlayerChanges(BaseModel):
    """Only the fields present in the body change; `original_queue: null` is a value of its own."""

    queue: TrackIds = Field(default=[], max_length=MAX_QUEUE)
    original_queue: TrackIds | None = Field(default=None, max_length=MAX_QUEUE)
    index: int = Field(default=-1, ge=-1)
    context: PlayerContext = PlayerContext()
    shuffle: bool = False
    repeat: RepeatMode = "off"
    is_playing: bool = False
    position_ms: int = Field(default=0, ge=0, le=MAX_ID)


class PlayerPatch(BaseModel):
    client_id: str = Field(min_length=1, max_length=64)
    base_revision: int
    automatic: bool = False
    changes: PlayerChanges


class TransferIn(BaseModel):
    kind: Literal["client", "output"]
    id: str = Field(max_length=64)


class ProgressIn(BaseModel):
    client_id: str
    # The last jump the client knows; the position of an older one is ignored.
    position_revision: int
    position_ms: int = Field(ge=0, le=MAX_ID)
    duration_ms: int | None = Field(ge=0, le=MAX_ID)
    is_playing: bool
    volume: float | None = Field(ge=0, le=1)


class ClaimState(BaseModel):
    queue: TrackIds = Field(max_length=MAX_QUEUE)
    original_queue: TrackIds | None = Field(max_length=MAX_QUEUE)
    index: int = Field(ge=-1)
    context: PlayerContext
    shuffle: bool
    repeat: RepeatMode


class ClaimIn(BaseModel):
    client_id: str = Field(min_length=1, max_length=64)
    action_age_ms: int = Field(ge=0, le=MAX_ID)
    is_playing: bool
    position_ms: int = Field(ge=0, le=MAX_ID)
    state: ClaimState


class ClientIn(BaseModel):
    client_id: str


class VolumeIn(BaseModel):
    volume: float = Field(ge=0, le=1)


def get_player(request: Request) -> PlayerHub:
    player: PlayerHub = request.app.state.player
    return player


@router.get("", response_model=PlayerSessionOut)
def get_session(user: User = Depends(current_user), player: PlayerHub = Depends(get_player)) -> Any:
    return player.get(user.id)


@router.get("/queue", response_model=PlayerQueueOut)
def get_queue(user: User = Depends(current_user), player: PlayerHub = Depends(get_player)) -> Any:
    return player.get_queue(user.id)


@router.patch("", response_model=PlayerSessionOut)
def patch_session(
    body: PlayerPatch, user: User = Depends(current_user), player: PlayerHub = Depends(get_player)
) -> Any:
    changes = body.changes.model_dump(include=body.changes.model_fields_set)
    return player.patch(user.id, body.client_id, body.base_revision, changes, body.automatic)


@router.post("/transfer", response_model=PlayerSessionOut)
def transfer(
    body: TransferIn, user: User = Depends(current_user), player: PlayerHub = Depends(get_player)
) -> Any:
    return player.transfer(user.id, body.kind, body.id)


@router.post("/progress", response_model=PlayerSessionOut)
def progress(
    body: ProgressIn, user: User = Depends(current_user), player: PlayerHub = Depends(get_player)
) -> Any:
    return player.progress(
        user.id,
        body.client_id,
        body.position_revision,
        body.position_ms,
        body.duration_ms,
        body.is_playing,
        body.volume,
    )


@router.post("/claim", response_model=PlayerSessionOut)
def claim(body: ClaimIn, user: User = Depends(current_user), player: PlayerHub = Depends(get_player)) -> Any:
    return player.claim(
        user.id,
        body.client_id,
        body.action_age_ms,
        body.is_playing,
        body.position_ms,
        body.state.model_dump(),
    )


@router.post("/blocked", response_model=PlayerSessionOut)
def blocked(
    body: ClientIn, user: User = Depends(current_user), player: PlayerHub = Depends(get_player)
) -> Any:
    return player.blocked(user.id, body.client_id)


@router.put("/volume", status_code=204)
def set_volume(
    body: VolumeIn, user: User = Depends(current_user), player: PlayerHub = Depends(get_player)
) -> None:
    player.set_volume(user.id, body.volume)


@router.post("/leave", status_code=204)
def leave(
    body: ClientIn, user: User = Depends(current_user), player: PlayerHub = Depends(get_player)
) -> None:
    player.leave(user.id, body.client_id)
