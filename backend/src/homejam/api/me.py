"""Current user's settings, password change and session management."""

from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, BackgroundTasks, Depends, Request, Response
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import select
from sqlalchemy.orm import Session

from homejam.db import begin_write, get_db
from homejam.errors import AppError
from homejam.events import EventBus, publish_changed
from homejam.middleware import has_bearer
from homejam.models import User, UserSession, utcnow
from homejam.ratelimit import RateLimiter
from homejam.schemas import ApiModel, MeOut, UtcDateTime
from homejam.security import (
    SESSION_LIFETIME,
    create_session,
    current_session,
    current_user,
    delete_user_sessions,
    hash_password,
    set_session_cookie,
    validate_password,
    verify_password,
)

router = APIRouter(prefix="/api/me", tags=["me"])


class MePatch(BaseModel):
    locale: Literal["en", "de"] | None = None
    theme: Literal["system", "dark", "light"] | None = None
    color: Literal["cover", "ocean", "honey", "coral", "fir", "lilac", "graphite"] | None = None
    normalize_volume: bool | None = None
    crossfade_s: int | None = Field(default=None, ge=0, le=12)
    import_private: bool | None = None
    analyze_private: bool | None = None
    show_radios: bool | None = None
    smart_shuffle_every: int | None = Field(default=None, ge=1, le=10)

    @model_validator(mode="after")
    def _no_null_for_required_fields(self) -> MePatch:
        for name in (
            "theme",
            "color",
            "normalize_volume",
            "crossfade_s",
            "import_private",
            "analyze_private",
            "show_radios",
            "smart_shuffle_every",
        ):
            if name in self.model_fields_set and getattr(self, name) is None:
                raise ValueError(f"{name} must not be null")
        return self


class PasswordChange(BaseModel):
    current_password: str
    new_password: str


class SessionOut(ApiModel):
    id: str
    user_agent: str | None
    created_at: UtcDateTime
    last_seen_at: UtcDateTime
    current: bool


@router.patch("", response_model=MeOut)
def patch_me(
    body: MePatch,
    request: Request,
    background: BackgroundTasks,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> MeOut:
    """Apply only the fields present in the body; `locale: null` resets the locale."""
    fields = body.model_fields_set
    if "locale" in fields:
        user.locale = body.locale
    if "theme" in fields and body.theme is not None:
        user.brightness = body.theme
    if "color" in fields and body.color is not None:
        user.color = body.color
    if "normalize_volume" in fields and body.normalize_volume is not None:
        user.normalize_volume = body.normalize_volume
    if "crossfade_s" in fields and body.crossfade_s is not None:
        user.crossfade_s = body.crossfade_s
    if "import_private" in fields and body.import_private is not None:
        user.import_private = body.import_private
    if "analyze_private" in fields and body.analyze_private is not None:
        user.analyze_private = body.analyze_private
    if "show_radios" in fields and body.show_radios is not None:
        user.show_radios = body.show_radios
    if "smart_shuffle_every" in fields and body.smart_shuffle_every is not None:
        user.smart_shuffle_every = body.smart_shuffle_every
        # Also what plays right now.
        background.add_task(request.app.state.smart_shuffle.refresh, user.id)
    db.commit()
    publish_changed(request, "me", user.id)
    return MeOut.model_validate(user)


@router.post("/password", status_code=204, max_body_size=8 * 1024)
def change_password(
    body: PasswordChange,
    request: Request,
    response: Response,
    user: User = Depends(current_user),
    session: UserSession = Depends(current_session),
    db: Session = Depends(get_db),
) -> None:
    """Set the new hash and end all other sessions."""
    # Somebody at an open browser must not try out the password.
    limiter: RateLimiter = request.app.state.account_limiter
    account = user.username.lower()
    if not limiter.check(account, lambda: verify_password(user.password_hash, body.current_password)):
        raise AppError(403, "wrong_password", "Current password is wrong")
    validate_password(body.new_password)
    password_hash = hash_password(body.new_password)
    begin_write(db)
    if (
        db.get(UserSession, session.id, populate_existing=True) is None
        or db.scalar(select(User.password_hash).where(User.id == user.id)) != user.password_hash
    ):
        raise AppError(401, "not_authenticated", "Not authenticated")
    user.password_hash = password_hash
    # The native protocol returns no replacement bearer. Browsers can receive a new cookie here.
    keep = session.id if has_bearer(request.headers) else None
    delete_user_sessions(db, user.id, except_id=keep)
    if keep is None:
        settings = request.app.state.settings
        token = create_session(db, settings, user, session.user_agent)
        set_session_cookie(response, settings, token)
    else:
        db.commit()
    bus: EventBus = request.app.state.events
    bus.close_streams(user.id, except_session=keep)


@router.get("/sessions", response_model=list[SessionOut])
def list_sessions(
    user: User = Depends(current_user),
    session: UserSession = Depends(current_session),
    db: Session = Depends(get_db),
) -> list[SessionOut]:
    """The user's live sessions, newest `last_seen_at` first; `current` marks the request's session."""
    now = utcnow()
    sessions = db.scalars(
        select(UserSession)
        .where(
            UserSession.user_id == user.id,
            UserSession.expires_at > now,
            UserSession.created_at > now - SESSION_LIFETIME,
        )
        .order_by(UserSession.last_seen_at.desc(), UserSession.id.desc())
    ).all()
    return [
        SessionOut(
            id=row.id,
            user_agent=row.user_agent,
            created_at=row.created_at,
            last_seen_at=row.last_seen_at,
            current=row.id == session.id,
        )
        for row in sessions
    ]


@router.delete("/sessions/{session_id}", status_code=204)
def delete_session(
    session_id: str,
    request: Request,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> None:
    """Delete one own session; deleting the current one is allowed (next request is 401)."""
    target = db.get(UserSession, session_id)
    if target is None or target.user_id != user.id:
        raise AppError(404, "session_not_found", "Session not found")
    db.delete(target)
    db.commit()
    bus: EventBus = request.app.state.events
    bus.close_sessions({session_id})
