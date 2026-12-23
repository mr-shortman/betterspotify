"""The radio of the user (`radio.py`)."""

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from betterspotify.db import get_db
from betterspotify.models import User
from betterspotify.radio import RadioHub, RadioOut
from betterspotify.security import current_user
from betterspotify.visibility import get_visible_track

router = APIRouter(prefix="/api/radio", tags=["radio"])
MAX_ID = 2**63 - 1


class RadioIn(BaseModel):
    track_id: int = Field(ge=0, le=MAX_ID)


def get_radio_hub(request: Request) -> RadioHub:
    hub: RadioHub = request.app.state.radio
    return hub


@router.get("", response_model=RadioOut | None)
def get_radio(
    db: Session = Depends(get_db), user: User = Depends(current_user), hub: RadioHub = Depends(get_radio_hub)
) -> RadioOut | None:
    """The last radio of the user, whether it plays or not."""
    return hub.view(db, user)


@router.post("", response_model=RadioOut)
def start_radio(
    body: RadioIn,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
    hub: RadioHub = Depends(get_radio_hub),
) -> RadioOut | None:
    """Look for songs that fit the track. The app plays the track itself with the context `radio`; the server
    adds the songs to that context as soon as they can be played."""
    hub.start(db, user, get_visible_track(db, body.track_id, user.id))
    return hub.view(db, user)


@router.delete("/feedback", status_code=204)
def delete_feedback(
    db: Session = Depends(get_db), user: User = Depends(current_user), hub: RadioHub = Depends(get_radio_hub)
) -> None:
    """Forget which songs of the radio the user heard, skipped or kept."""
    hub.forget_feedback(db, user.id)
