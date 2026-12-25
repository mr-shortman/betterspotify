"""App factory. Routers are discovered automatically: every module in homejam.api that defines
`router: APIRouter` is included, so feature tasks never edit this file to register endpoints."""

import asyncio
import contextlib
import importlib
import pkgutil
import shutil
import threading
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import APIRouter, FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from homejam import api, paths
from homejam.config import MIN_SECRET_LENGTH, Settings, get_settings
from homejam.db import make_engine, make_sessionmaker
from homejam.downloader import YtDlpDownloader
from homejam.errors import install_error_handlers
from homejam.events import EventBus, publish_on_commit
from homejam.importer import PreviewCache
from homejam.logging_setup import setup_logging
from homejam.middleware import (
    BodyTimeoutMiddleware,
    OriginCheckMiddleware,
    SecurityHeadersMiddleware,
    origin_of,
)
from homejam.migrate import upgrade_to_head
from homejam.musicbrainz import MusicBrainz
from homejam.old_name import adopt_old_data
from homejam.party import measured_ms
from homejam.player import PlayerHub
from homejam.radio import RadioHub
from homejam.ratelimit import ACCOUNT_LIMIT, ACCOUNT_WINDOW_S, RateLimiter
from homejam.scanner import Scanner
from homejam.scheduler import Scheduler
from homejam.setup_code import SetupCode
from homejam.smart_shuffle import SmartShuffle
from homejam.sound import SoundHub
from homejam.spotify import WebPlayerSpotifyClient, urllib_fetch
from homejam.spotify_matcher import SpotifyMatcher
from homejam.text_encoder import TextEncoder
from homejam.worker import Worker
from homejam.ytdlp_admin import RestartController
from homejam.ytmusic import WebYtMusicClient
from homejam.ytmusic_library import ReleaseLookup

# Leave room for batches of plays and bridge reports. The player has its own 256 KiB limit.
MAX_BODY_BYTES = 512 * 1024


def _include_routers(app: FastAPI) -> None:
    for info in sorted(pkgutil.iter_modules(api.__path__), key=lambda m: m.name):
        module = importlib.import_module(f"{api.__name__}.{info.name}")
        router = getattr(module, "router", None)
        if isinstance(router, APIRouter):
            app.include_router(router)


def _mount_frontend(app: FastAPI, dist: Path) -> None:
    """Serve the built SPA: real files from dist/, index.html for every other non-API path."""
    if (dist / "assets").is_dir():
        app.mount("/assets", StaticFiles(directory=dist / "assets"), name="assets")

    @app.get("/{path:path}", include_in_schema=False)
    def spa(path: str) -> FileResponse:
        if path.startswith("api/"):
            raise HTTPException(status_code=404)
        candidate = (dist / path).resolve()
        if path and candidate.is_file() and candidate.is_relative_to(dist.resolve()):
            # Service worker and its registration must always be revalidated.
            headers = {"Cache-Control": "no-cache"} if path in ("sw.js", "registerSW.js") else None
            return FileResponse(candidate, headers=headers)
        return FileResponse(dist / "index.html")


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or get_settings()
    if settings.require_https and not settings.secure_cookies:
        raise RuntimeError("Set PUBLIC_URL to the external https:// address of the server")
    if settings.secure_cookies and settings.secret_is_weak:
        raise RuntimeError(
            f"SESSION_SECRET needs at least {MIN_SECRET_LENGTH} random characters when PUBLIC_URL is https, "
            "for example from `openssl rand -hex 32`"
        )
    setup_logging(settings.log_level)

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        app.state.events.bind_loop(asyncio.get_running_loop())
        app.state.bridge_events.bind_loop(asyncio.get_running_loop())
        upgrade_to_head(app.state.engine)
        app.state.setup_code.announce(app.state.sessionmaker)
        app.state.player.start()
        app.state.radio.load()
        app.state.worker.recover()
        tmp = paths.tmp_dir(settings)
        shutil.rmtree(tmp, ignore_errors=True)
        tmp.mkdir(parents=True, exist_ok=True)
        for directory in (
            settings.audio_dir,
            settings.covers_dir,
            settings.uploads_dir,
            settings.backups_dir,
            settings.models_dir,
            settings.apps_dir,
        ):
            directory.mkdir(parents=True, exist_ok=True)
        worker_task: asyncio.Task[None] | None = None
        matcher_task: asyncio.Task[None] | None = None
        scanner_task: asyncio.Task[None] | None = None
        scheduler_task: asyncio.Task[None] | None = None
        player_task: asyncio.Task[None] | None = None
        party_task: asyncio.Task[None] | None = None
        radio_task: asyncio.Task[None] | None = None
        if settings.run_background_tasks:
            worker: Worker = app.state.worker
            worker_task = asyncio.create_task(worker.run())
            matcher_task = asyncio.create_task(app.state.matcher.run())
            scanner_task = asyncio.create_task(app.state.scanner.run())
            scheduler_task = asyncio.create_task(app.state.scheduler.run())
            player_task = asyncio.create_task(app.state.player.run())
            party_task = asyncio.create_task(app.state.player.party.run())
            radio_task = asyncio.create_task(app.state.radio.run())
        yield
        if scanner_task is not None:
            scanner_task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await scanner_task
        if worker_task is not None:
            worker_task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await worker_task
        if matcher_task is not None:
            matcher_task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await matcher_task
        if scheduler_task is not None:
            scheduler_task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await scheduler_task
        if player_task is not None:
            player_task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await player_task
        if party_task is not None:
            party_task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await party_task
        if radio_task is not None:
            radio_task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await radio_task
        app.state.text_encoder.stop()
        app.state.engine.dispose()

    # No description of the API for strangers. Bodies are read before the login is checked, so they are small
    # unless an endpoint sets a limit of its own.
    app = FastAPI(title="Homejam", lifespan=lifespan, openapi_url=None, max_body_size=MAX_BODY_BYTES)
    app.state.settings = settings
    adopt_old_data(settings)
    # Two web apps can each upload three files in parallel. Shared with model uploads.
    app.state.upload_slots = threading.BoundedSemaphore(6)
    app.state.engine = make_engine(settings.db_path)
    app.state.sessionmaker = make_sessionmaker(app.state.engine)
    app.state.login_limiter = RateLimiter()
    app.state.account_limiter = RateLimiter(limit=ACCOUNT_LIMIT, window_s=ACCOUNT_WINDOW_S)
    app.state.setup_code = SetupCode()
    app.state.events = EventBus()
    publish_on_commit(app.state.sessionmaker, app.state.events)
    # Commands for bridges; here a "user id" is the id of a bridge.
    app.state.bridge_events = EventBus()
    app.state.player = PlayerHub(app.state.sessionmaker, app.state.events, app.state.bridge_events)
    app.state.player.party.measure = lambda track: measured_ms(settings, track)
    # High: the guests of a party share the address of its Wi-Fi, and the links cannot be guessed.
    app.state.party_limiter = RateLimiter(limit=300)
    app.state.party_search_limiter = RateLimiter(limit=60)
    app.state.sound = SoundHub(settings)
    app.state.smart_shuffle = SmartShuffle(app.state.sessionmaker, app.state.player, app.state.sound)
    app.state.text_encoder = TextEncoder(settings)
    app.state.ytmusic = WebYtMusicClient()
    app.state.fetch_picture = urllib_fetch
    app.state.release_lookup = ReleaseLookup(app.state.sessionmaker, app.state.events)
    app.state.downloader = YtDlpDownloader(settings, app.state.ytmusic)
    app.state.spotify_client = WebPlayerSpotifyClient(settings)
    app.state.preview_cache = PreviewCache()
    app.state.restart = RestartController()
    # The downloader is fetched through the lambda per item, so tests can replace app.state.downloader.
    app.state.worker = Worker(
        app.state.sessionmaker,
        settings,
        lambda: app.state.downloader,
        app.state.events,
        restart=app.state.restart,
    )
    app.state.matcher = SpotifyMatcher(
        app.state.sessionmaker,
        lambda: app.state.downloader,
        app.state.events,
    )

    app.state.radio = RadioHub(
        settings,
        app.state.sessionmaker,
        app.state.player,
        app.state.events,
        music=lambda: app.state.ytmusic,
        downloader=lambda: app.state.downloader,
        sound=app.state.sound,
        wake_worker=lambda: app.state.worker.wake(),
    )
    app.state.musicbrainz = MusicBrainz()
    app.state.scanner = Scanner(settings, app.state.sessionmaker, app.state.events, app.state.worker)
    app.state.scheduler = Scheduler(app.state)

    install_error_handlers(app)
    app.add_middleware(BodyTimeoutMiddleware)
    app.add_middleware(OriginCheckMiddleware, allowed_origin=origin_of(settings.public_url))
    app.add_middleware(SecurityHeadersMiddleware, https=settings.secure_cookies)
    _include_routers(app)
    if settings.frontend_dist is not None and (settings.frontend_dist / "index.html").is_file():
        _mount_frontend(app, settings.frontend_dist)
    return app
