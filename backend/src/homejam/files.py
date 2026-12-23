"""Files as answers of the API."""

from pathlib import Path

from fastapi.responses import FileResponse
from sqlalchemy.orm import Session


def send_file(
    db: Session, path: Path, media_type: str, cache_control: str | None = None, filename: str | None = None
) -> FileResponse:
    """Give the database connection back before the file is sent. The dependency `get_db` ends only after the
    answer, and a player reads a song as slowly as it plays: a few of them would use up all connections, and
    then nothing on the server works any more."""
    db.close()
    headers = {"Cache-Control": cache_control} if cache_control is not None else None
    return FileResponse(path, media_type=media_type, headers=headers, filename=filename)
