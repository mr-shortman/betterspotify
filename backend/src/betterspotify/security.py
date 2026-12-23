"""Passwords, sessions and auth dependencies."""

from __future__ import annotations

import hashlib
import hmac
import re
import secrets
import threading
from collections.abc import Callable, Coroutine, Iterator
from contextlib import contextmanager
from datetime import timedelta
from typing import Any

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError
from fastapi import Depends, Request, Response
from fastapi.concurrency import run_in_threadpool
from fastapi.routing import APIRoute
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from betterspotify.config import Settings
from betterspotify.db import begin_write, get_db
from betterspotify.errors import AppError
from betterspotify.middleware import has_bearer
from betterspotify.models import Analyzer, ApiToken, Bridge, User, UserSession, utcnow
from betterspotify.ratelimit import too_many_attempts

SESSION_COOKIE = "bs_session"
_TOKEN_RE = re.compile(r"[A-Za-z0-9_-]{43}")  # token_urlsafe(32), before any protocol prefix
# Native apps send the token of their login as a bearer token instead of a cookie.
APP_TOKEN_PREFIX = "ba_"
SESSION_DAYS = 30
SESSION_MAX_AGE = SESSION_DAYS * 24 * 60 * 60
# Regular use extends the idle timeout, but even a continuously active app must log in again.
SESSION_LIFETIME = timedelta(days=90)
# Enough for lists of more than 100,000 track ids.
MAX_LIST_BYTES = 2 * 1024 * 1024

MAX_USERNAME_LENGTH = 32
_USERNAME_RE = re.compile(rf"^[A-Za-z0-9_.-]{{3,{MAX_USERNAME_LENGTH}}}$")
_hasher = PasswordHasher()
# Every hash needs 64 MB and a core for a moment. Without a limit, a few dozen logins at once would take all
# the memory of a small server.
_hash_slots = threading.BoundedSemaphore(2)
HASH_WAIT_S = 3
MIN_PASSWORD_LENGTH = 10
MAX_PASSWORD_LENGTH = 200


@contextmanager
def _hash_slot() -> Iterator[None]:
    if not _hash_slots.acquire(timeout=HASH_WAIT_S):
        raise too_many_attempts()
    try:
        yield
    finally:
        _hash_slots.release()


def hash_password(password: str) -> str:
    with _hash_slot():
        return _hasher.hash(password)


def verify_password(password_hash: str, password: str) -> bool:
    if len(password) > MAX_PASSWORD_LENGTH:
        return False
    with _hash_slot():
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
    if len(password) < MIN_PASSWORD_LENGTH:
        raise AppError(
            422, "password_too_short", f"Password must be at least {MIN_PASSWORD_LENGTH} characters"
        )
    if len(password) > MAX_PASSWORD_LENGTH:
        raise AppError(422, "password_too_long", f"Password must be at most {MAX_PASSWORD_LENGTH} characters")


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


def create_analyzer(db: Session, settings: Settings, owner: User, name: str) -> tuple[Analyzer, str]:
    token = "bn_" + secrets.token_urlsafe(32)
    analyzer = Analyzer(
        owner_id=owner.id,
        name=name,
        token_hash=session_id_for(token, settings.session_secret),
        created_at=utcnow(),
    )
    db.add(analyzer)
    db.commit()
    return analyzer, token


def session_cookie(settings: Settings) -> str:
    return "__Host-" + SESSION_COOKIE if settings.secure_cookies else SESSION_COOKIE


def set_session_cookie(response: Response, settings: Settings, token: str) -> None:
    response.set_cookie(
        key=session_cookie(settings),
        value=token,
        max_age=SESSION_MAX_AGE,
        httponly=True,
        samesite="lax",
        path="/",
        secure=settings.secure_cookies,
    )


def clear_session_cookie(response: Response, settings: Settings) -> None:
    response.delete_cookie(
        key=session_cookie(settings),
        path="/",
        httponly=True,
        samesite="lax",
        secure=settings.secure_cookies,
    )


def _settings(request: Request) -> Settings:
    settings: Settings = request.app.state.settings
    return settings


def current_session(request: Request, db: Session = Depends(get_db)) -> UserSession:
    settings = _settings(request)
    if has_bearer(request.headers):
        # The Origin check is skipped for these requests, so the cookie must not count.
        token = _bearer_token(request, APP_TOKEN_PREFIX)
    else:
        token = request.cookies.get(session_cookie(settings))
        if token is not None and not _TOKEN_RE.fullmatch(token):
            token = None
    if not token:
        raise AppError(401, "not_authenticated", "Not authenticated")
    session_id = session_id_for(token, settings.session_secret)
    user_session = db.get(UserSession, session_id)
    now = utcnow()
    if (
        user_session is None
        or user_session.expires_at <= now
        or user_session.created_at <= now - SESSION_LIFETIME
    ):
        raise AppError(401, "not_authenticated", "Not authenticated")
    if user_session.last_seen_at < now - timedelta(hours=1):
        user_session.last_seen_at = now
        user_session.expires_at = min(
            now + timedelta(days=SESSION_DAYS), user_session.created_at + SESSION_LIFETIME
        )
        db.commit()
    return user_session


def current_user(session: UserSession = Depends(current_session), db: Session = Depends(get_db)) -> User:
    user = db.get(User, session.user_id)
    if user is None:
        raise AppError(401, "not_authenticated", "Not authenticated")
    return user


class LoginFirstRoute(APIRoute):
    """Check the login before FastAPI parses forms and JSON with a raised body limit."""

    def get_route_handler(self) -> Callable[[Request], Coroutine[Any, Any, Response]]:
        original = super().get_route_handler()
        # Decide from the route declaration, independently of the client's Content-Type.
        if self.body_field is None or self.max_body_size is None:
            return original

        def check(request: Request) -> None:
            with request.app.state.sessionmaker() as db:
                current_session(request, db)

        async def route_handler(request: Request) -> Response:
            await run_in_threadpool(check, request)
            return await original(request)

        return route_handler


def _bearer_token(request: Request, prefix: str) -> str | None:
    headers = request.headers.getlist("authorization")
    if len(headers) != 1:
        return None
    parts = headers[0].split()
    if len(parts) != 2 or parts[0].lower() != "bearer" or not parts[1].startswith(prefix):
        return None
    return parts[1] if _TOKEN_RE.fullmatch(parts[1][len(prefix) :]) else None


def token_bridge(request: Request, db: Session = Depends(get_db)) -> Bridge:
    """The bridge of the bearer token; cookies are ignored (bridge protocol)."""
    token = _bearer_token(request, "bb_")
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


def token_analyzer(request: Request, db: Session = Depends(get_db)) -> Analyzer:
    """The analyzer of the bearer token; cookies are ignored. Its results count for everybody, so it stops
    working when its owner is no longer an admin."""
    token = _bearer_token(request, "bn_")
    analyzer: Analyzer | None = None
    if token is not None:
        token_hash = session_id_for(token, _settings(request).session_secret)
        analyzer = db.scalar(
            select(Analyzer)
            .join(User, User.id == Analyzer.owner_id)
            .where(Analyzer.token_hash == token_hash, User.role == "admin")
        )
    if analyzer is None:
        raise AppError(401, "invalid_analyzer_token", "Unknown analyzer token")
    now = utcnow()
    if analyzer.last_seen_at is None or analyzer.last_seen_at < now - timedelta(seconds=30):
        analyzer.last_seen_at = now
        db.commit()
    return analyzer


def token_user(request: Request, db: Session = Depends(get_db)) -> User:
    token = _bearer_token(request, "bs_")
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


def begin_admin_write(db: Session, admin: User) -> None:
    """Keep an account or invite change in the same transaction as the final role check."""
    begin_write(db)
    if db.scalar(select(User.role).where(User.id == admin.id)) != "admin":
        raise AppError(403, "forbidden", "Admin access required")


def delete_user_sessions(db: Session, user_id: int, except_id: str | None = None) -> None:
    statement = delete(UserSession).where(UserSession.user_id == user_id)
    if except_id is not None:
        statement = statement.where(UserSession.id != except_id)
    db.execute(statement)
