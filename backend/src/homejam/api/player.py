"""Player session endpoints."""

from __future__ import annotations

from collections.abc import Callable, Coroutine
from typing import Annotated, Any, Literal

from fastapi import APIRouter, BackgroundTasks, Depends, Request, Response
from fastapi.routing import APIRoute
from pydantic import BaseModel, Field

from homejam.errors import AppError
from homejam.models import User
from homejam.player import PlayerHub
from homejam.security import current_user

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

ContextType = Literal["playlist", "album", "artist", "liked", "tracks", "search", "radio"]
RepeatMode = Literal["off", "all", "one"]
DeviceType = Literal["desktop", "phone", "tablet", "player", "cast", "sonos", "dlna", "snapcast"]
TrackIds = list[int]


class PlayerContext(BaseModel):
    type: ContextType | None = None
    id: int | None = Field(default=None, ge=0, le=MAX_ID)


class TargetOut(BaseModel):
    kind: Literal["client", "output"]
    id: str
    device_id: str | None
    name: str
    type: DeviceType
    volume: float | None


class PlayerSessionOut(BaseModel):
    epoch: str
    seq: int
    revision: int
    queue_revision: int
    index: int
    track_id: int | None
    context: PlayerContext
    shuffle: bool
    # Only together with `shuffle`: the server adds songs that go with the playlist or the liked songs.
    smart_shuffle: bool
    repeat: RepeatMode
    is_playing: bool
    position_ms: int
    position_revision: int
    duration_ms: int | None
    active: TargetOut | None
    # The device that was asked to take over the music and has not answered yet.
    pending: TargetOut | None
    notice: Literal["target_lost", "taken_over", "play_blocked", "tracks_failed", "transfer_failed"] | None
    notice_name: str | None


class PlayerQueueOut(BaseModel):
    queue_revision: int
    queue: TrackIds
    original_queue: TrackIds | None
    # Positions in `queue` of what the user queued; the other tracks come from the context.
    queued: list[int]


class PlayerChanges(BaseModel):
    """Only the fields present in the body change; `original_queue: null` is a value of its own."""

    queue: TrackIds = Field(default=[], max_length=MAX_QUEUE)
    original_queue: TrackIds | None = Field(default=None, max_length=MAX_QUEUE)
    # Belongs to `queue` and is only read together with it.
    queued: list[int] = Field(default=[], max_length=MAX_QUEUE)
    index: int = Field(default=-1, ge=-1)
    context: PlayerContext = PlayerContext()
    shuffle: bool = False
    smart_shuffle: bool = False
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
    # The caller: moving the music to itself needs no confirmation.
    client_id: str | None = Field(default=None, max_length=64)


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
    queued: list[int] = Field(default=[], max_length=MAX_QUEUE)
    index: int = Field(ge=-1)
    context: PlayerContext
    shuffle: bool
    smart_shuffle: bool = False
    repeat: RepeatMode


class ClaimIn(BaseModel):
    client_id: str = Field(min_length=1, max_length=64)
    action_age_ms: int = Field(ge=0, le=MAX_ID)
    is_playing: bool
    position_ms: int = Field(ge=0, le=MAX_ID)
    state: ClaimState


class ClientIn(BaseModel):
    client_id: str


class LeaveIn(ClientIn):
    # The app is not closed, but the system stops it in the background.
    sleeping: bool = False


class PlayContextIn(BaseModel):
    type: Literal["play_context"]
    track_ids: TrackIds = Field(max_length=MAX_QUEUE)
    index: int = Field(ge=0)
    context: PlayerContext = PlayerContext()


class AddTracksIn(BaseModel):
    type: Literal["play_next", "add_to_queue"]
    track_ids: TrackIds = Field(max_length=MAX_QUEUE)


class EntryIn(BaseModel):
    type: Literal["remove", "jump"]
    queue_revision: int
    index: int


class MoveIn(BaseModel):
    type: Literal["move"]
    queue_revision: int
    source: int = Field(alias="from")
    to: int


class ShuffleIn(BaseModel):
    type: Literal["shuffle"]
    on: bool
    smart: bool = False


class RepeatIn(BaseModel):
    type: Literal["repeat"]
    mode: RepeatMode


class SimpleIn(BaseModel):
    type: Literal["play", "pause", "next", "previous"]


class ClearIn(BaseModel):
    type: Literal["clear"]
    part: Literal["all", "queued", "context"] = "all"


class SeekIn(BaseModel):
    type: Literal["seek"]
    position_ms: int = Field(ge=0, le=MAX_ID)


class EndedIn(BaseModel):
    type: Literal["ended"]
    # The last jump the app knows: a track that was changed meanwhile did not end.
    position_revision: int


class CommandIn(BaseModel):
    client_id: str = Field(min_length=1, max_length=64)
    # Chosen by the app; a request that is sent again keeps it.
    command_id: str = Field(min_length=1, max_length=64)
    command: Annotated[
        PlayContextIn
        | AddTracksIn
        | EntryIn
        | MoveIn
        | ShuffleIn
        | RepeatIn
        | SimpleIn
        | ClearIn
        | SeekIn
        | EndedIn,
        Field(discriminator="type"),
    ]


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
    body: PlayerPatch,
    request: Request,
    background: BackgroundTasks,
    user: User = Depends(current_user),
    player: PlayerHub = Depends(get_player),
) -> Any:
    changes = body.changes.model_dump(include=body.changes.model_fields_set)
    background.add_task(request.app.state.smart_shuffle.fill, user.id)
    return player.patch(user.id, body.client_id, body.base_revision, changes, body.automatic)


@router.post("/command", response_model=PlayerSessionOut)
def command(
    body: CommandIn,
    request: Request,
    background: BackgroundTasks,
    user: User = Depends(current_user),
    player: PlayerHub = Depends(get_player),
) -> Any:
    """Queue actions for apps without a queue logic of their own."""
    background.add_task(request.app.state.smart_shuffle.fill, user.id)
    values = body.command.model_dump(by_alias=True)
    return player.command(user.id, body.client_id, body.command_id, values.pop("type"), values)


@router.post("/transfer", response_model=PlayerSessionOut)
def transfer(
    body: TransferIn, user: User = Depends(current_user), player: PlayerHub = Depends(get_player)
) -> Any:
    return player.transfer(user.id, body.kind, body.id, body.client_id)


@router.post("/transfer/{transfer_id}/accept", response_model=PlayerSessionOut)
def accept_transfer(
    transfer_id: str, user: User = Depends(current_user), player: PlayerHub = Depends(get_player)
) -> Any:
    """The device named by `transfer_request` is there and takes the music."""
    return player.accept_transfer(user.id, transfer_id)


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
def leave(body: LeaveIn, user: User = Depends(current_user), player: PlayerHub = Depends(get_player)) -> None:
    player.leave(user.id, body.client_id, body.sleeping)
