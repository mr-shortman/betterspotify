"""The Android app, handed out by the server: the app updates itself from here, the web app offers it for
download.

`scripts/release-android.sh` puts the file and `android.json` into `DATA_DIR/apps`. Android only installs an
update that is signed with the key of the installed app, so the server is not trusted with that."""

import logging

from fastapi import APIRouter, Depends, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field, ValidationError
from sqlalchemy.orm import Session

from homejam.config import Settings
from homejam.db import get_db
from homejam.errors import AppError
from homejam.files import send_file
from homejam.models import User
from homejam.schemas import ApiModel
from homejam.security import current_user

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/apps", tags=["apps"])


class AndroidRelease(BaseModel):
    """`android.json`."""

    version_code: int = Field(gt=0)
    version_name: str = Field(pattern=r"^[0-9A-Za-z.+-]{1,30}$")
    file: str = Field(pattern=r"^homejam-[0-9]{1,10}\.apk$")


class AndroidAppOut(ApiModel):
    version_code: int
    version_name: str
    size_bytes: int


def _release(settings: Settings) -> AndroidRelease | None:
    try:
        release = AndroidRelease.model_validate_json((settings.apps_dir / "android.json").read_bytes())
    except FileNotFoundError:
        return None
    except (OSError, ValidationError):
        logger.warning("The description of the Android app cannot be read")
        return None
    return release if (settings.apps_dir / release.file).is_file() else None


@router.get("/android", response_model=AndroidAppOut | None)
def android_app(request: Request, _: User = Depends(current_user)) -> AndroidAppOut | None:
    """The newest version, or null when the server has none."""
    settings: Settings = request.app.state.settings
    release = _release(settings)
    if release is None:
        return None
    return AndroidAppOut(
        version_code=release.version_code,
        version_name=release.version_name,
        size_bytes=(settings.apps_dir / release.file).stat().st_size,
    )


@router.get("/android/file")
def android_file(
    request: Request, db: Session = Depends(get_db), _: User = Depends(current_user)
) -> FileResponse:
    settings: Settings = request.app.state.settings
    release = _release(settings)
    if release is None:
        raise AppError(404, "not_found", "This server has no Android app")
    return send_file(
        db,
        settings.apps_dir / release.file,
        "application/vnd.android.package-archive",
        "private, no-cache",
        filename=f"Homejam-{release.version_name}.apk",
    )
