"""Player state endpoints (SPEC §5, decision 17, appendix B "Likes, history, player state")."""

from __future__ import annotations

from collections.abc import Callable, Coroutine
from datetime import UTC, datetime
from typing import Any, Literal

from fastapi import APIRouter, Depends, Request, Response
from fastapi.routing import APIRoute
from pydantic import BaseModel, Field, field_validator
from sqlalchemy.orm import Session

from betterspotify.db import get_db
from betterspotify.errors import AppError
from betterspotify.models import PlayerState as PlayerStateRow
from betterspotify.models import User
from betterspotify.schemas import UtcDateTime
from betterspotify.security import current_user


class _BodyLimitRoute(APIRoute):
    """Reject oversized bodies from `content-length` before FastAPI parses or validates them."""

    def get_route_handler(self) -> Callable[[Request], Coroutine[Any, Any, Response]]:
        original = super().get_route_handler()

        async def route_handler(request: Request) -> Response:
            _reject_oversized_body(request)
            return await original(request)

        return route_handler


router = APIRouter(prefix="/api/player-state", tags=["player-state"], route_class=_BodyLimitRoute)
# Appendix B caps the queue at 1000 track ids; the request body may not exceed 256 KB.
MAX_QUEUE = 1000
MAX_BODY_BYTES = 256 * 1024

ContextType = Literal["playlist", "album", "artist", "liked", "tracks", "search"]
RepeatMode = Literal["off", "all", "one"]


class PlayerContextIn(BaseModel):
    type: ContextType | None = None
    id: int | None = None


class PlayerStateIn(BaseModel):
    queue: list[int] = Field(max_length=MAX_QUEUE)
    original_queue: list[int] | None = Field(default=None, max_length=MAX_QUEUE)
    index: int = Field(ge=-1)
    position_ms: int = Field(ge=0)
    context: PlayerContextIn
    shuffle: bool
    repeat: RepeatMode
    volume: float = Field(ge=0, le=1)


class PlayerStatePut(BaseModel):
    state: PlayerStateIn
    updated_at: datetime

    @field_validator("updated_at")
    @classmethod
    def _to_naive_utc(cls, value: datetime) -> datetime:
        if value.tzinfo is not None:
            return value.astimezone(UTC).replace(tzinfo=None)
        return value


class PlayerStateEnvelope(BaseModel):
    state: dict[str, Any] | None
    updated_at: UtcDateTime | None


def _reject_oversized_body(request: Request) -> None:
    length = request.headers.get("content-length")
    if length is None:
        return
    try:
        size = int(length)
    except ValueError:
        return
    if size > MAX_BODY_BYTES:
        raise AppError(413, "too_large", "Request body too large")


@router.get("", response_model=PlayerStateEnvelope)
def get_player_state(
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> PlayerStateEnvelope:
    """The stored state, or `{state: null, updated_at: null}` when the user has none."""
    row = db.get(PlayerStateRow, user.id)
    if row is None:
        return PlayerStateEnvelope(state=None, updated_at=None)
    return PlayerStateEnvelope(state=row.state, updated_at=row.updated_at)


@router.put("", response_model=PlayerStateEnvelope)
def put_player_state(
    body: PlayerStatePut,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> PlayerStateEnvelope:
    """Store the state only when it is at least as new as what is stored; always answer with what is
    stored (decision 17: newest `updated_at` wins)."""
    row = db.get(PlayerStateRow, user.id)
    if row is None:
        row = PlayerStateRow(
            user_id=user.id,
            state=body.state.model_dump(mode="json"),
            updated_at=body.updated_at,
        )
        db.add(row)
    elif body.updated_at >= row.updated_at:
        row.state = body.state.model_dump(mode="json")
        row.updated_at = body.updated_at
    db.commit()
    return PlayerStateEnvelope(state=row.state, updated_at=row.updated_at)
