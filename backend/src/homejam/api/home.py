"""Home page endpoint."""

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from homejam.db import get_db
from homejam.home import HomeOut, home_rows
from homejam.models import User, utcnow
from homejam.security import current_user

router = APIRouter(prefix="/api/home", tags=["home"])


@router.get("", response_model=HomeOut)
def get_home(
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> HomeOut:
    """The four home rows: recently played, recently added, playlists and rediscover."""
    return home_rows(db, user, utcnow())
