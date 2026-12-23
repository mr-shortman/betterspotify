"""Cuts a track that is already in the library, from the whole audio that stays on the server (`cuts.py`)."""

from sqlalchemy import select
from sqlalchemy.orm import Session

from betterspotify import catalog, media, paths
from betterspotify.config import Settings
from betterspotify.cover_color import set_cover_color
from betterspotify.cuts import Cut, checked_cut, copy_covers, cut_id, set_cut
from betterspotify.errors import AppError
from betterspotify.importer import detach_items, move_spotify_matches
from betterspotify.models import ImportJobItem, Track


def cut_track(db: Session, settings: Settings, track: Track, cut: Cut) -> None:
    """Cut a loaded track, change its cut or, with a cut that leaves everything in, take it back. Commits."""
    queued = select(ImportJobItem.id).where(
        ImportJobItem.track_id == track.id, ImportJobItem.status == "queued"
    )
    if track.status in ("downloading", "processing") or db.scalar(queued.limit(1)) is not None:
        raise AppError(409, "track_busy", "Track is being downloaded")
    if track.status != "ready" or track.file_path is None:
        raise AppError(409, "track_not_ready", "Track is not ready yet")
    old_id = track.youtube_id
    source_id = track.source_id or old_id
    source = paths.absolute(settings, paths.audio_rel_path(source_id))
    if not source.is_file():
        raise AppError(404, "track_not_found", "Track file not found")
    wanted = checked_cut(cut, media.duration_ms(source))
    new_id = cut_id(source_id, wanted)
    if new_id == old_id:
        return
    # Each user and the shared library have every audio once.
    other = db.scalar(
        select(Track.id).where(Track.youtube_id == new_id, Track.private_to == track.private_to)
    )
    if other is not None:
        raise AppError(
            409, "source_in_use", "Another track already uses this audio", extra={"other_id": other}
        )

    audio_rel = paths.audio_rel_path(new_id)
    audio = paths.absolute(settings, audio_rel)
    # The same cut of somebody else has the same files; they may be playing right now.
    is_shared = catalog.is_source_shared(db, new_id, {track.id})
    is_new = wanted is not None and not (is_shared and audio.is_file())
    try:
        if wanted is not None and is_new:
            media.cut_audio(source, audio, wanted.start_ms, wanted.end_ms)
        info = media.probe_audio(audio)
        loudness = media.measure_loudness(audio)
    except media.MediaError as exc:
        if is_new:
            audio.unlink(missing_ok=True)
        raise AppError(422, "processing_failed", str(exc)) from exc

    # That took a while: somebody else may have changed the track.
    db.refresh(track)
    if track.youtube_id != old_id or track.status != "ready":
        if is_new:
            audio.unlink(missing_ok=True)
        raise AppError(409, "track_busy", "Track was changed meanwhile")
    covers = [paths.absolute(settings, paths.cover_rel_path(new_id, size)) for size in paths.COVER_SIZES]
    has_covers = is_shared and all(cover.is_file() for cover in covers)
    track.has_cover = has_covers or (track.has_cover and copy_covers(settings, old_id, new_id))
    detach_items(db, track)
    if track.private_to is None:
        move_spotify_matches(db, old_id, new_id)
    old_files = catalog.own_files(db, settings, [track])
    set_cut(track, source_id, wanted)
    track.file_path = audio_rel
    track.file_size = info.size_bytes
    track.codec = info.codec
    track.bitrate = info.bitrate_kbps
    track.duration_s = info.duration_s
    track.loudness_lufs = loudness
    track.gain_db = media.gain_for(loudness)
    set_cover_color(settings, track)
    catalog.delete_fingerprints(db)
    db.commit()
    for file in set(old_files) - set(catalog.own_files(db, settings, [track])):
        file.unlink(missing_ok=True)
