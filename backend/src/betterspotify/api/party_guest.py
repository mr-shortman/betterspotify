"""The small web page for people without an account. They reach a public party by its link and may look at the
queue, search the shared library and add songs. No audio, no other endpoint of the app, no private track."""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends, Query, Request, Response
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from betterspotify import catalog
from betterspotify.api.covers import cover_response
from betterspotify.api.party import AddedByOut, get_party
from betterspotify.config import Settings
from betterspotify.db import get_db
from betterspotify.errors import AppError
from betterspotify.models import Track
from betterspotify.party import MAX_GUEST_NAME, PartyHub
from betterspotify.ratelimit import RateLimiter, address_key

router = APIRouter(prefix="/api/party-guest", tags=["party"], max_body_size=8 * 1024)

GUEST_COOKIE = "bs_party"
GUEST_COOKIE_AGE_S = 7 * 24 * 3600
MAX_RESULTS = 30
MAX_SHOWN = 100
# Nobody: leaves the shared tracks (`visibility.py`).
NOBODY = -1


class LinkInfoOut(BaseModel):
    party_id: str
    host_name: str


class JoinIn(BaseModel):
    link: str = Field(min_length=1, max_length=64)
    # Without a name the guest stays anonymous.
    name: str | None = Field(default=None, max_length=200)


class AddIn(BaseModel):
    track_id: int = Field(ge=0, le=2**63 - 1)


class GuestTrackOut(BaseModel):
    id: int
    youtube_id: str
    title: str
    artist: str
    has_cover: bool
    duration_s: int | None


class GuestEntryOut(BaseModel):
    id: int
    track: GuestTrackOut
    added_by: AddedByOut | None
    mine: bool


class GuestViewOut(BaseModel):
    party_id: str
    host_name: str
    name: str | None
    is_playing: bool
    position_ms: int
    duration_ms: int
    songs_left: int
    current: GuestEntryOut | None
    upcoming: list[GuestEntryOut]


def _limit(limiter: RateLimiter, key: str) -> None:
    if not limiter.hit(key):
        raise AppError(429, "rate_limited", "Too many requests, try again later")


def _address(request: Request) -> str:
    return address_key(request.client.host) if request.client is not None else "unknown"


def join_limit(request: Request) -> None:
    _limit(request.app.state.party_limiter, _address(request))


def _guest_cookie(settings: Settings) -> str:
    return "__Host-" + GUEST_COOKIE if settings.secure_cookies else GUEST_COOKIE


def guest_token(request: Request) -> str:
    token = request.cookies.get(_guest_cookie(request.app.state.settings))
    if not token:
        raise AppError(401, "not_a_guest", "Join the party first")
    return token


def _tracks(db: Session, track_ids: set[int]) -> dict[int, GuestTrackOut]:
    statement = (
        select(Track)
        .where(Track.id.in_(track_ids), Track.private_to.is_(None))
        .options(selectinload(Track.artist))
    )
    return {
        track.id: GuestTrackOut(
            id=track.id,
            youtube_id=track.youtube_id,
            title=track.title,
            artist=track.artist.name,
            has_cover=track.has_cover,
            duration_s=track.duration_s,
        )
        for track in db.scalars(statement)
        if track.status == "ready"
    }


def _view(db: Session, party: PartyHub, token: str) -> dict[str, Any]:
    view = party.guest_view(token)
    entries = view.pop("entries")[: MAX_SHOWN + 1]
    guest_id = view.pop("guest_id")
    tracks = _tracks(db, {entry.track_id for entry in entries})
    shown = [
        {
            "id": entry.id,
            "track": tracks[entry.track_id],
            "added_by": entry.added_by,
            "mine": entry.added_by is not None
            and (entry.added_by["kind"], entry.added_by["id"]) == ("guest", guest_id),
        }
        if entry.track_id in tracks
        else None
        for entry in entries
    ]
    return {
        **view,
        "current": shown[0] if shown else None,
        "upcoming": [entry for entry in shown[1:] if entry is not None],
    }


@router.get("/link", response_model=LinkInfoOut, dependencies=[Depends(join_limit)])
def link_info(
    link: Annotated[str, Query(min_length=1, max_length=64)], party: PartyHub = Depends(get_party)
) -> Any:
    """Whose party it is, before joining."""
    return party.link_info(link)


@router.post("/join", response_model=GuestViewOut, dependencies=[Depends(join_limit)])
def join(
    body: JoinIn,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
    party: PartyHub = Depends(get_party),
) -> Any:
    settings: Settings = request.app.state.settings
    name = " ".join((body.name or "").split())[:MAX_GUEST_NAME] or None
    token = party.guest_join(body.link, name)
    response.set_cookie(
        key=_guest_cookie(settings),
        value=token,
        max_age=GUEST_COOKIE_AGE_S,
        httponly=True,
        samesite="lax",
        path="/",
        secure=settings.secure_cookies,
    )
    return _view(db, party, token)


@router.get("", response_model=GuestViewOut)
def get_view(
    db: Session = Depends(get_db), token: str = Depends(guest_token), party: PartyHub = Depends(get_party)
) -> Any:
    return _view(db, party, token)


@router.post("/leave", status_code=204)
def leave(
    request: Request,
    response: Response,
    token: str = Depends(guest_token),
    party: PartyHub = Depends(get_party),
) -> None:
    party.guest_leave(token)
    settings: Settings = request.app.state.settings
    response.delete_cookie(
        key=_guest_cookie(settings), path="/", secure=settings.secure_cookies, httponly=True
    )


@router.get("/search", response_model=list[GuestTrackOut])
def search(
    request: Request,
    q: Annotated[str, Query(max_length=200)] = "",
    db: Session = Depends(get_db),
    token: str = Depends(guest_token),
    party: PartyHub = Depends(get_party),
) -> Any:
    party.guest_view(token)
    _limit(request.app.state.party_search_limiter, token)
    ids = catalog.search_track_ids(db, NOBODY, q.strip(), MAX_RESULTS)
    if len(ids) < MAX_RESULTS and q.strip():
        ids += catalog.search_track_ids_fuzzy(
            db, NOBODY, q.strip(), MAX_RESULTS - len(ids), exclude=ids, careful=bool(ids)
        )
    tracks = _tracks(db, set(ids))
    return [tracks[track_id] for track_id in ids if track_id in tracks]


@router.post("/queue", response_model=GuestViewOut)
def add(
    body: AddIn,
    db: Session = Depends(get_db),
    token: str = Depends(guest_token),
    party: PartyHub = Depends(get_party),
) -> Any:
    party.guest_add(token, body.track_id)
    return _view(db, party, token)


@router.delete("/queue/{entry_id}", response_model=GuestViewOut)
def remove(
    entry_id: int,
    db: Session = Depends(get_db),
    token: str = Depends(guest_token),
    party: PartyHub = Depends(get_party),
) -> Any:
    party.guest_remove(token, entry_id)
    return _view(db, party, token)


@router.get("/covers/{youtube_id}")
def cover(
    youtube_id: str,
    request: Request,
    size: int = 120,
    db: Session = Depends(get_db),
    token: str = Depends(guest_token),
    party: PartyHub = Depends(get_party),
) -> FileResponse:
    party.guest_view(token)
    return cover_response(db, request.app.state.settings, youtube_id, size, ())
