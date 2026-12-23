"""User management for admins: list, change role and delete."""

from typing import Literal

from fastapi import APIRouter, Depends, Path, Request
from pydantic import BaseModel
from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from betterspotify import catalog
from betterspotify.db import get_db
from betterspotify.errors import AppError
from betterspotify.events import EventBus, publish_changed
from betterspotify.models import Invite, Track, User, UserSession
from betterspotify.player import PlayerHub
from betterspotify.radio import RadioHub
from betterspotify.schemas import AdminUserOut, UserOut
from betterspotify.security import begin_admin_write, require_admin
from betterspotify.visibility import in_library

router = APIRouter(prefix="/api/users", tags=["users"])
MAX_ID = 2**63 - 1


class UserPatch(BaseModel):
    role: Literal["admin", "user"]


def _admin_count(db: Session) -> int:
    count = db.scalar(select(func.count(User.id)).where(User.role == "admin"))
    return count or 0


def _management_target(db: Session, admin: User, user_id: int) -> User:
    # Serialize role changes and deletions, including two admins changing each other's roles.
    begin_admin_write(db, admin)
    user = db.get(User, user_id, populate_existing=True)
    if user is None:
        raise AppError(404, "user_not_found", "User not found")
    return user


@router.get("", response_model=list[AdminUserOut])
def list_users(
    db: Session = Depends(get_db),
    admin: User = Depends(require_admin),
) -> list[AdminUserOut]:
    """All users with their imported-track count, by username (case-insensitive via NOCASE)."""
    counts = dict(
        db.execute(
            select(Track.added_by, func.count(Track.id))
            .where(Track.added_by.is_not(None), in_library(admin.id))
            .group_by(Track.added_by)
        ).all()
    )
    users = db.scalars(select(User).order_by(User.username)).all()
    return [
        AdminUserOut(
            id=user.id,
            username=user.username,
            role=user.role,
            created_at=user.created_at,
            track_count=counts.get(user.id, 0),
        )
        for user in users
    ]


@router.patch("/{user_id}", response_model=UserOut)
def patch_user(
    patch: UserPatch,
    request: Request,
    user_id: int = Path(..., ge=0, le=MAX_ID),
    db: Session = Depends(get_db),
    admin: User = Depends(require_admin),
) -> UserOut:
    user = _management_target(db, admin, user_id)
    if user.role == patch.role:
        return UserOut.model_validate(user)
    if patch.role == "user" and user.role == "admin" and _admin_count(db) <= 1:
        raise AppError(409, "last_admin", "The last admin cannot be demoted")
    user.role = patch.role
    if patch.role == "admin":
        # A session issued with ordinary privileges must log in again to become an admin.
        db.execute(delete(UserSession).where(UserSession.user_id == user_id))
    else:
        db.execute(delete(Invite).where(Invite.created_by == user_id, Invite.used_at.is_(None)))
    db.commit()
    publish_changed(request, "me", user.id)
    # The role decides which events a stream gets: the user's clients connect again.
    bus: EventBus = request.app.state.events
    bus.close_streams(user.id)
    return UserOut.model_validate(user)


@router.delete("/{user_id}", status_code=204)
def delete_user(
    request: Request,
    user_id: int = Path(..., ge=0, le=MAX_ID),
    db: Session = Depends(get_db),
    admin: User = Depends(require_admin),
) -> None:
    """Delete a user; foreign keys remove their data. Imported tracks stay with `added_by` null, private ones
    are deleted: nobody else may see them."""
    user = _management_target(db, admin, user_id)
    if user.id == admin.id:
        raise AppError(409, "cannot_delete_self", "Admins cannot delete their own account")
    if user.role == "admin" and _admin_count(db) <= 1:
        raise AppError(409, "last_admin", "The last admin cannot be deleted")
    private = db.scalars(select(Track).where(Track.private_to == user.id)).all()
    catalog.delete_tracks(db, request.app.state.settings, private)
    db.delete(user)
    db.commit()
    player: PlayerHub = request.app.state.player
    player.user_deleted(user_id)
    radio: RadioHub = request.app.state.radio
    radio.user_deleted(user_id)
    bus: EventBus = request.app.state.events
    bus.close_streams(user_id)
    publish_changed(request, "playlists")
    publish_changed(request, "library")
