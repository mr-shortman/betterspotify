"""Cut tracks: a track that plays only a part of its audio.

A cut is a file of its own with its own id in `Track.youtube_id`, because players, downloads on devices and
caches keep audio by that id. `Track.source_id` is the id of the whole audio, whose file stays: so a cut can
be changed or taken back without another download, and several tracks can be parts of one long video."""

import hashlib
import shutil
from base64 import urlsafe_b64encode

from pydantic import BaseModel, Field

from betterspotify import paths
from betterspotify.config import Settings
from betterspotify.errors import AppError
from betterspotify.models import Track

MIN_CUT_MS = 1000
MAX_CUT_MS = 2**31 - 1


class Cut(BaseModel):
    """Times in the whole audio; without an end the cut goes on until the audio is over."""

    start_ms: int = Field(default=0, ge=0, le=MAX_CUT_MS)
    end_ms: int | None = Field(default=None, ge=0, le=MAX_CUT_MS)


def checked_cut(cut: Cut | None, duration_ms: int | None) -> Cut | None:
    """The cut as it is stored, None when it leaves everything in; raises `invalid_cut`."""
    if cut is None:
        return None
    end_ms = cut.end_ms
    if end_ms is not None and duration_ms is not None and end_ms >= duration_ms:
        end_ms = None
    end = end_ms if end_ms is not None else duration_ms
    if end is not None and end - cut.start_ms < MIN_CUT_MS:
        raise AppError(422, "invalid_cut", "The end of a cut must be at least a second after its start")
    if cut.start_ms == 0 and end_ms is None:
        return None
    return Cut(start_ms=cut.start_ms, end_ms=end_ms)


def cut_id(source_id: str, cut: Cut | None) -> str:
    """The id of the audio, in the form of a YouTube id because covers, bridges and apps expect one."""
    if cut is None:
        return source_id
    digest = hashlib.sha256(f"{source_id} {cut.start_ms}-{cut.end_ms}".encode()).digest()
    return urlsafe_b64encode(digest).decode()[:11]


def set_cut(track: Track, source_id: str, cut: Cut | None) -> None:
    track.youtube_id = cut_id(source_id, cut)
    track.source_id = source_id if cut is not None else None
    track.cut_start_ms = cut.start_ms if cut is not None else None
    track.cut_end_ms = cut.end_ms if cut is not None else None


def copy_covers(settings: Settings, old_id: str, new_id: str) -> bool:
    """Whether both sizes are there now."""
    for size in paths.COVER_SIZES:
        old = paths.absolute(settings, paths.cover_rel_path(old_id, size))
        if not old.is_file():
            return False
        shutil.copyfile(old, paths.absolute(settings, paths.cover_rel_path(new_id, size)))
    return True
