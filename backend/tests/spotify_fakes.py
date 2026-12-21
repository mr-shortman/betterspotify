"""Fake Spotify client and builders for tests (task 049, SPEC §3.6): no network."""

from collections.abc import Sequence
from typing import Any

from betterspotify.spotify import (
    SpotifyError,
    SpotifyPlaylist,
    SpotifyTrack,
)


def fake_spotify_track(
    title: str,
    artists: Sequence[str] = ("Artist A",),
    album: str | None = None,
    duration_ms: int | None = 200_000,
    spotify_id: str | None = None,
) -> SpotifyTrack:
    return SpotifyTrack(
        spotify_id=spotify_id,
        title=title,
        artists=tuple(artists),
        album=album,
        year=None,
        duration_ms=duration_ms,
    )


def fake_spotify_playlist(
    playlist_id: str | None = "37i9dQZF1DX4UtSsGT1Sbe",
    name: str = "Spotify Mix",
    tracks: Sequence[SpotifyTrack] = (),
    truncated: bool = False,
) -> SpotifyPlaylist:
    return SpotifyPlaylist(
        playlist_id=playlist_id,
        name=name,
        cover_url=None,
        tracks=tuple(tracks),
        truncated=truncated,
    )


class FakeSpotifyClient:
    """In-memory `SpotifyClient`: known playlists/artists, queued errors and a call log."""

    def __init__(
        self,
        playlists: dict[str, SpotifyPlaylist | SpotifyError] | None = None,
        artists: dict[str, SpotifyPlaylist | SpotifyError] | None = None,
    ) -> None:
        self.playlists: dict[str, SpotifyPlaylist | SpotifyError] = playlists or {}
        self.artists: dict[str, SpotifyPlaylist | SpotifyError] = artists or {}
        self.calls: list[str] = []
        self.artist_calls: list[str] = []

    def fetch_playlist(self, playlist_id: str) -> SpotifyPlaylist:
        self.calls.append(playlist_id)
        entry: Any = self.playlists.get(playlist_id)
        if entry is None:
            raise SpotifyError("spotify_playlist_not_found", f"Unknown playlist {playlist_id}")
        if isinstance(entry, SpotifyError):
            raise entry
        return entry

    def fetch_artist(self, artist_id: str) -> SpotifyPlaylist:
        self.calls.append(artist_id)
        self.artist_calls.append(artist_id)
        entry: Any = self.artists.get(artist_id)
        if entry is None:
            raise SpotifyError("spotify_playlist_not_found", f"Unknown artist {artist_id}")
        if isinstance(entry, SpotifyError):
            raise entry
        return entry
