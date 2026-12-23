"""Invite links: create, list and revoke."""

import secrets
from datetime import timedelta

from fastapi import APIRouter, Depends, Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from betterspotify.config import Settings
from betterspotify.db import get_db
from betterspotify.errors import AppError
from betterspotify.models import Invite, User, utcnow
from betterspotify.schemas import AdminInviteOut, InviteOut, UserRefOut
from betterspotify.security import begin_admin_write, require_admin

router = APIRouter(prefix="/api/invites", tags=["invites"])

INVITE_DAYS = 7


def _settings(request: Request) -> Settings:
    settings: Settings = request.app.state.settings
    return settings


def _invite_url(settings: Settings, token: str) -> str:
    return settings.public_url.rstrip("/") + "/register?token=" + token


def _open_invite_or_404(db: Session, token: str) -> Invite:
    invite = db.get(Invite, token)
    if (
        invite is None
        or invite.used_by is not None
        or invite.used_at is not None
        or invite.expires_at <= utcnow()
    ):
        raise AppError(404, "invite_invalid", "Invalid or expired invite")
    return invite


@router.post("", status_code=201, response_model=InviteOut)
def create_invite(
    request: Request,
    db: Session = Depends(get_db),
    admin: User = Depends(require_admin),
) -> InviteOut:
    begin_admin_write(db, admin)
    settings = _settings(request)
    now = utcnow()
    token = secrets.token_urlsafe(24)
    invite = Invite(
        token=token,
        created_by=admin.id,
        created_at=now,
        expires_at=now + timedelta(days=INVITE_DAYS),
    )
    db.add(invite)
    db.commit()
    return InviteOut(
        token=token, url=_invite_url(settings, token), created_at=now, expires_at=invite.expires_at
    )


@router.get("", response_model=list[AdminInviteOut])
def list_invites(
    request: Request,
    db: Session = Depends(get_db),
    _admin: User = Depends(require_admin),
) -> list[AdminInviteOut]:
    """Open invites only: unused and unexpired."""
    settings = _settings(request)
    now = utcnow()
    rows = db.execute(
        select(Invite, User)
        .join(User, User.id == Invite.created_by)
        .where(Invite.used_by.is_(None), Invite.used_at.is_(None), Invite.expires_at > now)
        .order_by(Invite.created_at.desc(), Invite.token)
    ).all()
    return [
        AdminInviteOut(
            token=invite.token,
            url=_invite_url(settings, invite.token),
            created_by=UserRefOut(id=creator.id, username=creator.username),
            created_at=invite.created_at,
            expires_at=invite.expires_at,
        )
        for invite, creator in rows
    ]


@router.delete("/{token}", status_code=204)
def delete_invite(
    token: str,
    db: Session = Depends(get_db),
    admin: User = Depends(require_admin),
) -> None:
    begin_admin_write(db, admin)
    invite = _open_invite_or_404(db, token)
    db.delete(invite)
    db.commit()
