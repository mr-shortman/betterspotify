import json
from collections.abc import Callable, Iterable
from pathlib import Path
from typing import Any
from urllib.error import URLError

import pytest

from betterspotify.config import Settings
from betterspotify.spotify import SpotifyError, WebPlayerSpotifyClient
from tests.spotify_fakes import FakeSpotifyClient, fake_spotify_playlist, fake_spotify_track

PLAYLIST_ID = "37i9dQZF1DX4UtSsGT1Sbe"
TRACK_ID = "39lSeqnyjZJejRuaREfyLL"
NOW = 1_700_000_000.0
USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0"
EMBED_URL = f"https://open.spotify.com/embed/playlist/{PLAYLIST_ID}"
QUERY_URL = "https://api-partner.spotify.com/pathfinder/v2/query"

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


Responses = Iterable[tuple[int, bytes] | Exception]


def make_client(
    tmp_path: Path,
    embeds: Responses,
    posts: Responses,
    *,
    clock: Callable[[], float] = lambda: NOW,
    query_hash: str = "test-hash",
) -> tuple[WebPlayerSpotifyClient, list[tuple[str, str, dict[str, str], bytes | None]]]:
    settings = Settings(data_dir=tmp_path, spotify_playlist_query_hash=query_hash)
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
