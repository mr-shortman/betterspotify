"""The radios of the user (`radio.py`)."""

from fastapi import APIRouter, Depends, Path, Request
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from homejam.api.playlists import PlaylistName, publish_playlist
from homejam.db import get_db
from homejam.models import User
from homejam.mood import Mood
from homejam.playlists import PlaylistOut, playlist_outs
from homejam.radio import RadioHub, RadioOut, RadioRefOut
from homejam.security import current_user
from homejam.visibility import get_visible_track

router = APIRouter(prefix="/api", tags=["radio"])
MAX_ID = 2**63 - 1


class RadioIn(BaseModel):
    track_id: int = Field(ge=0, le=MAX_ID)


class RadioPatch(BaseModel):
    """Only what is given changes."""

    hidden: bool = False
    mood: Mood = "same"


def get_radio_hub(request: Request) -> RadioHub:
    hub: RadioHub = request.app.state.radio
    return hub


@router.get("/radio", response_model=RadioOut | None)
def get_radio(
    db: Session = Depends(get_db), user: User = Depends(current_user), hub: RadioHub = Depends(get_radio_hub)
) -> RadioOut | None:
    """The radio that plays, or else the last one the user started."""
    return hub.view_last(db, user)


@router.get("/radios", response_model=list[RadioRefOut])
def list_radios(
    db: Session = Depends(get_db), user: User = Depends(current_user), hub: RadioHub = Depends(get_radio_hub)
) -> list[RadioRefOut]:
    """The radios that stand among the playlists, without the hidden ones."""
    return hub.list_radios(db, user)


@router.get("/radios/{seed_track_id}", response_model=RadioOut)
def get_one_radio(
    seed_track_id: int = Path(ge=0, le=MAX_ID),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
    hub: RadioHub = Depends(get_radio_hub),
) -> RadioOut:
    return hub.view(db, user, seed_track_id)


@router.patch("/radios/{seed_track_id}", response_model=RadioOut)
def patch_radio(
    body: RadioPatch,
    seed_track_id: int = Path(ge=0, le=MAX_ID),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
    hub: RadioHub = Depends(get_radio_hub),
) -> RadioOut:
    """Hide a radio from the list or show it there again, and choose what its songs sound like compared with
    the first one. Other songs are there when `renewing` ends."""
    if "hidden" in body.model_fields_set:
        hub.set_hidden(db, user, seed_track_id, body.hidden)
    if "mood" in body.model_fields_set:
        hub.set_mood(db, user, seed_track_id, body.mood)
    return hub.view(db, user, seed_track_id)


@router.post("/radios/{seed_track_id}/extend", response_model=RadioOut)
def extend_radio(
    seed_track_id: int = Path(ge=0, le=MAX_ID),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
    hub: RadioHub = Depends(get_radio_hub),
) -> RadioOut:
    """Look for as many songs again as a radio begins with. They are there when `extending` ends."""
    hub.extend(db, user, seed_track_id)
    return hub.view(db, user, seed_track_id)


@router.post("/radios/{seed_track_id}/keep", response_model=RadioOut)
def keep_radio(
    seed_track_id: int = Path(ge=0, le=MAX_ID),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
    hub: RadioHub = Depends(get_radio_hub),
) -> RadioOut:
    """Take all songs of a radio into the library, shared or private like a new import, and import those that
    were only suggested."""
    hub.keep_all(db, user, seed_track_id)
    return hub.view(db, user, seed_track_id)


class RadioPlaylistIn(BaseModel):
    name: PlaylistName


@router.post("/radios/{seed_track_id}/playlist", response_model=PlaylistOut, status_code=201)
def make_playlist(
    body: RadioPlaylistIn,
    request: Request,
    seed_track_id: int = Path(ge=0, le=MAX_ID),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
    hub: RadioHub = Depends(get_radio_hub),
) -> PlaylistOut:
    """A new private playlist with all songs of a radio, which keeps them like `keep`."""
    playlist = hub.make_playlist(db, user, seed_track_id, body.name)
    publish_playlist(request, playlist)
    return playlist_outs(db, [playlist], user)[0]


@router.post("/radio", response_model=RadioOut)
def start_radio(
    body: RadioIn,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
    hub: RadioHub = Depends(get_radio_hub),
) -> RadioOut:
    """Look for songs that fit the track. The app plays the track itself with the context `radio`; the server
    adds the songs to that context as soon as they can be played."""
    hub.start(db, user, get_visible_track(db, body.track_id, user.id))
    return hub.view(db, user, body.track_id)


@router.delete("/radio/feedback", status_code=204)
def delete_feedback(
    db: Session = Depends(get_db), user: User = Depends(current_user), hub: RadioHub = Depends(get_radio_hub)
) -> None:
    """Forget which songs of the radio the user heard, skipped or kept."""
    hub.forget_feedback(db, user.id)
