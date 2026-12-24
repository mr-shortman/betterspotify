"""Pictures that users upload."""

import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

from fastapi import UploadFile

from homejam import paths
from homejam.config import Settings
from homejam.errors import AppError

# One byte more means the upload is too large.
MAX_PICTURE_BYTES = 5 * 1024 * 1024
_JPEG_MAGIC = b"\xff\xd8\xff"
_PNG_MAGIC = b"\x89PNG\r\n\x1a\n"
_WEBP_MAGIC = b"RIFF"


def is_supported_picture(data: bytes) -> bool:
    """Magic bytes only; the declared content type and file name are never trusted."""
    if data.startswith(_JPEG_MAGIC) or data.startswith(_PNG_MAGIC):
        return True
    return len(data) >= 12 and data.startswith(_WEBP_MAGIC) and data[8:12] == b"WEBP"


async def read_picture(file: UploadFile) -> bytes:
    """The uploaded file, when it is a picture of a kind and size the server takes."""
    chunks: list[bytes] = []
    total = 0
    while chunk := await file.read(64 * 1024):
        chunks.append(chunk)
        total += len(chunk)
        if total > MAX_PICTURE_BYTES:
            raise AppError(413, "too_large", "Cover image must be at most 5 MB")
    data = b"".join(chunks)
    if not is_supported_picture(data):
        raise AppError(400, "invalid_image", "Cover must be a JPEG, PNG or WebP image")
    return data


@contextmanager
def picture_file(settings: Settings, data: bytes) -> Iterator[Path]:
    """The picture as a file for ffmpeg, only as long as it is needed."""
    folder = paths.tmp_dir(settings)
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / f"upload_{uuid.uuid4().hex}"
    try:
        path.write_bytes(data)
        yield path
    finally:
        path.unlink(missing_ok=True)
