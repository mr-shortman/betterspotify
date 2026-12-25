"""Home page endpoint."""

from fastapi import APIRouter, Depends, Request
from sqlalchemy.orm import Session

from homejam.api.radio import get_radio_hub
from homejam.db import get_db
from homejam.home import HomeOut, home_rows
from homejam.models import User, utcnow
from homejam.radio import RadioHub
from homejam.security import current_user

router = APIRouter(prefix="/api/home", tags=["home"])


@router.get("", response_model=HomeOut)
def get_home(
    request: Request,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
    hub: RadioHub = Depends(get_radio_hub),
) -> HomeOut:
    """What the user heard last, what is new, and suggestions."""
    radios = hub.list_radios(db, user) if user.show_radios else []
    return home_rows(db, user, utcnow(), radios=radios, sound=request.app.state.sound)
