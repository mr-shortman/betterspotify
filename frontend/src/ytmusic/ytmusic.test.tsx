import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLocale } from "../i18n";
import type {
  JobDetail,
  JobItem,
  JobItemStatus,
  YtMusicAlbum,
  YtMusicArtist,
  YtMusicArtistRelease,
  YtMusicKind,
  YtMusicRelease,
  YtMusicTrack,
} from "../lib/types";
import { SearchPage } from "../search/SearchPage";
import { mockFetch, renderWithProviders } from "../test/render";
import { ToastViewport, useToast } from "../ui/Toast";
import { YtMusicAlbumPage } from "./YtMusicAlbumPage";
import { YtMusicArtistPage } from "./YtMusicArtistPage";

const ARTIST_ID = "UCRr1xG_2WIDs18a6cIiCxeA";

function song(n: number, overrides: Partial<YtMusicTrack> = {}): YtMusicTrack {
  return {
    youtube_id: `ytm0000000${n}`,
    title: `Song ${n}`,
    artists: ["Daft Punk", "Guest"],
    artist_ids: [ARTIST_ID, null],
    album: "Discovery",
    duration_s: 200,
    thumbnail_url: null,
    existing_track_id: null,
    ...overrides,
  };
}

function release(n: number, kind: YtMusicKind = "album"): YtMusicRelease {
  return {
    browse_id: `MPREb_${n}`,
    title: `Release ${n}`,
    artists: ["Daft Punk"],
    artist_ids: [ARTIST_ID],
    kind,
    year: 2001,
    thumbnail_url: "https://img.test/1.jpg",
  };
}

function job(...statuses: JobItemStatus[]): JobDetail {
  const items: JobItem[] = statuses.map((status, position) => ({
    id: position + 1,
    position,
    youtube_id: `ytm${position}`,
    title: `Item ${position}`,
    status,
    progress: 0,
    attempts: 0,
    error_code: null,
    error: null,
    track_id: position + 1,
    unresolved: status === "failed",
  }));
  return {
    id: 1,
    url: "https://music.youtube.com/",
    type: "playlist",
    title: "Job",
    status: "queued",
    total: items.length,
    done: 0,
    failed: 0,
    skipped: 0,
    cancelled: 0,
    unresolved: 0,
    archived_at: null,
    private: false,
    playlist_id: null,
    created_at: "2026-01-01T10:00:00Z",
    finished_at: null,
    user: { id: 1, username: "ada" },
    items,
  };
}

function bodyOf(init?: RequestInit): unknown {
  return JSON.parse(String(init?.body ?? "null"));
}

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{`${location.pathname}${location.search}`}</div>;
}

function renderAt(route: string) {
  return renderWithProviders(
    <>
      <Routes>
        <Route path="/search" element={<SearchPage />} />
        <Route path="/ytmusic/albums/:id" element={<YtMusicAlbumPage />} />
        <Route path="/ytmusic/artists/:id" element={<YtMusicArtistPage />} />
      </Routes>
      <LocationProbe />
      <ToastViewport />
    </>,
    { route },
  );
}

beforeEach(() => {
  useLocale.setState({ locale: "en" });
  useToast.setState({ messages: [] });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("YouTube Music search", () => {
  it("is asked a moment after the library, with the same query", async () => {
    const music = vi.fn(() => ({
      songs: [song(1)],
      albums: [release(1, "ep")],
      artists: [{ channel_id: ARTIST_ID, name: "Daft Punk", thumbnail_url: null }],
    }));
    mockFetch({
      "GET /api/search": () => ({ youtube: null, tracks: [], artists: [], albums: [], playlists: [] }),
      "GET /api/ytmusic/search": music,
    });
    renderAt("/search?q=daft");
    await screen.findByText('Nothing in your library for "daft"');
    await screen.findByText("Song 1");
    expect(music).toHaveBeenCalledTimes(1);
    const artistLinks = screen.getAllByRole("link", { name: "Daft Punk" });
    expect(artistLinks.map((link) => link.getAttribute("href"))).toEqual(
      // The artist itself, below the song and on the release.
      Array(3).fill(`/ytmusic/artists/${ARTIST_ID}`),
    );
    const releaseLink = screen.getByRole("link", { name: /Release 1/ });
    expect(releaseLink.getAttribute("href")).toBe("/ytmusic/albums/MPREb_1");
    expect(releaseLink.parentElement?.textContent).toBe("Release 1EP · Daft Punk · 2001");
  });

  it("downloads one song by its YouTube Music link and then shows it as in the library", async () => {
    let imported = false;
    const post = vi.fn((init?: RequestInit) => {
      expect(bodyOf(init)).toEqual({ url: "https://music.youtube.com/watch?v=ytm00000001", mode: "video" });
      imported = true;
      return job("queued");
    });
    mockFetch({
      "GET /api/ytmusic/search": () => ({
        songs: [song(1, { existing_track_id: imported ? 7 : null })],
        albums: [],
        artists: [],
      }),
      "POST /api/import": post,
    });
    renderAt("/search?q=daft");
    fireEvent.click(await screen.findByRole("button", { name: "Download Song 1" }));
    await screen.findByText("Download started: Song 1");
    await screen.findByRole("img", { name: "In the library" });
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("shows errors and empty results", async () => {
    mockFetch({
      "GET /api/ytmusic/search": () =>
        new Response(JSON.stringify({ error: { code: "ytmusic_unavailable", message: "x" } }), { status: 502 }),
    });
    renderAt("/search?q=daft");
    await screen.findByText("YouTube Music could not be reached. Try again later.");
    cleanup();
    mockFetch({ "GET /api/ytmusic/search": () => ({ songs: [], albums: [], artists: [] }) });
    renderAt("/search?q=daft");
    await screen.findByText('Nothing found on YouTube Music for "daft"');
  });

  it("offers to open a pasted artist link", async () => {
    mockFetch({
      "GET /api/search": () => ({ youtube: null, tracks: [], artists: [], albums: [], playlists: [] }),
    });
    const link = `https://music.youtube.com/channel/${ARTIST_ID}`;
    renderAt(`/search?q=${encodeURIComponent(link)}`);
    fireEvent.click(await screen.findByRole("button", { name: "Open" }));
    expect(screen.getByTestId("location").textContent).toBe(`/ytmusic/artists/${ARTIST_ID}`);
  });
});

describe("YtMusicAlbumPage", () => {
  function album(...tracks: YtMusicTrack[]): YtMusicAlbum {
    return { ...release(1), title: "Discovery", tracks };
  }

  it("downloads the whole album", async () => {
    const post = vi.fn(() => job("queued", "reused", "queued"));
    mockFetch({
      "GET /api/ytmusic/albums/MPREb_1": () => album(song(1), song(2, { youtube_id: null }), song(3)),
      "POST /api/ytmusic/albums/MPREb_1/import": post,
    });
    renderAt("/ytmusic/albums/MPREb_1");
    await screen.findByRole("heading", { name: "Discovery" });
    expect(screen.getAllByRole("button", { name: /^Download Song/ })).toHaveLength(2);
    expect(screen.getByText("Not available")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Download album" }));
    await screen.findByText(/Download of 2 tracks started/);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("has nothing to download when every available song is in the library", async () => {
    mockFetch({
      "GET /api/ytmusic/albums/MPREb_1": () => album(song(1, { existing_track_id: 4 }), song(2, { youtube_id: null })),
    });
    renderAt("/ytmusic/albums/MPREb_1");
    const button = await screen.findByRole("button", { name: "In the library" });
    expect((button as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("YtMusicArtistPage", () => {
  function listed(n: number, kind?: YtMusicKind, imported: YtMusicArtistRelease["imported"] = null) {
    return { ...release(n, kind), imported };
  }

  function artist(overrides: Partial<YtMusicArtist> = {}): YtMusicArtist {
    return {
      channel_id: ARTIST_ID,
      name: "Daft Punk",
      releases: [listed(3, "single"), listed(1), listed(2, "ep")],
      truncated: false,
      max_import_releases: 200,
      ...overrides,
    };
  }

  it("preselects everything and imports only what stays selected", async () => {
    const post = vi.fn((init?: RequestInit) => {
      expect(bodyOf(init)).toEqual({ album_ids: ["MPREb_1", "MPREb_3"] });
      return job("queued");
    });
    mockFetch({
      [`GET /api/ytmusic/artists/${ARTIST_ID}`]: () => artist(),
      [`POST /api/ytmusic/artists/${ARTIST_ID}/import`]: post,
    });
    renderAt(`/ytmusic/artists/${ARTIST_ID}`);
    await screen.findByRole("button", { name: "Download selection (3)" });
    const headings = screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent);
    expect(headings).toEqual(["Albums", "EPs", "Singles"]);

    fireEvent.click(screen.getByRole("checkbox", { name: "Select Release 2" }));
    fireEvent.click(screen.getByRole("button", { name: "Download selection (2)" }));
    await screen.findByText(/Download of 1 tracks started/);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("offers only what is missing", async () => {
    mockFetch({
      [`GET /api/ytmusic/artists/${ARTIST_ID}`]: () =>
        artist({ releases: [listed(1, "album", "all"), listed(2, "ep", "some"), listed(3, "single")] }),
    });
    renderAt(`/ytmusic/artists/${ARTIST_ID}`);
    await screen.findByRole("button", { name: "Download selection (2)" });
    expect(screen.queryByRole("checkbox", { name: "Select Release 1" })).toBeNull();
    screen.getByText("2001 · In the library");
    screen.getByText("2001 · Partly in the library");
    fireEvent.click(screen.getByRole("button", { name: "Select none" }));
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));
    screen.getByRole("button", { name: "Download selection (2)" });
  });

  it("says when everything is there", async () => {
    mockFetch({
      [`GET /api/ytmusic/artists/${ARTIST_ID}`]: () =>
        artist({ releases: [listed(1, "album", "all"), listed(3, "single", "all")] }),
    });
    renderAt(`/ytmusic/artists/${ARTIST_ID}`);
    await screen.findByText("Everything from this artist is in the library");
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
    expect(screen.queryByRole("button", { name: /Download/ })).toBeNull();
  });

  it("keeps the selection within the limit of one import", async () => {
    mockFetch({ [`GET /api/ytmusic/artists/${ARTIST_ID}`]: () => artist({ max_import_releases: 2, truncated: true }) });
    renderAt(`/ytmusic/artists/${ARTIST_ID}`);
    await screen.findByRole("button", { name: "Download selection (2)" });
    screen.getByText("At most 2 releases can be downloaded at once.");
    screen.getByText("Only the first 3 releases are shown.");
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Release 3" }));
    const tooMany = screen.getByRole("button", { name: "Download selection (3)" }) as HTMLButtonElement;
    expect(tooMany.disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Select none" }));
    await waitFor(() => expect(screen.getAllByRole("checkbox").every((box) => !(box as HTMLInputElement).checked)).toBe(true));
    const list = screen.getByRole("heading", { name: "Albums" }).closest("section")!;
    expect(within(list).getAllByRole("listitem")).toHaveLength(1);
  });
});
