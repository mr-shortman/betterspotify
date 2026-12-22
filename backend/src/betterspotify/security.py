"""Passwords, sessions and auth dependencies (SPEC section 8)."""

from __future__ import annotations

import hashlib
import hmac
import re
import secrets
from datetime import timedelta

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError
from fastapi import Depends, Request, Response
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from betterspotify.config import Settings
from betterspotify.db import get_db
from betterspotify.errors import AppError
from betterspotify.middleware import has_bearer
from betterspotify.models import ApiToken, Bridge, User, UserSession, utcnow

SESSION_COOKIE = "bs_session"
# Native apps send the token of their login as a bearer token instead of a cookie.
APP_TOKEN_PREFIX = "ba_"
SESSION_DAYS = 30
SESSION_MAX_AGE = SESSION_DAYS * 24 * 60 * 60

_USERNAME_RE = re.compile(r"^[A-Za-z0-9_.-]{3,32}$")
_hasher = PasswordHasher()


def hash_password(password: str) -> str:
    return _hasher.hash(password)


def verify_password(password_hash: str, password: str) -> bool:
    try:
        return _hasher.verify(password_hash, password)
    except (InvalidHashError, VerificationError):
        return False


def validate_username(username: str) -> str:
    stripped = username.strip()
    if not _USERNAME_RE.fullmatch(stripped):
        raise AppError(
            422,
            "invalid_username",
            "Username must be 3-32 characters using letters, digits, '.', '_' or '-'",
        )
    return stripped


def validate_password(password: str) -> None:
    if len(password) < 8:
        raise AppError(422, "password_too_short", "Password must be at least 8 characters")


def session_id_for(token: str, secret: str) -> str:
    return hmac.new(secret.encode("utf-8"), token.encode("utf-8"), hashlib.sha256).hexdigest()


def create_session(
    db: Session, settings: Settings, user: User, user_agent: str | None, prefix: str = ""
) -> str:
    token = prefix + secrets.token_urlsafe(32)
    now = utcnow()
    db.add(
        UserSession(
            id=session_id_for(token, settings.session_secret),
            user_id=user.id,
            created_at=now,
            last_seen_at=now,
            expires_at=now + timedelta(days=SESSION_DAYS),
            user_agent=user_agent[:300] if user_agent else None,
        )
    )
    db.commit()
    return token


def create_api_token(db: Session, settings: Settings, user: User, name: str) -> tuple[ApiToken, str]:
    token = "bs_" + secrets.token_urlsafe(32)
    api_token = ApiToken(
        user_id=user.id,
        name=name,
        token_hash=session_id_for(token, settings.session_secret),
        created_at=utcnow(),
    )
    db.add(api_token)
    db.commit()
    return api_token, token


def create_bridge(db: Session, settings: Settings, owner: User, name: str) -> tuple[Bridge, str]:
    token = "bb_" + secrets.token_urlsafe(32)
    bridge = Bridge(
        owner_id=owner.id,
        name=name,
        token_hash=session_id_for(token, settings.session_secret),
        shared=True,
        created_at=utcnow(),
    )
    db.add(bridge)
    db.commit()
    return bridge, token


def set_session_cookie(response: Response, settings: Settings, token: str) -> None:
    response.set_cookie(
        key=SESSION_COOKIE,
        value=token,
        max_age=SESSION_MAX_AGE,
        httponly=True,
        samesite="lax",
        path="/",
        secure=settings.secure_cookies,
    )


def clear_session_cookie(response: Response, settings: Settings) -> None:
    response.delete_cookie(
        key=SESSION_COOKIE,
        path="/",
        httponly=True,
        samesite="lax",
        secure=settings.secure_cookies,
    )


def _settings(request: Request) -> Settings:
    settings: Settings = request.app.state.settings
    return settings


def current_session(request: Request, db: Session = Depends(get_db)) -> UserSession:
    if has_bearer(request.headers):
        # The Origin check is skipped for these requests, so the cookie must not count.
        token = _bearer_token(request)
        if token is not None and not token.startswith(APP_TOKEN_PREFIX):
            token = None
    else:
        token = request.cookies.get(SESSION_COOKIE)
    if not token:
        raise AppError(401, "not_authenticated", "Not authenticated")
    session_id = session_id_for(token, _settings(request).session_secret)
    user_session = db.get(UserSession, session_id)
    now = utcnow()
    if user_session is None or user_session.expires_at <= now:
        raise AppError(401, "not_authenticated", "Not authenticated")
    if user_session.last_seen_at < now - timedelta(hours=1):
        user_session.last_seen_at = now
        user_session.expires_at = now + timedelta(days=SESSION_DAYS)
        db.commit()
    return user_session


def current_user(session: UserSession = Depends(current_session), db: Session = Depends(get_db)) -> User:
    user = db.get(User, session.user_id)
    if user is None:
        raise AppError(401, "not_authenticated", "Not authenticated")
    return user


def _bearer_token(request: Request) -> str | None:
    header = request.headers.get("authorization")
    parts = header.split() if header else []
    if len(parts) != 2 or parts[0].lower() != "bearer":
        return None
    return parts[1]


def token_bridge(request: Request, db: Session = Depends(get_db)) -> Bridge:
    """The bridge of the bearer token; cookies are ignored (bridge protocol)."""
    token = _bearer_token(request)
    bridge: Bridge | None = None
    if token is not None:
        token_hash = session_id_for(token, _settings(request).session_secret)
        bridge = db.scalar(select(Bridge).where(Bridge.token_hash == token_hash))
    if bridge is None:
        raise AppError(401, "invalid_bridge_token", "Unknown bridge token")
    now = utcnow()
    if bridge.last_seen_at is None or bridge.last_seen_at < now - timedelta(minutes=1):
        bridge.last_seen_at = now
        db.commit()
    return bridge


def token_user(request: Request, db: Session = Depends(get_db)) -> User:
    token = _bearer_token(request)
    if token is None:
        raise AppError(401, "not_authenticated", "Not authenticated")
    token_hash = session_id_for(token, _settings(request).session_secret)
    api_token = db.scalar(select(ApiToken).where(ApiToken.token_hash == token_hash))
    if api_token is None:
        raise AppError(401, "not_authenticated", "Not authenticated")
    user = db.get(User, api_token.user_id)
    if user is None:
        raise AppError(401, "not_authenticated", "Not authenticated")
    now = utcnow()
    if api_token.last_used_at is None or api_token.last_used_at < now - timedelta(hours=1):
        api_token.last_used_at = now
        db.commit()
    return user


def require_admin(user: User = Depends(current_user)) -> User:
    if user.role != "admin":
        raise AppError(403, "forbidden", "Admin access required")
    return user


def delete_user_sessions(db: Session, user_id: int, except_id: str | None = None) -> None:
    statement = delete(UserSession).where(UserSession.user_id == user_id)
    if except_id is not None:
        statement = statement.where(UserSession.id != except_id)
    db.execute(statement)
    db.commit()
