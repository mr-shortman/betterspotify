"""Stage the original and lossless files in the job directory before publishing a version."""

import os
import shutil
from dataclasses import dataclass
from pathlib import Path

from homejam import media, paths
from homejam.config import Settings
from homejam.cuts import Cut
from homejam.downloader import DownloadError
from homejam.schemas import SourceAudio


@dataclass
class PreparedSource:
    audio: SourceAudio
    files: list[tuple[Path, Path]]

    def install(self) -> None:
        """Called under the worker's write lock. Another user may just have imported the same source."""
        for staged, target in self.files:
            if not target.is_file():
                target.parent.mkdir(parents=True, exist_ok=True)
                staged.replace(target)


def prepare(
    settings: Settings,
    source: Path,
    source_id: str,
    info: SourceAudio,
    work_dir: Path,
    audio_id: str,
    cut: Cut | None,
) -> PreparedSource:
    """Hard-link the immutable input when possible. A failed conversion only leaves files in the job
    directory, which the worker removes. The upload stays available for a retry."""
    original = paths.absolute(settings, paths.original_rel_path(source_id))
    files: list[tuple[Path, Path]] = []
    if original.is_file():
        source = original
        info = media.probe_audio(source).source(source)
    else:
        staged = work_dir / "source.original"
        try:
            os.link(source, staged)
        except OSError:
            if not paths.has_space(settings, info.size_bytes):
                raise DownloadError("storage_full", "No space for original") from None
            shutil.copyfile(source, staged)
        files.append((staged, original))
        source = staged

    if info.flac:
        whole = paths.absolute(settings, paths.flac_rel_path(source_id))
        if not whole.is_file():
            if not paths.has_space(settings, info.size_bytes):
                raise DownloadError("storage_full", "No space for lossless audio")
            staged = work_dir / "source.flac"
            media.to_flac(source, staged, copy=info.codec == "flac")
            files.append((staged, whole))
            whole = staged
        if cut is not None:
            target = paths.absolute(settings, paths.flac_rel_path(audio_id))
            if not target.is_file():
                staged = work_dir / "cut.flac"
                media.to_flac(whole, staged, start_ms=cut.start_ms, end_ms=cut.end_ms)
                files.append((staged, target))
    return PreparedSource(info, files)


def cut_flac(settings: Settings, source_id: str, audio_id: str, cut: Cut) -> None:
    whole = paths.absolute(settings, paths.flac_rel_path(source_id))
    target = paths.absolute(settings, paths.flac_rel_path(audio_id))
    if not target.is_file():
        media.to_flac(whole, target, start_ms=cut.start_ms, end_ms=cut.end_ms)
