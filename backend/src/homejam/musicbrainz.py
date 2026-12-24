"""MusicBrainz metadata only. The server never sends recordings or their fingerprints."""

import json
import re
import threading
import time
from functools import lru_cache
from typing import Any
from urllib.parse import urlencode
from uuid import UUID

from pydantic import BaseModel

from homejam.errors import AppError
from homejam.spotify import HttpFetch, urllib_fetch

_AGENT = "Homejam/0.1 (https://github.com/mr-shortman/homejam)"
_QUERY_SPECIAL = re.compile(r'([+\-&|!(){}\[\]^"~*?:\\/])')


class Recording(BaseModel):
    id: UUID
    title: str
    artist: str
    album: str | None
    duration_ms: int | None
    disambiguation: str | None


def _credit(row: dict[str, Any]) -> str:
    return "".join(
        (credit.get("name") or credit.get("artist", {}).get("name", "")) + credit.get("joinphrase", "")
        for credit in row.get("artist-credit", [])
    )


def _term(value: str) -> str:
    return '"' + _QUERY_SPECIAL.sub(r"\\\1", value) + '"'


def _unavailable() -> AppError:
    return AppError(503, "musicbrainz_unavailable", "MusicBrainz is not available")


class MusicBrainz:
    """One service per process. Bound the queue and share the one request per second across all users."""

    def __init__(self, fetch: HttpFetch = urllib_fetch) -> None:
        self._fetch = fetch
        self._lock = threading.Lock()
        self._next = 0.0
        self._cached = lru_cache(maxsize=64)(self._load)

    def _load(self, url: str, hour: int) -> dict[str, Any]:
        time.sleep(max(0, self._next - time.monotonic()))
        self._next = time.monotonic() + 1.05
        try:
            status, data = self._fetch("GET", url, {"User-Agent": _AGENT, "Accept": "application/json"}, None)
            if status == 404:
                return {}
            if status != 200:
                raise _unavailable()
            body = json.loads(data)
            if not isinstance(body, dict):
                raise _unavailable()
            return body
        except (OSError, ValueError) as exc:
            raise _unavailable() from exc

    def _get(self, resource: str, **params: str) -> dict[str, Any]:
        url = f"https://musicbrainz.org/ws/2/{resource}?" + urlencode({"fmt": "json", **params})
        if not self._lock.acquire(timeout=3):
            raise _unavailable()
        try:
            return self._cached(url, int(time.monotonic() // 3600))
        finally:
            self._lock.release()

    def _recordings(self, query: str) -> list[dict[str, Any]]:
        found: list[dict[str, Any]] = self._get("recording", query=query, limit="10").get("recordings", [])
        return found

    def search(self, title: str, artist: str, duration: int | None, isrc: str | None) -> list[Recording]:
        """By the ISRC. Without one, or when MusicBrainz does not know it, by title and artist."""
        by_name = f"recording:{_term(title)} AND artist:{_term(artist)}"
        try:
            found = self._recordings(f"isrc:{isrc}") if isrc else []
            matches = []
            for item in found or self._recordings(by_name):
                releases = item.get("releases") or []
                matches.append(
                    Recording(
                        id=item["id"],
                        title=item["title"],
                        artist=_credit(item),
                        album=releases[0].get("title") if releases else None,
                        duration_ms=item.get("length"),
                        disambiguation=item.get("disambiguation") or None,
                    )
                )
            if duration:
                matches.sort(key=lambda hit: abs((hit.duration_ms or 0) - 1000 * duration))
            return matches
        except (KeyError, TypeError, ValueError, AttributeError) as exc:
            raise _unavailable() from exc

    def disc(self, disc_id: str, count: int) -> list[dict[str, str]]:
        """Only the matching medium of a multi-CD release. An unknown disc still imports offline."""
        result = self._get(f"discid/{disc_id}", inc="recordings artist-credits discids", cdstubs="no")
        try:
            for release in result.get("releases", []):
                for medium in release["media"]:
                    tracks = medium.get("tracks", [])
                    if len(tracks) != count or not any(d["id"] == disc_id for d in medium.get("discs", [])):
                        continue
                    return [
                        {
                            "title": t.get("title") or t["recording"]["title"],
                            "artist": _credit(t) or _credit(t["recording"]) or _credit(release),
                            "album": release["title"],
                            "album_artist": _credit(release),
                            "date": release.get("date") or "",
                            "disc": str(medium["position"]),
                            "MUSICBRAINZ_TRACKID": str(UUID(t["recording"]["id"])),
                        }
                        for t in tracks
                    ]
        except (KeyError, TypeError, ValueError, AttributeError) as exc:
            raise _unavailable() from exc
        return []
