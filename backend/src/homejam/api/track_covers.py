"""Choosing, uploading and removing the cover of a track, or of all songs of its album."""

from typing import Annotated, Self

from fastapi import APIRouter, Depends, File, Path, Request, UploadFile
from pydantic import BaseModel, StringConstraints, model_validator
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from homejam.api.ytmusic import get_ytmusic
from homejam.config import Settings
from homejam.db import get_db
from homejam.events import EventBus, track_event
from homejam.models import Track, User
from homejam.pictures import MAX_PICTURE_BYTES, read_picture
from homejam.schemas import TrackOut, track_out
from homejam.security import LoginFirstRoute, current_user
from homejam.track_covers import (
    CoverChoiceOut,
    FoundCoverOut,
    album_tracks,
    check_cover,
    cover_choices,
    load_picture,
    save_cover,
    search_covers,
    set_cover,
)
from homejam.visibility import get_visible_track
from homejam.ytmusic import YtMusicClient, YtMusicError
from homejam.ytmusic_import import ytmusic_app_error

router = APIRouter(prefix="/api/tracks", tags=["tracks"], route_class=LoginFirstRoute)
MAX_ID = 2**63 - 1
TrackId = Annotated[int, Path(ge=0, le=MAX_ID)]


class CoverBody(BaseModel):
    """Either a cover on the server, or a picture of YouTube Music (`url`); with neither there is none."""

    cover_id: Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_-]{1,64}$")] | None = None
    url: Annotated[str, StringConstraints(max_length=2000)] | None = None
    whole_album: bool = False

    @model_validator(mode="after")
    def _only_one(self) -> Self:
        if self.cover_id is not None and self.url is not None:
            raise ValueError("cover_id and url exclude each other")
        return self


def _settings(request: Request) -> Settings:
    settings: Settings = request.app.state.settings
    return settings


def _change(
    request: Request, db: Session, track: Track, user: User, cover_id: str | None, whole_album: bool
) -> TrackOut:
    tracks = album_tracks(db, track, user) if whole_album else [track]
    bus: EventBus = request.app.state.events
    for changed in set_cover(db, _settings(request), tracks, cover_id):
        bus.publish(track_event(changed))
    return track_out(db, track, user)


@router.get("/{track_id}/covers", response_model=list[CoverChoiceOut])
def list_covers(
    request: Request,
    track_id: TrackId,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> list[CoverChoiceOut]:
    track = get_visible_track(db, track_id, user.id)
    return cover_choices(db, _settings(request), track, user)


@router.get("/{track_id}/covers/search", response_model=list[FoundCoverOut])
def search_track_covers(
    track_id: TrackId,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
    client: YtMusicClient = Depends(get_ytmusic),
) -> list[FoundCoverOut]:
    """Covers of the song and its album on YouTube Music."""
    track = get_visible_track(db, track_id, user.id)
    try:
        return search_covers(client, track)
    except YtMusicError as exc:
        raise ytmusic_app_error(exc) from exc


@router.put("/{track_id}/cover", response_model=TrackOut)
def choose_cover(
    body: CoverBody,
    request: Request,
    track_id: TrackId,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> TrackOut:
    track = get_visible_track(db, track_id, user.id)
    settings = _settings(request)
    cover_id = body.cover_id
    if cover_id is not None:
        check_cover(db, settings, cover_id, user)
    elif body.url is not None:
        cover_id = save_cover(settings, load_picture(request.app.state.fetch_picture, body.url))
    return _change(request, db, track, user, cover_id, body.whole_album)


@router.post("/{track_id}/cover", response_model=TrackOut, max_body_size=2 * MAX_PICTURE_BYTES)
async def upload_cover(
    request: Request,
    track_id: TrackId,
    file: UploadFile = File(...),
    whole_album: bool = False,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> TrackOut:
    data = await read_picture(file)

    def save() -> TrackOut:
        track = get_visible_track(db, track_id, user.id)
        cover_id = save_cover(_settings(request), data)
        return _change(request, db, track, user, cover_id, whole_album)

    return await run_in_threadpool(save)
