"""Parties for users with an account: start, invite, join, queue, speakers. Guests: `api/party_guest.py`."""

from __future__ import annotations

from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from betterspotify.api.player import DeviceType
from betterspotify.db import get_db
from betterspotify.models import Track, User
from betterspotify.party import PartyHub, RepeatMode
from betterspotify.player import PlayerHub
from betterspotify.schemas import TrackOut, UserRefOut, track_outs
from betterspotify.security import current_user
from betterspotify.visibility import visible_to

router = APIRouter(prefix="/api", tags=["party"])
MAX_ID = 2**63 - 1
MAX_TRACKS = 1000
TrackIds = Annotated[list[Annotated[int, Field(ge=0, le=MAX_ID)]], Field(min_length=1, max_length=MAX_TRACKS)]


class GuestOut(BaseModel):
    id: int
    # None: joined without a name.
    name: str | None


class SpeakerOut(BaseModel):
    kind: Literal["client", "output"]
    id: str
    user_id: int
    name: str
    type: DeviceType
    volume: float | None


class PartyOut(BaseModel):
    id: str
    host: UserRefOut
    # Last part of the address for guests; None: the party is internal.
    link: str | None
    members: list[UserRefOut]
    invited: list[UserRefOut]
    guests: list[GuestOut]
    queue_revision: int
    entry_id: int | None
    track_id: int | None
    next_entry_id: int | None
    is_playing: bool
    position_ms: int
    # When position 0 of the track is heard, on the clock of `GET /api/time`; None while paused.
    start_at_ms: float | None
    # The same clock when this was sent, for apps that do not need to be exact.
    now_ms: float
    # The devices tick together from this moment on, and the music waits; None otherwise.
    calibration_at_ms: float | None
    duration_ms: int | None
    # The next entry begins this long before the end of the current one; above 0 the two fade.
    overlap_ms: float
    shuffle: bool
    repeat: RepeatMode
    crossfade_s: int
    speakers: list[SpeakerOut]


class InvitationOut(BaseModel):
    party_id: str
    host: UserRefOut
    member_count: int


class PartyViewOut(BaseModel):
    epoch: str
    seq: int
    party: PartyOut | None
    invitations: list[InvitationOut]


class CommandOut(PartyViewOut):
    added: int


class AddedByOut(BaseModel):
    kind: Literal["user", "guest"]
    id: int
    name: str | None


class EntryOut(BaseModel):
    id: int
    track: TrackOut
    # None: it came with the queue of the host.
    added_by: AddedByOut | None


class PartyQueueOut(BaseModel):
    queue_revision: int
    entries: list[EntryOut]


class StartIn(BaseModel):
    public: bool = False


class InviteIn(BaseModel):
    user_ids: list[int] = Field(min_length=1, max_length=200)


class LinkIn(BaseModel):
    link: str = Field(min_length=1, max_length=64)


class PrivacyIn(BaseModel):
    public: bool
    renew: bool = False


class SpeakerIn(BaseModel):
    kind: Literal["client", "output"]
    id: str = Field(min_length=1, max_length=64)
    on: bool


class SpeakerVolumeIn(BaseModel):
    kind: Literal["client", "output"]
    id: str = Field(min_length=1, max_length=64)
    volume: float = Field(ge=0, le=1)


class AddIn(BaseModel):
    type: Literal["add"]
    track_ids: TrackIds
    # Directly after the current song instead of behind what others added.
    at_front: bool = False


class EntryIn(BaseModel):
    """`next` and `previous` name the entry that plays, so that two people skip only one song."""

    type: Literal["next", "previous", "jump", "remove"]
    entry_id: int


class MoveIn(BaseModel):
    type: Literal["move"]
    entry_id: int
    to_entry_id: int


class SeekIn(BaseModel):
    type: Literal["seek"]
    entry_id: int
    position_ms: int = Field(ge=0, le=MAX_ID)


class ClearIn(BaseModel):
    type: Literal["clear"]
    part: Literal["all", "queued", "context"] = "all"


class CalibrateIn(BaseModel):
    type: Literal["calibrate"]
    on: bool


class ShuffleIn(BaseModel):
    type: Literal["shuffle"]
    on: bool


class RepeatIn(BaseModel):
    type: Literal["repeat"]
    mode: RepeatMode


class CrossfadeIn(BaseModel):
    type: Literal["crossfade"]
    seconds: int = Field(ge=0, le=12)


class SimpleIn(BaseModel):
    type: Literal["play", "pause"]


class CommandIn(BaseModel):
    command: Annotated[
        AddIn
        | EntryIn
        | MoveIn
        | SeekIn
        | ClearIn
        | CalibrateIn
        | ShuffleIn
        | RepeatIn
        | CrossfadeIn
        | SimpleIn,
        Field(discriminator="type"),
    ]


class TimeOut(BaseModel):
    epoch: str
    now_ms: float


def get_party(request: Request) -> PartyHub:
    player: PlayerHub = request.app.state.player
    return player.party


@router.get("/time", response_model=TimeOut)
async def get_time(request: Request) -> Any:
    """The clock of the parties. Not in a worker thread: waiting for one would make the answer inexact."""
    player: PlayerHub = request.app.state.player
    return {"epoch": player.epoch, "now_ms": player.clock() * 1000}


@router.get("/party", response_model=PartyViewOut)
def get_view(user: User = Depends(current_user), party: PartyHub = Depends(get_party)) -> Any:
    with party.hub.lock:
        return party.view(user.id)


@router.post("/party", status_code=201, response_model=PartyViewOut)
def start(body: StartIn, user: User = Depends(current_user), party: PartyHub = Depends(get_party)) -> Any:
    return party.start(user, body.public)


@router.delete("/party", response_model=PartyViewOut)
def end(user: User = Depends(current_user), party: PartyHub = Depends(get_party)) -> Any:
    return party.end(user.id)


@router.post("/party/leave", response_model=PartyViewOut)
def leave(user: User = Depends(current_user), party: PartyHub = Depends(get_party)) -> Any:
    return party.leave(user.id)


@router.get("/party/queue", response_model=PartyQueueOut)
def get_queue(
    user: User = Depends(current_user), db: Session = Depends(get_db), party: PartyHub = Depends(get_party)
) -> Any:
    revision, entries = party.queue(user.id)
    statement = select(Track).where(Track.id.in_({entry.track_id for entry in entries}), visible_to(user.id))
    options = (selectinload(Track.artist), selectinload(Track.album), selectinload(Track.added_by_user))
    tracks = {
        track.id: track for track in track_outs(db, db.scalars(statement.options(*options)).all(), user)
    }
    return {
        "queue_revision": revision,
        "entries": [
            {"id": entry.id, "track": tracks[entry.track_id], "added_by": entry.added_by}
            for entry in entries
            if entry.track_id in tracks
        ],
    }


@router.post("/party/command", response_model=CommandOut)
def command(body: CommandIn, user: User = Depends(current_user), party: PartyHub = Depends(get_party)) -> Any:
    values = body.command.model_dump()
    view, added = party.command(user, values.pop("type"), values)
    return {**view, "added": added}


@router.get("/party/users", response_model=list[UserRefOut])
def list_users(user: User = Depends(current_user), db: Session = Depends(get_db)) -> Any:
    """Who can be invited: everybody else on this server."""
    return db.scalars(select(User).where(User.id != user.id).order_by(User.username)).all()


@router.post("/party/invitations", response_model=PartyViewOut)
def invite(body: InviteIn, user: User = Depends(current_user), party: PartyHub = Depends(get_party)) -> Any:
    return party.invite(user.id, body.user_ids)


@router.post("/party/invitations/{party_id}/accept", response_model=PartyViewOut)
def accept(party_id: str, user: User = Depends(current_user), party: PartyHub = Depends(get_party)) -> Any:
    return party.join(user, party_id)


@router.post("/party/invitations/{party_id}/decline", response_model=PartyViewOut)
def decline(party_id: str, user: User = Depends(current_user), party: PartyHub = Depends(get_party)) -> Any:
    return party.decline(user.id, party_id)


@router.post("/party/join-link", response_model=PartyViewOut)
def join_by_link(
    body: LinkIn, user: User = Depends(current_user), party: PartyHub = Depends(get_party)
) -> Any:
    """A user with an account opened the address for guests."""
    return party.join_by_link(user, body.link)


@router.put("/party/privacy", response_model=PartyViewOut)
def set_privacy(
    body: PrivacyIn, user: User = Depends(current_user), party: PartyHub = Depends(get_party)
) -> Any:
    return party.set_public(user.id, body.public, body.renew)


@router.delete("/party/members/{member_id}", response_model=PartyViewOut)
def remove_member(
    member_id: int, user: User = Depends(current_user), party: PartyHub = Depends(get_party)
) -> Any:
    return party.remove_user(user.id, member_id)


@router.delete("/party/guests/{guest_id}", response_model=PartyViewOut)
def remove_guest(
    guest_id: int, user: User = Depends(current_user), party: PartyHub = Depends(get_party)
) -> Any:
    return party.remove_guest(user.id, guest_id)


@router.put("/party/speakers", response_model=PartyViewOut)
def set_speaker(
    body: SpeakerIn, user: User = Depends(current_user), party: PartyHub = Depends(get_party)
) -> Any:
    return party.set_speaker(user.id, body.kind, body.id, body.on)


@router.put("/party/speakers/volume", status_code=204)
def set_speaker_volume(
    body: SpeakerVolumeIn, user: User = Depends(current_user), party: PartyHub = Depends(get_party)
) -> None:
    party.set_volume(user.id, body.kind, body.id, body.volume)
