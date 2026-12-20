"""App factory. Routers are discovered automatically: every module in betterspotify.api that defines
`router: APIRouter` is included, so feature tasks never edit this file to register endpoints."""

import importlib
import pkgutil
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import APIRouter, FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from betterspotify import api
from betterspotify.config import Settings, get_settings
from betterspotify.db import make_engine, make_sessionmaker
from betterspotify.errors import install_error_handlers
from betterspotify.logging_setup import setup_logging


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
            return FileResponse(candidate)
        return FileResponse(dist / "index.html")


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or get_settings()
    setup_logging(settings.log_level)

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        # Startup hooks (migrations, worker, daily jobs) are added here by later tasks.
        yield
        app.state.engine.dispose()

    app = FastAPI(title="betterspotify", lifespan=lifespan)
    app.state.settings = settings
    app.state.engine = make_engine(settings.db_path)
    app.state.sessionmaker = make_sessionmaker(app.state.engine)

    install_error_handlers(app)
    _include_routers(app)
    if settings.frontend_dist is not None and (settings.frontend_dist / "index.html").is_file():
        _mount_frontend(app, settings.frontend_dist)
    return app
