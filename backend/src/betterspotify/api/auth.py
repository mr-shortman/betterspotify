"""Setup, login, register, invite lookup and current-user endpoints."""

from typing import Any, cast

from fastapi import APIRouter, Depends, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import select, update
from sqlalchemy.engine import CursorResult
from sqlalchemy.orm import Session

from betterspotify.config import Settings
from betterspotify.db import begin_write, get_db
from betterspotify.errors import AppError
from betterspotify.events import CLIENT_ID_HEADER, EventBus
from betterspotify.models import Invite, User, UserSession, utcnow
from betterspotify.player import PlayerHub
from betterspotify.ratelimit import RateLimiter, login_rate_limit
from betterspotify.schemas import MeOut, UtcDateTime
from betterspotify.security import (
    APP_TOKEN_PREFIX,
    MAX_USERNAME_LENGTH,
    clear_session_cookie,
    create_session,
    current_session,
    current_user,
    hash_password,
    set_session_cookie,
    validate_password,
    validate_username,
    verify_password,
)
from betterspotify.setup_code import SetupCode

router = APIRouter(prefix="/api/auth", tags=["auth"], max_body_size=8 * 1024)

_DUMMY_HASH = hash_password("dummy-password-not-used-for-login")


class Credentials(BaseModel):
    username: str
    password: str


class SetupCredentials(Credentials):
    # From the log of the server, see `setup_code.py`.
    code: str


class AppCredentials(Credentials):
    device_name: str = Field(min_length=1, max_length=50)


class AppLoginOut(BaseModel):
    # Sent as `Authorization: Bearer`; readable only here.
    token: str
    user: MeOut


class InviteInfo(BaseModel):
    expires_at: UtcDateTime


def _settings(request: Request) -> Settings:
    settings: Settings = request.app.state.settings
    return settings


def _user_agent(request: Request) -> str | None:
    return request.headers.get("user-agent")


@router.get("/status")
def auth_status(db: Session = Depends(get_db)) -> dict[str, bool]:
    has_user = db.scalar(select(User.id).limit(1)) is not None
    return {"setup_required": not has_user}


@router.post("/setup", status_code=201, response_model=MeOut)
def setup(
    credentials: SetupCredentials,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
    _rate_limit: None = Depends(login_rate_limit),
) -> MeOut:
    if db.scalar(select(User.id).limit(1)) is not None:
        raise AppError(409, "setup_done", "Setup has already been completed")
    setup_code: SetupCode = request.app.state.setup_code
    if not setup_code.matches(credentials.code):
        raise AppError(403, "wrong_setup_code", "The setup code is in the log of the server")
    username = validate_username(credentials.username)
    validate_password(credentials.password)
    password_hash = hash_password(credentials.password)
    # Serialize the final check and insert, without holding the SQLite write lock during Argon2.
    begin_write(db)
    if db.scalar(select(User.id).limit(1)) is not None:
        raise AppError(409, "setup_done", "Setup has already been completed")
    user = User(
        username=username,
        password_hash=password_hash,
        role="admin",
        created_at=utcnow(),
    )
    db.add(user)
    db.flush()
    token = create_session(db, _settings(request), user, _user_agent(request))
    set_session_cookie(response, _settings(request), token)
    return MeOut.model_validate(user)


def _check_credentials(request: Request, db: Session, credentials: Credentials) -> User:
    username = credentials.username.strip()
    limiter: RateLimiter = request.app.state.account_limiter
    # Also for names that do not exist, so that the answer does not tell which ones do.
    account = username.lower()[:MAX_USERNAME_LENGTH]
    user = db.scalar(select(User).where(User.username == username))
    password_hash = user.password_hash if user is not None else _DUMMY_HASH
    valid = limiter.check(
        account, lambda: verify_password(password_hash, credentials.password) and user is not None
    )
    if user is None or not valid:
        raise AppError(401, "invalid_credentials", "Invalid username or password")
    # A password change or deletion during verification also invalidates this login.
    begin_write(db)
    current = db.get(User, user.id, populate_existing=True)
    if current is None or current.password_hash != password_hash:
        raise AppError(401, "invalid_credentials", "Invalid username or password")
    return current


@router.post("/login", response_model=MeOut)
def login(
    credentials: Credentials,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
    _rate_limit: None = Depends(login_rate_limit),
) -> MeOut:
    user = _check_credentials(request, db, credentials)
    token = create_session(db, _settings(request), user, _user_agent(request))
    set_session_cookie(response, _settings(request), token)
    return MeOut.model_validate(user)


@router.post("/app-login", response_model=AppLoginOut)
def app_login(
    credentials: AppCredentials,
    request: Request,
    db: Session = Depends(get_db),
    _rate_limit: None = Depends(login_rate_limit),
) -> AppLoginOut:
    """Login of a native app: the same kind of session, but the token goes into the answer."""
    user = _check_credentials(request, db, credentials)
    name = f"betterspotify app ({credentials.device_name.strip()})"
    token = create_session(db, _settings(request), user, name, prefix=APP_TOKEN_PREFIX)
    return AppLoginOut(token=token, user=MeOut.model_validate(user))


def _valid_invite(db: Session, token: str) -> Invite:
    """An invite is valid while unused and unexpired; unknown, used and expired all get the same 404."""
    invite = db.get(Invite, token)
    if (
        invite is None
        or invite.used_by is not None
        or invite.used_at is not None
        or invite.expires_at <= utcnow()
    ):
        raise AppError(404, "invite_invalid", "Invalid or expired invite")
    return invite


@router.get("/invite/{token}", response_model=InviteInfo)
def invite_info(token: str, db: Session = Depends(get_db)) -> InviteInfo:
    """Public invite check."""
    return InviteInfo(expires_at=_valid_invite(db, token).expires_at)


@router.post("/register", status_code=201, response_model=MeOut)
def register(
    token: str,
    credentials: Credentials,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
    _rate_limit: None = Depends(login_rate_limit),
) -> MeOut:
    _valid_invite(db, token)
    username = validate_username(credentials.username)
    validate_password(credentials.password)
    password_hash = hash_password(credentials.password)
    begin_write(db)
    if db.scalar(select(User.id).where(User.username == username)) is not None:
        raise AppError(409, "username_taken", "Username is already taken")
    settings = _settings(request)
    now = utcnow()
    user = User(
        username=username,
        password_hash=password_hash,
        role="user",
        created_at=now,
    )
    db.add(user)
    db.flush()
    # Mark the invite used with a conditional update so it cannot be used twice; the commit below
    # makes user creation and invite consumption one transaction.
    result = db.execute(
        update(Invite)
        .where(
            Invite.token == token,
            Invite.used_by.is_(None),
            Invite.used_at.is_(None),
            Invite.expires_at > now,
        )
        .values(used_by=user.id, used_at=now)
    )
    if not cast(CursorResult[Any], result).rowcount:
        db.rollback()
        raise AppError(404, "invite_invalid", "Invalid or expired invite")
    session_token = create_session(db, settings, user, _user_agent(request))
    set_session_cookie(response, settings, session_token)
    return MeOut.model_validate(user)


@router.post("/logout", status_code=204)
def logout(
    request: Request,
    response: Response,
    session: UserSession = Depends(current_session),
    db: Session = Depends(get_db),
) -> None:
    user_id, session_id = session.user_id, session.id
    db.delete(session)
    db.commit()
    player: PlayerHub = request.app.state.player
    client_id = request.headers.get(CLIENT_ID_HEADER)
    if client_id is not None:
        player.logged_out(user_id, client_id)
    bus: EventBus = request.app.state.events
    bus.close_sessions({session_id})
    clear_session_cookie(response, _settings(request))


@router.get("/me", response_model=MeOut)
def me(user: User = Depends(current_user)) -> MeOut:
    return MeOut.model_validate(user)
