import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLocale } from "../i18n";
import type { Album, AlbumDetail, Artist, ArtistDetail, Track } from "../lib/types";
import { resetPlayer, usePlayer } from "../player/store";
import { mockFetch, renderWithProviders } from "../test/render";
import { AlbumPage } from "../albums/AlbumPage";
import { ArtistPage } from "./ArtistPage";

function track(id: number, overrides: Partial<Track> = {}): Track {
  return {
    id,
    youtube_id: `vid0000000${id}`,
    soundcloud_url: null,
    uploaded: false,
    private: false,
    title: `Song ${id}`,
    artist: { id: 1, name: "Alpha" },
    album: null,
    year: null,
    duration_s: 180,
    status: "ready",
    error_code: null,
    error: null,
    has_cover: false,
    cover_color: null,
    gain_db: null,
    added_by: null,
    added_at: "2026-01-01T00:00:00Z",
    liked: false,
    can_delete: false,
    can_make_private: false,
    ...overrides,
  };
}

function album(id: number, overrides: Partial<Album> = {}): Album {
  return {
    id,
    title: `Album ${id}`,
    year: 2001,
    artist: { id: 1, name: "Alpha" },
    track_count: 1,
    cover_youtube_id: null,
    favorite: false,
    ...overrides,
  };
}

function artist(id: number, name: string, trackCount: number): Artist {
  return { id, name, track_count: trackCount };
}

function artistDetail(id: number, name: string, overrides: Partial<ArtistDetail> = {}): ArtistDetail {
  return {
    ...artist(id, name, 2),
    albums: [album(id)],
    appears_on: [],
    tracks: [track(id * 10 + 1), track(id * 10 + 2)],
    duration_s: 360,
    ...overrides,
  };
}

function albumDetail(id: number, overrides: Partial<AlbumDetail> = {}): AlbumDetail {
  return {
    ...album(id),
    tracks: [track(id * 10 + 1), track(id * 10 + 2)],
    duration_s: 360,
    ...overrides,
  };
}

function bodyOf(init?: RequestInit): Record<string, unknown> {
  return JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
}

function errorResponse(status: number, code: string, extra: Record<string, unknown> = {}): Response {
  return new Response(JSON.stringify({ error: { code, message: code, ...extra } }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function renderArtistPage(artistId = 1) {
  return renderWithProviders(<ArtistPage />, { route: `/artists/${artistId}`, path: "/artists/:id" });
}

beforeEach(() => {
  useLocale.setState({ locale: "en" });
  resetPlayer();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ArtistPage", () => {
  it("lists albums and tracks and plays with the artist context", async () => {
    mockFetch({
      "GET /api/artists/1": () => artistDetail(1, "Alpha", { albums: [album(7, { title: "Best of" })] }),
    });
    renderArtistPage();
    await screen.findByRole("heading", { name: "Alpha" });
    expect(screen.getByText("Artist")).toBeTruthy();
    expect(screen.getByText("2 tracks · 6:00")).toBeTruthy();
    expect(screen.getByRole("link", { name: /Best of/ })).toBeTruthy();
    expect(screen.getByText("Song 11")).toBeTruthy();
    expect(screen.getByText("Song 12")).toBeTruthy();
    const playButtons = screen.getAllByRole("button", { name: "Play" });
    fireEvent.click(playButtons[0]!);
    const state = usePlayer.getState();
    expect(state.context).toEqual({ type: "artist", id: 1 });
    expect(state.queue.map((item) => item.id)).toEqual([11, 12]);
    expect(state.isPlaying).toBe(true);
  });

  it("shows albums, singles and appearances above the tracks, newest first", async () => {
    mockFetch({
      "GET /api/artists/1": () =>
        artistDetail(1, "Alpha", {
          albums: [
            album(1, { title: "Early", year: 1990, track_count: 12 }),
            album(2, { title: "Undated", year: null, track_count: 3 }),
            album(3, { title: "Late", year: 2020, track_count: 9 }),
            album(4, { title: "One song", year: 2024, track_count: 1 }),
          ],
          appears_on: [album(5, { title: "Mixtape", year: 2010, artist: { id: 2, name: "Beta" } })],
        }),
    });
    renderArtistPage();
    await screen.findByRole("heading", { name: "Alpha" });
    expect(screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent)).toEqual([
      "Albums",
      "Singles and single tracks",
      "Appears on",
      "Tracks",
    ]);
    const albumCards = screen
      .getAllByRole("link")
      .filter((link) => link.getAttribute("href")?.startsWith("/albums/"))
      .map((link) => link.parentElement?.textContent);
    expect(albumCards).toEqual([
      "Late2020 · 9 tracks",
      "Early1990 · 12 tracks",
      "Undated3 tracks",
      "One song2024",
      "MixtapeBeta · 2010",
    ]);
  });

  it("hides the rows without releases", async () => {
    mockFetch({ "GET /api/artists/1": () => artistDetail(1, "Alpha", { albums: [] }) });
    renderArtistPage();
    await screen.findByRole("heading", { name: "Alpha" });
    expect(screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent)).toEqual(["Tracks"]);
  });

  it("toggles shuffle when the queue belongs to this artist and keeps the current track", async () => {
    mockFetch({ "GET /api/artists/1": () => artistDetail(1, "Alpha") });
    usePlayer
      .getState()
      .playContext([track(11), track(12)], 1, { type: "artist", id: 1 });
    renderArtistPage();
    await screen.findByRole("heading", { name: "Alpha" });
    const shuffleButton = screen.getByRole("button", { name: "Shuffle" });
    expect(shuffleButton.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(shuffleButton);
    let state = usePlayer.getState();
    expect(state.shuffle).toBe(true);
    expect(state.index).toBe(1);
    expect(state.queue[state.index]?.id).toBe(12);
    expect(shuffleButton.getAttribute("aria-pressed")).toBe("true");
    expect(shuffleButton.className).toContain("bg-accent");
    fireEvent.click(shuffleButton);
    state = usePlayer.getState();
    expect(state.shuffle).toBe(false);
    expect(state.index).toBe(1);
    expect(state.queue[state.index]?.id).toBe(12);
  });

  it("shuffle-plays the artist with shuffle on when the queue has a different context", async () => {
    mockFetch({ "GET /api/artists/1": () => artistDetail(1, "Alpha") });
    usePlayer
      .getState()
      .playContext([track(99)], 0, { type: "artist", id: 9 });
    const random = vi.spyOn(Math, "random").mockReturnValue(0);
    renderArtistPage();
    await screen.findByRole("heading", { name: "Alpha" });
    fireEvent.click(screen.getByRole("button", { name: "Shuffle" }));
    random.mockRestore();
    const state = usePlayer.getState();
    expect(state.context).toEqual({ type: "artist", id: 1 });
    expect(state.shuffle).toBe(true);
    expect(state.index).toBe(0);
    expect(state.queue[state.index]?.id).toBe(11);
  });

  it("sends PATCH on rename and updates the header", async () => {
    let renamed = false;
    const patchBodies: Record<string, unknown>[] = [];
    mockFetch({
      "GET /api/artists/1": () => artistDetail(1, renamed ? "Beta" : "Alpha"),
      "PATCH /api/artists/1": (init) => {
        patchBodies.push(bodyOf(init));
        renamed = true;
        return artist(1, "Beta", 2);
      },
    });
    renderArtistPage();
    await screen.findByRole("button", { name: "Artist options" });
    fireEvent.click(screen.getByRole("button", { name: "Artist options" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Rename" }));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Beta" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(patchBodies).toHaveLength(1));
    expect(patchBodies[0]).toEqual({ name: "Beta" });
    await screen.findByRole("heading", { name: "Beta" });
  });

  it("offers the merge on 409 artist_exists and navigates to the target artist", async () => {
    const mergeBodies: Record<string, unknown>[] = [];
    mockFetch({
      "GET /api/artists/1": () => artistDetail(1, "Alpha"),
      "PATCH /api/artists/1": () => errorResponse(409, "artist_exists", { other_id: 9 }),
      "GET /api/artists/9": () => artistDetail(9, "Beta"),
      "POST /api/artists/1/merge": (init) => {
        mergeBodies.push(bodyOf(init));
        return artist(9, "Beta", 4);
      },
    });
    renderArtistPage();
    await screen.findByRole("button", { name: "Artist options" });
    fireEvent.click(screen.getByRole("button", { name: "Artist options" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Rename" }));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Beta" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("An artist named Beta already exists. Merge this artist into Beta?");
    fireEvent.click(screen.getByRole("button", { name: "Merge" }));
    await waitFor(() => expect(mergeBodies).toHaveLength(1));
    expect(mergeBodies[0]).toEqual({ into_id: 9 });
    await screen.findByRole("heading", { name: "Beta" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("reopens the rename form without the stale conflict error", async () => {
    mockFetch({
      "GET /api/artists/1": () => artistDetail(1, "Alpha"),
      "PATCH /api/artists/1": () => errorResponse(409, "artist_exists", { other_id: 9 }),
      "GET /api/artists/9": () => artistDetail(9, "Beta"),
    });
    renderArtistPage();
    await screen.findByRole("button", { name: "Artist options" });
    fireEvent.click(screen.getByRole("button", { name: "Artist options" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Rename" }));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Beta" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("An artist named Beta already exists. Merge this artist into Beta?");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Artist options" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Rename" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Alpha");
  });

  it("shows the merge question in German", async () => {
    useLocale.setState({ locale: "de" });
    mockFetch({
      "GET /api/artists/1": () => artistDetail(1, "Alpha"),
      "PATCH /api/artists/1": () => errorResponse(409, "artist_exists", { other_id: 9 }),
      "GET /api/artists/9": () => artistDetail(9, "Beta"),
      "POST /api/artists/1/merge": () => artist(9, "Beta", 4),
    });
    renderArtistPage();
    await screen.findByRole("button", { name: "Künstler-Optionen" });
    fireEvent.click(screen.getByRole("button", { name: "Künstler-Optionen" }));
    expect(screen.getByRole("menuitem", { name: "Umbenennen" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Zusammenführen mit…" })).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: "Umbenennen" }));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Beta" } });
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await screen.findByText("Es gibt schon einen Künstler namens Beta. Diesen Künstler mit Beta zusammenführen?");
  });

  it("shows the not-found message with a link back to the library", async () => {
    mockFetch({
      "GET /api/artists/99": () => errorResponse(404, "artist_not_found"),
    });
    renderArtistPage(99);
    await screen.findByText("Artist not found.");
    expect(screen.getByRole("link", { name: "Back to library" }).getAttribute("href")).toBe("/library");
  });
});

describe("MergeArtistDialog", () => {
  it("lists other artists, filters them, merges and navigates to the target", async () => {
    const mergeBodies: Record<string, unknown>[] = [];
    mockFetch({
      "GET /api/artists/1": () => artistDetail(1, "Alpha"),
      "GET /api/artists": () => [artist(1, "Alpha", 2), artist(2, "Beatles", 5), artist(3, "Bee Gees", 3)],
      "GET /api/artists/2": () => artistDetail(2, "Beatles"),
      "POST /api/artists/1/merge": (init) => {
        mergeBodies.push(bodyOf(init));
        return artist(2, "Beatles", 7);
      },
    });
    renderArtistPage();
    await screen.findByRole("button", { name: "Artist options" });
    fireEvent.click(screen.getByRole("button", { name: "Artist options" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Merge into…" }));
    expect(await screen.findByRole("button", { name: /Beatles/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Alpha/ })).toBeNull();
    fireEvent.change(screen.getByLabelText("Filter"), { target: { value: "bea" } });
    expect(screen.getByRole("button", { name: /Beatles/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Bee Gees/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Beatles/ }));
    expect(screen.getByText("All tracks and albums of Alpha move to Beatles. Alpha is removed.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Merge" }));
    await waitFor(() => expect(mergeBodies).toHaveLength(1));
    expect(mergeBodies[0]).toEqual({ into_id: 2 });
    await screen.findByRole("heading", { name: "Beatles" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("AlbumPage", () => {
  it("shows year, artist link and plays with the album context", async () => {
    mockFetch({
      "GET /api/albums/5": () => albumDetail(5, { title: "Greatest", year: 1999, track_count: 2 }),
    });
    renderWithProviders(<AlbumPage />, { route: "/albums/5", path: "/albums/:id" });
    await screen.findByRole("heading", { name: "Greatest" });
    const artistLinks = screen.getAllByRole("link", { name: "Alpha" });
    expect(artistLinks[0]!.getAttribute("href")).toBe("/artists/1");
    expect(screen.getByText("1999 · 2 tracks · 6:00")).toBeTruthy();
    expect(screen.queryByRole("columnheader", { name: "Album" })).toBeNull();
    expect(screen.getByText("Song 51")).toBeTruthy();
    const playButtons = screen.getAllByRole("button", { name: "Play" });
    fireEvent.click(playButtons[0]!);
    const state = usePlayer.getState();
    expect(state.context).toEqual({ type: "album", id: 5 });
    expect(state.queue.map((item) => item.id)).toEqual([51, 52]);
  });

  it("toggles shuffle when the queue belongs to this album and keeps the current track", async () => {
    mockFetch({ "GET /api/albums/5": () => albumDetail(5) });
    usePlayer
      .getState()
      .playContext([track(51), track(52)], 0, { type: "album", id: 5 });
    renderWithProviders(<AlbumPage />, { route: "/albums/5", path: "/albums/:id" });
    await screen.findByRole("heading", { name: "Album 5" });
    const shuffleButton = screen.getByRole("button", { name: "Shuffle" });
    expect(shuffleButton.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(shuffleButton);
    let state = usePlayer.getState();
    expect(state.shuffle).toBe(true);
    expect(state.index).toBe(0);
    expect(state.queue[state.index]?.id).toBe(51);
    expect(shuffleButton.getAttribute("aria-pressed")).toBe("true");
    expect(shuffleButton.className).toContain("bg-accent");
    fireEvent.click(shuffleButton);
    state = usePlayer.getState();
    expect(state.shuffle).toBe(false);
    expect(state.index).toBe(0);
    expect(state.queue[state.index]?.id).toBe(51);
  });

  it("shuffle-plays the album with shuffle on when the queue has a different context", async () => {
    mockFetch({ "GET /api/albums/5": () => albumDetail(5) });
    const random = vi.spyOn(Math, "random").mockReturnValue(0.99);
    renderWithProviders(<AlbumPage />, { route: "/albums/5", path: "/albums/:id" });
    await screen.findByRole("heading", { name: "Album 5" });
    fireEvent.click(screen.getByRole("button", { name: "Shuffle" }));
    random.mockRestore();
    const state = usePlayer.getState();
    expect(state.context).toEqual({ type: "album", id: 5 });
    expect(state.shuffle).toBe(true);
    expect(state.index).toBe(1);
    expect(state.queue[state.index]?.id).toBe(52);
  });

  it("shows the not-found message for an unknown album", async () => {
    mockFetch({
      "GET /api/albums/99": () => errorResponse(404, "album_not_found"),
    });
    renderWithProviders(<AlbumPage />, { route: "/albums/99", path: "/albums/:id" });
    await screen.findByText("Album not found.");
    expect(screen.getByRole("link", { name: "Back to library" })).toBeTruthy();
  });

  it("shows the play button in German", async () => {
    useLocale.setState({ locale: "de" });
    mockFetch({
      "GET /api/albums/5": () => albumDetail(5),
    });
    renderWithProviders(<AlbumPage />, { route: "/albums/5", path: "/albums/:id" });
    const playButtons = await screen.findAllByRole("button", { name: "Abspielen" });
    expect(playButtons.length).toBeGreaterThan(0);
    expect(screen.getByRole("heading", { name: "Album 5" })).toBeTruthy();
  });
});