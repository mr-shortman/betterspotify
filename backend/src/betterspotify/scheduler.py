"""Hourly background jobs.

Each tick checks for a daily SQLite backup and, when enabled, a daily yt-dlp upgrade. It deletes expired
sessions, old invites, devices, unused outputs, files that nobody imported and songs of the radio that
nobody kept. Finished imports go to the archive. `run()` ticks at startup and then every hour. Exceptions
are logged and the loop continues.
`lifespan` starts the scheduler when `settings.run_background_tasks` is on."""

import asyncio
import logging
from collections.abc import Callable
from datetime import datetime, timedelta

from sqlalchemy import delete, or_, select
from starlette.datastructures import State

from betterspotify.backup import run_backup
from betterspotify.cover_color import fill_missing_colors
from betterspotify.events import EventBus, changed
from betterspotify.jobs import archive_settled
from betterspotify.models import Invite, UserSession, get_server_state, set_server_state, utcnow
from betterspotify.player import PlayerHub
from betterspotify.radio import RadioHub
from betterspotify.security import SESSION_LIFETIME
from betterspotify.uploads import clean_up
from betterspotify.ytdlp_admin import RestartController, UpgradeResult, upgrade_ytdlp

logger = logging.getLogger(__name__)

# The tick runs every hour.
TICK_INTERVAL_S = 3600
# Backup and yt-dlp check run at most once a day.
DAILY_INTERVAL = timedelta(hours=24)
# Invites are deleted past this age, whether they expired or were used.
INVITE_RETENTION = timedelta(days=7)
# Browsers and apps are forgotten when they did not connect for this long.
DEVICE_RETENTION = timedelta(days=30)
# Outputs nobody added are deleted when no bridge has seen them for this long.
OUTPUT_RETENTION = timedelta(days=30)
# Uploaded files wait this long for their import.
UPLOAD_RETENTION = timedelta(days=7)
# Finished imports stay on the Downloads page this long.
ARCHIVE_AFTER = timedelta(hours=24)


class Scheduler:
    """The hourly tick. `upgrader` and `now` are attributes tests replace (no real upgrade, no network)."""

    def __init__(self, app_state: State) -> None:
        self._settings = app_state.settings
        self._engine = app_state.engine
        self._sessionmaker = app_state.sessionmaker
        self._player: PlayerHub = app_state.player
        self._events: EventBus = app_state.events
        self._radio: RadioHub = app_state.radio
        self._restart: RestartController = app_state.restart
        self.upgrader: Callable[[], UpgradeResult] = upgrade_ytdlp
        self.now: Callable[[], datetime] = utcnow

    async def tick(self, now: datetime) -> None:
        """One tick: backup and yt-dlp check when due, then outdated rows are deleted and covers without
        a color are measured."""
        await self._maybe_backup(now)
        if self._settings.ytdlp_updates:
            await self._maybe_check_ytdlp(now)
        self._cleanup(now)
        await asyncio.to_thread(self._radio.clean_up)
        if await asyncio.to_thread(fill_missing_colors, self._sessionmaker, self._settings):
            self._events.publish(changed("library"))

    async def run(self) -> None:
        """Tick at startup, then every hour until cancelled; a failing tick is logged and the loop
        continues."""
        while True:
            try:
                await self.tick(self.now())
            except Exception:
                logger.exception("Scheduler tick failed")
            await asyncio.sleep(TICK_INTERVAL_S)

    async def _maybe_backup(self, now: datetime) -> None:
        with self._sessionmaker() as db:
            if not _is_older(get_server_state(db, "last_backup_at"), now, DAILY_INTERVAL):
                return
        # VACUUM INTO blocks, so it runs in a thread.
        path = await asyncio.to_thread(run_backup, self._engine, self._settings, now.date())
        if path is not None:
            with self._sessionmaker() as db:
                set_server_state(db, "last_backup_at", now.isoformat())
                db.commit()

    async def _maybe_check_ytdlp(self, now: datetime) -> None:
        with self._sessionmaker() as db:
            if not _is_older(get_server_state(db, "ytdlp_last_check_at"), now, DAILY_INTERVAL):
                return
            # Set the key before the upgrade: a failure must not retry every hour.
            set_server_state(db, "ytdlp_last_check_at", now.isoformat())
            db.commit()
        try:
            result = await asyncio.to_thread(self.upgrader)
        except Exception:
            logger.warning("yt-dlp check failed", exc_info=True)
            return
        if result.changed:
            with self._sessionmaker() as db:
                set_server_state(db, "ytdlp_last_update_at", now.isoformat())
                db.commit()
            self._restart.request()
            logger.info(
                "yt-dlp updated from %s to %s, restart requested", result.old_version, result.new_version
            )

    def _cleanup(self, now: datetime) -> None:
        invite_cutoff = now - INVITE_RETENTION
        with self._sessionmaker() as db:
            expired = set(
                db.scalars(
                    select(UserSession.id).where(
                        or_(UserSession.expires_at <= now, UserSession.created_at <= now - SESSION_LIFETIME)
                    )
                )
            )
            sessions = db.execute(delete(UserSession).where(UserSession.id.in_(expired))).rowcount
            invites = db.execute(
                delete(Invite).where(or_(Invite.expires_at < invite_cutoff, Invite.used_at < invite_cutoff))
            ).rowcount
            db.commit()
            self._events.close_sessions(expired)
            devices = self._player.delete_old_devices(db, now - DEVICE_RETENTION)
            outputs = self._player.outputs.delete_unused(db, now - OUTPUT_RETENTION)
            uploads = clean_up(db, self._settings, now - UPLOAD_RETENTION)
            archived = archive_settled(db, now - ARCHIVE_AFTER, now)
        for user_id in archived:
            self._events.publish(changed("jobs", user_id))
        if uploads:
            self._events.publish(changed("uploads"))
        if sessions or invites or devices or outputs or uploads:
            logger.info(
                "Cleanup removed %s sessions, %s invites, %s devices, %s outputs and %s uploads",
                sessions,
                invites,
                devices,
                outputs,
                uploads,
            )


def _is_older(value: str | None, now: datetime, interval: timedelta) -> bool:
    """True when `value` is missing or older than `interval` before `now`; unparseable counts as missing."""
    if value is None:
        return True
    try:
        when = datetime.fromisoformat(value)
    except ValueError:
        return True
    return when < now - interval
