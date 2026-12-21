import pytest

from betterspotify.spotify import (
    SPOTIFY_TRACK_LIMIT,
    SpotifyError,
    SpotifyTrack,
    canonical_artist_url,
    canonical_playlist_url,
    parse_spotify_artist_url,
    parse_spotify_csv,
    parse_spotify_playlist_url,
)
from betterspotify.youtube_url import UrlError

PLAYLIST_ID = "37i9dQZF1DX4UtSsGT1Sbe"
ARTIST_ID = "1Xyo4u8uXC1cM7sEhH4uY"
TRACK_ID = "39lSeqnyjZJejRuaREfyLL"


@pytest.mark.parametrize(
    "text",
    [
        f"https://open.spotify.com/playlist/{PLAYLIST_ID}?si=abc",
        f"open.spotify.com/intl-de/playlist/{PLAYLIST_ID}",
        f"www.open.spotify.com/playlist/{PLAYLIST_ID}/",
        f"https://open.spotify.com/embed/playlist/{PLAYLIST_ID}",
        f"spotify:playlist:{PLAYLIST_ID}",
    ],
)
def test_parse_spotify_playlist_url(text: str) -> None:
    assert parse_spotify_playlist_url(text) == PLAYLIST_ID


@pytest.mark.parametrize(
    "text",
    [
        f"https://open.spotify.com/track/{TRACK_ID}",
        "spotify:album:02tfQwJSOLP77oCd9U8bqm",
        "https://open.spotify.com/playlist/short",
        "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    ],
)
def test_parse_spotify_playlist_url_unsupported(text: str) -> None:
    with pytest.raises(UrlError) as exc_info:
        parse_spotify_playlist_url(text)
    assert exc_info.value.code == "unsupported_url"


@pytest.mark.parametrize("text", ["", "hello world", "spotify"])
def test_parse_spotify_playlist_url_invalid(text: str) -> None:
    with pytest.raises(UrlError) as exc_info:
        parse_spotify_playlist_url(text)
    assert exc_info.value.code == "invalid_url"


def test_canonical_playlist_url() -> None:
    assert canonical_playlist_url(PLAYLIST_ID) == f"https://open.spotify.com/playlist/{PLAYLIST_ID}"


@pytest.mark.parametrize(
    "text",
    [
        f"https://open.spotify.com/artist/{ARTIST_ID}?si=abc",
        f"open.spotify.com/intl-de/artist/{ARTIST_ID}",
        f"www.open.spotify.com/artist/{ARTIST_ID}/",
        f"https://open.spotify.com/embed/artist/{ARTIST_ID}",
        f"spotify:artist:{ARTIST_ID}",
    ],
)
def test_parse_spotify_artist_url(text: str) -> None:
    assert parse_spotify_artist_url(text) == ARTIST_ID


@pytest.mark.parametrize(
    "text",
    [
        f"https://open.spotify.com/playlist/{PLAYLIST_ID}",
        f"https://open.spotify.com/track/{TRACK_ID}",
        "spotify:album:02tfQwJSOLP77oCd9U8bqm",
        "https://open.spotify.com/artist/short",
        "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    ],
)
def test_parse_spotify_artist_url_unsupported(text: str) -> None:
    with pytest.raises(UrlError) as exc_info:
        parse_spotify_artist_url(text)
    assert exc_info.value.code == "unsupported_url"


@pytest.mark.parametrize("text", ["", "hello world", "spotify"])
def test_parse_spotify_artist_url_invalid(text: str) -> None:
    with pytest.raises(UrlError) as exc_info:
        parse_spotify_artist_url(text)
    assert exc_info.value.code == "invalid_url"


def test_canonical_artist_url() -> None:
    assert canonical_artist_url(ARTIST_ID) == f"https://open.spotify.com/artist/{ARTIST_ID}"


EXPORTIFY_CSV = (
    "Track URI,Track Name,Album Name,Artist Name(s),Release Date,Duration (ms)\n"
    f"spotify:track:{TRACK_ID},Hungry Like the Wolf - 2009 Remaster,Rio,Duran Duran,1982-05-10,220626\n"
)


def test_parse_spotify_csv_exportify() -> None:
    playlist = parse_spotify_csv(EXPORTIFY_CSV.encode("utf-8"), "Rio")
    assert playlist.playlist_id is None
    assert playlist.name == "Rio"
    assert playlist.cover_url is None
    assert playlist.truncated is False
    assert playlist.tracks == (
        SpotifyTrack(
            spotify_id=TRACK_ID,
            title="Hungry Like the Wolf - 2009 Remaster",
            artists=("Duran Duran",),
            album="Rio",
            year=1982,
            duration_ms=220626,
        ),
    )


TUNEMYMUSIC_CSV = (
    "Track name,Artist name,Album,Playlist name,Type,ISRC,Spotify - id\n"
    f'Under Armour,"KAROL G, Judeline;rusowsky",Kitara,My list,Track,,'
    f"\nOpen Arms,Journey,Greatest Hits,My list,Track,,https://open.spotify.com/track/{TRACK_ID}\n"
)


def test_parse_spotify_csv_tunemymusic() -> None:
    playlist = parse_spotify_csv(TUNEMYMUSIC_CSV.encode("utf-8"), "My list")
    assert playlist.name == "My list"
    assert playlist.tracks[0].artists == ("KAROL G", "Judeline", "rusowsky")
    assert playlist.tracks[1].spotify_id == TRACK_ID


@pytest.mark.parametrize(
    "cell",
    [
        f"spotify:track:{TRACK_ID}",
        TRACK_ID,
        f"https://open.spotify.com/track/{TRACK_ID}",
        f"https://open.spotify.com/track/{TRACK_ID}/",
    ],
)
def test_parse_spotify_csv_track_id_forms(cell: str) -> None:
    playlist = parse_spotify_csv(_csv(["Track URI,Title,Artist", f"{cell},Song,Artist"]), "Rio")
    assert playlist.tracks[0].spotify_id == TRACK_ID


@pytest.mark.parametrize(
    "cell",
    [
        f"https://open.spotify.com/track/{TRACK_ID}/extra",
        "https://open.spotify.com/track/short",
        "spotify:album:02tfQwJSOLP77oCd9U8bqm",
        "https://example.com/track/39lSeqnyjZJejRuaREfyLL",
    ],
)
def test_parse_spotify_csv_invalid_track_id_is_none(cell: str) -> None:
    playlist = parse_spotify_csv(_csv(["Track URI,Title,Artist", f"{cell},Song,Artist"]), "Rio")
    assert playlist.tracks[0].spotify_id is None


def test_parse_spotify_csv_bom_lowercase_headers_and_skipped_rows() -> None:
    data = (
        "\ufeffSong,Artist,Album\n"
        "Kept Title,Kept Artist,Kept Album\n"
        ",Missing Title,Album\n"
        "Missing Artist,,Album\n"
        "Missing Artist, ; ,Album\n"
    )
    playlist = parse_spotify_csv(data.encode("utf-8"), "")
    assert playlist.name == "Spotify playlist"
    assert playlist.tracks == (
        SpotifyTrack(
            spotify_id=None,
            title="Kept Title",
            artists=("Kept Artist",),
            album="Kept Album",
            year=None,
            duration_ms=None,
        ),
    )


def _csv(rows: list[str]) -> bytes:
    return "\n".join(rows).encode("utf-8")


def test_parse_spotify_csv_truncates_at_limit() -> None:
    playlist = parse_spotify_csv(
        _csv(["Title,Artist"] + [f"Song {i},Artist {i}" for i in range(SPOTIFY_TRACK_LIMIT + 1)]), "Big"
    )
    assert len(playlist.tracks) == SPOTIFY_TRACK_LIMIT
    assert playlist.truncated is True

    full = parse_spotify_csv(
        _csv(["Title,Artist"] + [f"Song {i},Artist {i}" for i in range(SPOTIFY_TRACK_LIMIT)]), "Big"
    )
    assert len(full.tracks) == SPOTIFY_TRACK_LIMIT
    assert full.truncated is False


def test_parse_spotify_csv_without_artist_column() -> None:
    with pytest.raises(SpotifyError) as exc_info:
        parse_spotify_csv(_csv(["Track Name,Album Name", "Song,Rio"]), "Rio")
    assert exc_info.value.code == "invalid_csv"


def test_parse_spotify_csv_header_only() -> None:
    with pytest.raises(SpotifyError) as exc_info:
        parse_spotify_csv(_csv(["Track URI,Track Name,Artist Name(s)"]), "Rio")
    assert exc_info.value.code == "empty_playlist"


def test_parse_spotify_csv_not_utf8() -> None:
    with pytest.raises(SpotifyError) as exc_info:
        parse_spotify_csv(b"\xff\xfe\x00", "Rio")
    assert exc_info.value.code == "invalid_csv"


def test_parse_spotify_csv_name_is_trimmed_and_capped() -> None:
    playlist = parse_spotify_csv(_csv(["Title,Artist", "Song,Artist"]), "  My list  ")
    assert playlist.name == "My list"
    capped = parse_spotify_csv(_csv(["Title,Artist", "Song,Artist"]), "x" * 150)
    assert capped.name == "x" * 100
