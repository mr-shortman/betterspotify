import io
import json
import urllib.request
from collections.abc import Callable, Iterable
from pathlib import Path
from typing import Any
from urllib.error import URLError

import pytest

from betterspotify.config import Settings
from betterspotify.spotify import SpotifyError, WebPlayerSpotifyClient, urllib_fetch
from tests.spotify_fakes import FakeSpotifyClient, fake_spotify_playlist, fake_spotify_track

PLAYLIST_ID = "37i9dQZF1DX4UtSsGT1Sbe"
ARTIST_ID = "1Xyo4u8uXC1cM7sEhH4uY"
TRACK_ID = "39lSeqnyjZJejRuaREfyLL"
NOW = 1_700_000_000.0
USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0"
EMBED_URL = f"https://open.spotify.com/embed/playlist/{PLAYLIST_ID}"
ARTIST_EMBED_URL = f"https://open.spotify.com/embed/artist/{ARTIST_ID}"
QUERY_URL = "https://api-partner.spotify.com/pathfinder/v2/query"


def test_provider_responses_are_bounded(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("betterspotify.spotify._MAX_RESPONSE_BYTES", 4)
    monkeypatch.setattr(urllib.request.OpenerDirector, "open", lambda *a, **kw: io.BytesIO(b"12345"))
    with pytest.raises(OSError, match="too large"):
        urllib_fetch("GET", EMBED_URL, {}, None)


def test_catalog_requests_do_not_follow_redirects(monkeypatch: pytest.MonkeyPatch) -> None:
    calls = []

    def redirected(handler: Any, req: urllib.request.Request) -> Any:
        from email.message import Message
        from urllib.response import addinfourl

        calls.append(req.full_url)
        headers = Message()
        headers["Location"] = "https://other.example/"
        response: Any = addinfourl(io.BytesIO(b""), headers, req.full_url, 302)
        response.msg = "Found"
        return response

    monkeypatch.setattr(urllib.request.HTTPSHandler, "https_open", redirected)
    assert urllib_fetch("GET", EMBED_URL, {}, None) == (302, b"")
    assert calls == [EMBED_URL]


SAMPLE_RESPONSE: dict[str, Any] = {
    "data": {
        "playlistV2": {
            "__typename": "Playlist",
            "name": "All Out 80s",
            "uri": f"spotify:playlist:{PLAYLIST_ID}",
            "images": {
                "items": [
                    {
                        "sources": [
                            {
                                "height": None,
                                "url": "https://i.scdn.co/image/ab67706f",
                                "width": None,
                            }
                        ]
                    }
                ]
            },
            "content": {
                "__typename": "PlaylistItemsPage",
                "totalCount": 150,
                "items": [
                    {
                        "itemV2": {
                            "__typename": "TrackResponseWrapper",
                            "data": {
                                "__typename": "Track",
                                "uri": f"spotify:track:{TRACK_ID}",
                                "name": "Hungry Like the Wolf - 2009 Remaster",
                                "artists": {
                                    "items": [
                                        {
                                            "profile": {"name": "Duran Duran"},
                                            "uri": "spotify:artist:0lZoBs4Pzo7R89JM9lxwoT",
                                        }
                                    ]
                                },
                                "albumOfTrack": {
                                    "name": "Rio (Collector's Edition)",
                                    "uri": "spotify:album:02tfQwJSOLP77oCd9U8bqm",
                                },
                                "trackDuration": {"totalMilliseconds": 220626},
                                "playability": {"playable": True, "reason": "PLAYABLE"},
                            },
                        },
                        "addedAt": {"isoString": "2023-04-05T06:07:08Z"},
                    }
                ],
            },
        }
    }
}


def _artist_track(
    name: str,
    artists: list[str],
    *,
    album: str = "Album",
    track_id: str = "track1",
    duration_ms: int = 180_000,
    duration_key: str = "trackDuration",
) -> dict[str, Any]:
    return {
        "__typename": "Track",
        "uri": f"spotify:track:{track_id}",
        "name": name,
        "artists": {"items": [{"profile": {"name": artist}} for artist in artists]},
        "albumOfTrack": {"name": album},
        duration_key: {"totalMilliseconds": duration_ms},
    }


def sample_artist_response(total_count: int = 3) -> dict[str, Any]:
    return {
        "data": {
            "artistUnion": {
                "__typename": "Artist",
                "profile": {"name": "The Weeknd"},
                "discography": {
                    "all": {
                        "totalCount": total_count,
                        "items": [
                            {
                                "__typename": "AlbumRelease",
                                "name": "After Hours",
                                "tracks": {
                                    "items": [
                                        {
                                            "uid": "1",
                                            "track": _artist_track(
                                                "Blinding Lights",
                                                ["The Weeknd"],
                                                album="After Hours",
                                                track_id="a1",
                                                duration_ms=200_040,
                                            ),
                                        },
                                        {
                                            "uid": "2",
                                            "track": _artist_track(
                                                "Save Your Tears",
                                                ["The Weeknd", "Ariana Grande"],
                                                album="After Hours",
                                                track_id="a2",
                                                duration_ms=215_000,
                                            ),
                                        },
                                    ]
                                },
                            },
                            {
                                "__typename": "SingleRelease",
                                "name": "Starboy",
                                "tracks": {
                                    "items": [
                                        {
                                            "track": _artist_track(
                                                "Starboy",
                                                ["The Weeknd", "Daft Punk"],
                                                album="Starboy",
                                                track_id="a3",
                                            )
                                        }
                                    ]
                                },
                            },
                        ],
                    }
                },
            }
        }
    }


def embed_page(
    token: str = "tok1",
    expires_ms: int = int((NOW + 3600) * 1000),
    *,
    script: bool = True,
) -> tuple[int, bytes]:
    if not script:
        return 200, b"<html><body>no data</body></html>"
    next_data = {
        "props": {
            "pageProps": {
                "state": {
                    "settings": {
                        "session": {
                            "accessToken": token,
                            "accessTokenExpirationTimestampMs": expires_ms,
                        }
                    }
                }
            }
        }
    }
    html = (
        '<html><head><script id="__NEXT_DATA__" type="application/json">'
        f"{json.dumps(next_data)}</script></head></html>"
    )
    return 200, html.encode("utf-8")


def response_body(payload: dict[str, Any]) -> tuple[int, bytes]:
    return 200, json.dumps(payload).encode("utf-8")


def album_embed_page(
    album_name: str,
    artist: str,
    tracks: list[tuple[str, str, int]],
) -> tuple[int, bytes]:
    """Album embed page whose `__NEXT_DATA__` carries the full track list (title, artist, duration_ms)."""
    next_data = {
        "props": {
            "pageProps": {
                "state": {
                    "data": {
                        "entity": {
                            "name": album_name,
                            "subtitle": artist,
                            "trackList": [
                                {
                                    "uri": f"spotify:track:{track_id}",
                                    "title": title,
                                    "subtitle": artist,
                                    "duration": duration_ms,
                                }
                                for track_id, title, duration_ms in tracks
                            ],
                        }
                    }
                }
            }
        }
    }
    html = (
        '<html><head><script id="__NEXT_DATA__" type="application/json">'
        f"{json.dumps(next_data)}</script></head></html>"
    )
    return 200, html.encode("utf-8")


Responses = Iterable[tuple[int, bytes] | Exception]


def make_client(
    tmp_path: Path,
    embeds: Responses,
    posts: Responses,
    *,
    clock: Callable[[], float] = lambda: NOW,
    query_hash: str = "test-hash",
    artist_query_hash: str = "artist-test-hash",
) -> tuple[WebPlayerSpotifyClient, list[tuple[str, str, dict[str, str], bytes | None]]]:
    settings = Settings(
        data_dir=tmp_path,
        spotify_playlist_query_hash=query_hash,
        spotify_artist_query_hash=artist_query_hash,
    )
    requests: list[tuple[str, str, dict[str, str], bytes | None]] = []
    embed_iter = iter(embeds)
    post_iter = iter(posts)

    def fetch(method: str, url: str, headers: dict[str, str], body: bytes | None) -> tuple[int, bytes]:
        requests.append((method, url, headers, body))
        result = next(embed_iter if method == "GET" else post_iter)
        if isinstance(result, Exception):
            raise result
        return result

    return WebPlayerSpotifyClient(settings, fetch=fetch, clock=clock), requests


def test_fetch_playlist_from_web_player(tmp_path: Path) -> None:
    client, requests = make_client(
        tmp_path,
        [embed_page()],
        [response_body(SAMPLE_RESPONSE)],
    )
    playlist = client.fetch_playlist(PLAYLIST_ID)
    assert playlist.playlist_id == PLAYLIST_ID
    assert playlist.name == "All Out 80s"
    assert playlist.cover_url == "https://i.scdn.co/image/ab67706f"
    assert playlist.truncated is False
    assert len(playlist.tracks) == 1
    track = playlist.tracks[0]
    assert track.spotify_id == TRACK_ID
    assert track.title == "Hungry Like the Wolf - 2009 Remaster"
    assert track.artists == ("Duran Duran",)
    assert track.album == "Rio (Collector's Edition)"
    assert track.duration_ms == 220626
    assert track.year is None
    assert track.added_at == "2023-04-05T06:07:08Z"

    assert requests[0][0:2] == ("GET", EMBED_URL)
    assert requests[0][2]["User-Agent"] == USER_AGENT
    assert requests[0][3] is None
    method, url, headers, body = requests[1]
    assert (method, url) == ("POST", QUERY_URL)
    assert headers["Authorization"] == "Bearer tok1"
    assert headers["Content-Type"] == "application/json"
    assert headers["User-Agent"] == USER_AGENT
    assert body is not None
    payload = json.loads(body)
    assert payload == {
        "variables": {"uri": f"spotify:playlist:{PLAYLIST_ID}", "offset": 0, "limit": 500},
        "operationName": "fetchPlaylist",
        "extensions": {"persistedQuery": {"version": 1, "sha256Hash": "test-hash"}},
    }


def test_fetch_artist_from_web_player(tmp_path: Path) -> None:
    client, requests = make_client(
        tmp_path,
        [embed_page()],
        [response_body(sample_artist_response())],
    )
    artist = client.fetch_artist(ARTIST_ID)
    assert artist.playlist_id is None
    assert artist.name == "The Weeknd"
    assert artist.cover_url is None
    assert artist.truncated is False
    assert [track.title for track in artist.tracks] == ["Blinding Lights", "Save Your Tears", "Starboy"]
    assert [track.spotify_id for track in artist.tracks] == ["a1", "a2", "a3"]
    assert artist.tracks[0].artists == ("The Weeknd",)
    assert artist.tracks[1].artists == ("The Weeknd", "Ariana Grande")
    assert artist.tracks[0].album == "After Hours"
    assert artist.tracks[0].duration_ms == 200_040
    assert artist.tracks[0].added_at is None

    assert requests[0][0:2] == ("GET", ARTIST_EMBED_URL)
    method, url, headers, body = requests[1]
    assert (method, url) == ("POST", QUERY_URL)
    assert headers["Authorization"] == "Bearer tok1"
    assert body is not None
    assert json.loads(body) == {
        "variables": {"uri": f"spotify:artist:{ARTIST_ID}", "offset": 0, "limit": 500},
        "operationName": "queryArtistOverview",
        "extensions": {"persistedQuery": {"version": 1, "sha256Hash": "artist-test-hash"}},
    }


def test_fetch_artist_merges_top_tracks_and_release_tracks_with_dedup(tmp_path: Path) -> None:
    overview = {
        "data": {
            "artistUnion": {
                "__typename": "Artist",
                "profile": {"name": "The Weeknd"},
                "discography": {
                    "topTracks": {
                        "items": [
                            {
                                "track": _artist_track(
                                    "Blinding Lights",
                                    ["The Weeknd"],
                                    album="After Hours",
                                    track_id="dup1",
                                    duration_ms=200_040,
                                )
                            }
                        ]
                    },
                    "albums": {
                        "items": [
                            {"releases": {"items": [{"uri": "spotify:album:album1", "name": "After Hours"}]}}
                        ]
                    },
                    "singles": {"items": []},
                    "compilations": {"items": []},
                },
            }
        }
    }
    client, requests = make_client(
        tmp_path,
        [
            embed_page(),
            album_embed_page(
                "After Hours",
                "The Weeknd",
                [("dup1", "Blinding Lights", 200_040), ("b2", "Save Your Tears", 215_000)],
            ),
        ],
        [response_body(overview)],
    )
    artist = client.fetch_artist(ARTIST_ID)
    assert artist.name == "The Weeknd"
    assert [(t.spotify_id, t.title, t.album) for t in artist.tracks] == [
        ("dup1", "Blinding Lights", "After Hours"),
        ("b2", "Save Your Tears", "After Hours"),
    ]
    assert artist.tracks[1].artists == ("The Weeknd",)
    assert artist.tracks[1].duration_ms == 215_000
    assert artist.truncated is False
    assert [req[0] for req in requests] == ["GET", "POST", "GET"]


def test_fetch_artist_skips_unavailable_releases(tmp_path: Path) -> None:
    overview = {
        "data": {
            "artistUnion": {
                "__typename": "Artist",
                "profile": {"name": "The Weeknd"},
                "discography": {
                    "topTracks": {"items": []},
                    "albums": {
                        "items": [
                            {"releases": {"items": [{"uri": "spotify:album:album1", "name": "After Hours"}]}}
                        ]
                    },
                    "singles": {"items": []},
                    "compilations": {"items": []},
                },
            }
        }
    }
    client, _ = make_client(
        tmp_path,
        [embed_page(), (404, b"not found")],
        [response_body(overview)],
    )
    with pytest.raises(SpotifyError) as exc_info:
        client.fetch_artist(ARTIST_ID)
    assert exc_info.value.code == "empty_playlist"


def test_fetch_artist_with_empty_hash_is_unavailable(tmp_path: Path) -> None:
    settings = Settings(data_dir=tmp_path, spotify_artist_query_hash="")

    def fetch(*args: Any) -> tuple[int, bytes]:
        raise AssertionError("no request expected")

    client = WebPlayerSpotifyClient(settings, fetch=fetch)
    with pytest.raises(SpotifyError) as exc_info:
        client.fetch_artist(ARTIST_ID)
    assert exc_info.value.code == "spotify_unavailable"
    assert "SPOTIFY_ARTIST_QUERY_HASH" in exc_info.value.detail


def test_fetch_artist_reuses_cached_token_and_marks_truncated(tmp_path: Path) -> None:
    client, requests = make_client(
        tmp_path,
        [embed_page("tok1")],
        [response_body(SAMPLE_RESPONSE), response_body(sample_artist_response(total_count=501))],
    )
    client.fetch_playlist(PLAYLIST_ID)
    artist = client.fetch_artist(ARTIST_ID)
    assert artist.truncated is True
    assert [req[0] for req in requests] == ["GET", "POST", "POST"]
    assert requests[-1][2]["Authorization"] == "Bearer tok1"


def test_fetch_artist_maps_flat_and_alternative_track_shapes(tmp_path: Path) -> None:
    payload = {
        "data": {
            "artistUnion": {
                "__typename": "Artist",
                "profile": {"name": "Artist"},
                "discography": {
                    "tracks": {
                        "totalCount": 2,
                        "items": [
                            {
                                "track": _artist_track(
                                    "Song A",
                                    ["Artist"],
                                    track_id="flat1",
                                    duration_key="duration",
                                )
                            },
                            {
                                "itemV2": {
                                    "__typename": "TrackResponseWrapper",
                                    "data": _artist_track("Song B", ["Artist"], track_id="flat2"),
                                }
                            },
                            {
                                "itemV2": {
                                    "__typename": "EpisodeResponseWrapper",
                                    "data": {"__typename": "Episode", "name": "Episode"},
                                }
                            },
                        ],
                    }
                },
            }
        }
    }
    client, _ = make_client(tmp_path, [embed_page()], [response_body(payload)])
    artist = client.fetch_artist(ARTIST_ID)
    assert [track.title for track in artist.tracks] == ["Song A", "Song B"]
    assert artist.tracks[0].duration_ms == 180_000


def test_truncated_when_total_count_above_500(tmp_path: Path) -> None:
    response = json.loads(json.dumps(SAMPLE_RESPONSE))
    response["data"]["playlistV2"]["content"]["totalCount"] = 501
    client, _ = make_client(tmp_path, [embed_page()], [response_body(response)])
    playlist = client.fetch_playlist(PLAYLIST_ID)
    assert playlist.truncated is True


def test_token_is_cached_until_one_minute_before_expiry(tmp_path: Path) -> None:
    now = [NOW]
    expiry_ms = int((NOW + 3600) * 1000)
    client, requests = make_client(
        tmp_path,
        [embed_page("tok1", expiry_ms), embed_page("tok2", expiry_ms)],
        [
            response_body(SAMPLE_RESPONSE),
            response_body(SAMPLE_RESPONSE),
            response_body(SAMPLE_RESPONSE),
            response_body(SAMPLE_RESPONSE),
        ],
        clock=lambda: now[0],
    )
    client.fetch_playlist(PLAYLIST_ID)
    client.fetch_playlist(PLAYLIST_ID)
    assert [req[0] for req in requests] == ["GET", "POST", "POST"]
    assert requests[2][2]["Authorization"] == "Bearer tok1"

    now[0] = (expiry_ms - 60_000) / 1000 - 1
    client.fetch_playlist(PLAYLIST_ID)
    assert [req[0] for req in requests].count("GET") == 1

    now[0] = (expiry_ms - 60_000) / 1000
    client.fetch_playlist(PLAYLIST_ID)
    assert [req[0] for req in requests].count("GET") == 2
    assert requests[-1][2]["Authorization"] == "Bearer tok2"


def test_401_renews_token_and_retries_once(tmp_path: Path) -> None:
    client, requests = make_client(
        tmp_path,
        [embed_page("tok1"), embed_page("tok2")],
        [(401, b"unauthorized"), response_body(SAMPLE_RESPONSE)],
    )
    playlist = client.fetch_playlist(PLAYLIST_ID)
    assert playlist.name == "All Out 80s"
    assert [req[0] for req in requests] == ["GET", "POST", "GET", "POST"]
    assert requests[1][2]["Authorization"] == "Bearer tok1"
    assert requests[3][2]["Authorization"] == "Bearer tok2"


def test_second_401_is_unavailable(tmp_path: Path) -> None:
    client, _ = make_client(
        tmp_path,
        [embed_page("tok1"), embed_page("tok2")],
        [(401, b"unauthorized"), (401, b"unauthorized")],
    )
    with pytest.raises(SpotifyError) as exc_info:
        client.fetch_playlist(PLAYLIST_ID)
    assert exc_info.value.code == "spotify_unavailable"


def test_412_mentions_query_hash_setting(tmp_path: Path) -> None:
    client, _ = make_client(tmp_path, [embed_page()], [(412, b"Invalid query hash")])
    with pytest.raises(SpotifyError) as exc_info:
        client.fetch_playlist(PLAYLIST_ID)
    assert exc_info.value.code == "spotify_unavailable"
    assert "SPOTIFY_PLAYLIST_QUERY_HASH" in exc_info.value.detail


def test_not_found_playlist_response(tmp_path: Path) -> None:
    payload = {
        "data": {
            "playlistV2": {
                "__typename": "NotFound",
                "message": f"Object with uri spotify:playlist:{PLAYLIST_ID} not found",
            }
        }
    }
    client, _ = make_client(tmp_path, [embed_page()], [response_body(payload)])
    with pytest.raises(SpotifyError) as exc_info:
        client.fetch_playlist(PLAYLIST_ID)
    assert exc_info.value.code == "spotify_playlist_not_found"


def test_embed_page_404_is_not_found(tmp_path: Path) -> None:
    client, requests = make_client(tmp_path, [(404, b"")], [])
    with pytest.raises(SpotifyError) as exc_info:
        client.fetch_playlist(PLAYLIST_ID)
    assert exc_info.value.code == "spotify_playlist_not_found"
    assert len(requests) == 1


def test_embed_page_without_next_data_is_unavailable(tmp_path: Path) -> None:
    client, _ = make_client(tmp_path, [embed_page(script=False)], [])
    with pytest.raises(SpotifyError) as exc_info:
        client.fetch_playlist(PLAYLIST_ID)
    assert exc_info.value.code == "spotify_unavailable"


@pytest.mark.parametrize("method", ["GET", "POST"])
def test_network_error_is_unavailable(tmp_path: Path, method: str) -> None:
    embeds = [URLError("offline")] if method == "GET" else [embed_page()]
    posts = [] if method == "GET" else [URLError("offline")]
    client, _ = make_client(tmp_path, embeds, posts)
    with pytest.raises(SpotifyError) as exc_info:
        client.fetch_playlist(PLAYLIST_ID)
    assert exc_info.value.code == "spotify_unavailable"


def _item(wrapper_typename: str, data: dict[str, Any]) -> dict[str, Any]:
    return {"itemV2": {"__typename": wrapper_typename, "data": data}}


def _track_item(
    *,
    name: str = "Song",
    artists: list[dict[str, Any]] | None = None,
    duration_ms: Any = 200_000,
    playable: bool = True,
) -> dict[str, Any]:
    return _item(
        "TrackResponseWrapper",
        {
            "__typename": "Track",
            "uri": "spotify:track:abc",
            "name": name,
            "artists": {"items": artists if artists is not None else [{"profile": {"name": "Artist"}}]},
            "albumOfTrack": {"name": "Album"},
            "trackDuration": {"totalMilliseconds": duration_ms},
            "playability": {"playable": playable, "reason": "PLAYABLE" if playable else "UNPLAYABLE"},
        },
    )


def _playlist_payload(items: list[dict[str, Any]], total_count: int = 10) -> dict[str, Any]:
    return {
        "data": {
            "playlistV2": {
                "__typename": "Playlist",
                "name": "List",
                "content": {"totalCount": total_count, "items": items},
            }
        }
    }


def test_filtering_items_and_keeping_unplayable_tracks(tmp_path: Path) -> None:
    items = [
        _item("EpisodeResponseWrapper", {"__typename": "Episode", "name": "Episode"}),
        _item("LocalTrackResponseWrapper", {"__typename": "Track", "name": "Local"}),
        _track_item(artists=[]),
        _track_item(name="Unplayable", playable=False, duration_ms=0),
    ]
    client, _ = make_client(tmp_path, [embed_page()], [response_body(_playlist_payload(items))])
    playlist = client.fetch_playlist(PLAYLIST_ID)
    assert len(playlist.tracks) == 1
    track = playlist.tracks[0]
    assert track.title == "Unplayable"
    assert track.duration_ms is None
    assert track.year is None
    assert track.added_at is None


def test_only_unusable_items_is_empty_playlist(tmp_path: Path) -> None:
    items = [
        _item("EpisodeResponseWrapper", {"__typename": "Episode", "name": "Episode"}),
        _item("LocalTrackResponseWrapper", {"__typename": "Track", "name": "Local"}),
        _track_item(artists=[]),
    ]
    client, _ = make_client(tmp_path, [embed_page()], [response_body(_playlist_payload(items))])
    with pytest.raises(SpotifyError) as exc_info:
        client.fetch_playlist(PLAYLIST_ID)
    assert exc_info.value.code == "empty_playlist"


def test_cover_picks_largest_width_and_splits_artists(tmp_path: Path) -> None:
    payload = _playlist_payload(
        [
            _track_item(
                artists=[
                    {"profile": {"name": "Duran Duran"}},
                    {"profile": {"name": "  "}},
                    {"profile": {"name": "Guest"}},
                ]
            )
        ]
    )
    payload["data"]["playlistV2"]["images"] = {
        "items": [
            {
                "sources": [
                    {"url": "https://img/64", "width": 64},
                    {"url": "https://img/640", "width": 640},
                    {"url": "https://img/300", "width": 300},
                ]
            }
        ]
    }
    client, _ = make_client(tmp_path, [embed_page()], [response_body(payload)])
    playlist = client.fetch_playlist(PLAYLIST_ID)
    assert playlist.cover_url == "https://img/640"
    assert playlist.tracks[0].artists == ("Duran Duran", "Guest")


def test_fake_spotify_client_and_builders() -> None:
    track = fake_spotify_track("Song", spotify_id="abc")
    playlist = fake_spotify_playlist(tracks=[track], truncated=True)
    assert playlist.playlist_id == PLAYLIST_ID
    assert playlist.tracks == (track,)
    assert playlist.truncated is True
    assert track.artists == ("Artist A",)
    assert track.duration_ms == 200_000

    fake = FakeSpotifyClient({PLAYLIST_ID: playlist})
    assert fake.fetch_playlist(PLAYLIST_ID) is playlist
    assert fake.calls == [PLAYLIST_ID]
    with pytest.raises(SpotifyError) as exc_info:
        fake.fetch_playlist("unknown")
    assert exc_info.value.code == "spotify_playlist_not_found"
