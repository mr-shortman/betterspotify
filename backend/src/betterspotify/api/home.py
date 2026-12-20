"""Home page endpoint (SPEC §6.2, appendix B "Home")."""

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from betterspotify.db import get_db
from betterspotify.home import HomeOut, home_rows
from betterspotify.models import User, utcnow
from betterspotify.security import current_user

router = APIRouter(prefix="/api/home", tags=["home"])


@router.get("", response_model=HomeOut)
def get_home(
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> HomeOut:
    """The four home rows: recently played, recently added, playlists and rediscover."""
    return home_rows(db, user, utcnow())
