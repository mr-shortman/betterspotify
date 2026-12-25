import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLocation } from "react-router";
import { useLocale } from "../i18n";
import { useSortChoices } from "../lib/sortChoice";
import type { Album, Artist, Me, Playlist, Track } from "../lib/types";
import { mockFetch, renderWithProviders, sortBy } from "../test/render";
import { Sidebar } from "../layout/Sidebar";
import { LibraryPage } from "./LibraryPage";
import { PlaylistCover } from "../playlists/PlaylistCover";
import { NewPlaylistDialog } from "../playlists/NewPlaylistDialog";

function playlist(id: number, overrides: Partial<Playlist> = {}): Playlist {
  return {
    id,
    name: `Playlist ${id}`,
    description: "",
    visibility: "private",
    owner: { id: 1, username: "ada" },
    track_count: 0,
    duration_s: 0,
    cover_youtube_ids: [],
    has_custom_cover: false,
    followed: false,
    is_owner: true,
    can_add: true,
    can_reorder: true,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-02T00:00:00Z",
    ...overrides,
  };
}

function track(id: number, overrides: Partial<Track> = {}): Track {
  return {
    id,
    youtube_id: `vid0000000${id}`,
    soundcloud_url: null,
    uploaded: false,
    private: false,
    title: `Song ${id}`,
    artist: { id: 1, name: "Artist" },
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
    liked: true,
    can_delete: false,
    can_make_private: false,
    ...overrides,
  };
}

function artist(id: number, name: string, trackCount: number): Artist {
  return { id, name, track_count: trackCount };
}

function album(id: number, overrides: Partial<Album> = {}): Album {
  return {
    id,
    title: `Album ${id}`,
    year: 2020,
    artist: { id: 1, name: "Artist" },
    track_count: 5,
    cover_youtube_id: null,
    favorite: false,
    ...overrides,
  };
}

function me(overrides: Partial<Me> = {}): Me {
  return {
    id: 1,
    username: "ada",
    role: "user",
    created_at: "2026-01-01T00:00:00Z",
    locale: null,
    theme: "dark",
    color: "cover",
    normalize_volume: true,
    crossfade_s: 0,
    import_private: false,
    analyze_private: false,
    show_radios: true,
    smart_shuffle_every: 3,
    ...overrides,
  };
}

function jsonResponse(value: unknown) {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

/** Stubs fetch and answers `/api/playlists` per `scope` parameter and `/api/likes`, 404 for everything else. */
function stubPlaylists(library: Playlist[], discover: Playlist[], likes?: Track[]) {
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const parsed = new URL(url, "http://localhost");
    if (parsed.pathname === "/api/playlists") {
      return jsonResponse(parsed.searchParams.get("scope") === "discover" ? discover : library);
    }
    if (parsed.pathname === "/api/likes" && likes) {
      return jsonResponse(likes);
    }
    return new Response(JSON.stringify({ error: { code: "not_found", message: "unmatched" } }), {
      status: 404,
      headers: { "Content-Type": "application/json" },
    });
  });
}

function renderLibrary(route: string) {
  return renderWithProviders(<LibraryPage />, { route, path: "/library/:tab?" });
}

beforeEach(() => {
  useLocale.setState({ locale: "en" });
  localStorage.clear();
  useSortChoices.setState({ choices: {} });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("LibraryPage", () => {
  it("shows the Playlists tab for /library and the liked songs for /library/liked", async () => {
    stubPlaylists([playlist(1, { name: "Chill" })], []);
    renderLibrary("/library");
    await screen.findByRole("link", { name: /Chill/ });

    cleanup();
    mockFetch({ "GET /api/likes": () => [track(1, { title: "Favorited" })] });
    renderLibrary("/library/liked");
    await screen.findByText("Favorited");
    expect(screen.queryByRole("link", { name: /Chill/ })).toBeNull();
  });

  it("opens the liked songs from their card in the grid", async () => {
    stubPlaylists([playlist(1, { name: "Chill" })], [], [track(1, { title: "Favorited" })]);
    renderLibrary("/library");
    await screen.findByRole("link", { name: /Chill/ });
    fireEvent.click(screen.getByRole("link", { name: /Liked songs/ }));
    await screen.findByText("Favorited");
    expect(screen.queryByRole("link", { name: /Chill/ })).toBeNull();
  });

  it("lists discover playlists under Shared by others and hides the section when empty", async () => {
    stubPlaylists([playlist(1, { name: "Chill" })], [playlist(2, { name: "Party mix" })]);
    renderLibrary("/library");
    await screen.findByRole("heading", { name: "Shared by others" });
    expect(screen.getByRole("link", { name: /Party mix/ })).toBeTruthy();

    cleanup();
    stubPlaylists([playlist(1, { name: "Chill" })], []);
    renderLibrary("/library");
    await screen.findByRole("link", { name: /Chill/ });
    expect(screen.queryByRole("heading", { name: "Shared by others" })).toBeNull();
  });

  it("filters playlist names case- and accent-insensitively", async () => {
    stubPlaylists([playlist(1, { name: "Café Chill" }), playlist(2, { name: "Rock" })], []);
    renderLibrary("/library");
    await screen.findByRole("link", { name: /Café Chill/ });
    fireEvent.change(screen.getByLabelText("Filter"), { target: { value: "cafe" } });
    expect(screen.getByRole("link", { name: /Café Chill/ })).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Rock/ })).toBeNull();
  });

  it("sorts the playlists by change, creation and name in both directions", async () => {
    stubPlaylists(
      [
        playlist(1, { name: "Rock", created_at: "2026-01-03T00:00:00Z", updated_at: "2026-02-01T00:00:00Z" }),
        playlist(2, { name: "Chill", created_at: "2026-01-01T00:00:00Z", updated_at: "2026-02-03T00:00:00Z" }),
        playlist(3, { name: "Jazz", created_at: "2026-01-02T00:00:00Z", updated_at: "2026-02-02T00:00:00Z" }),
      ],
      [],
    );
    renderLibrary("/library");
    await screen.findByRole("link", { name: /Chill/ });
    const names = () => screen.getAllByRole("link", { name: /Rock|Chill|Jazz/ }).map((link) => link.textContent);
    expect(names()).toEqual(["Chill", "Jazz", "Rock"]);
    fireEvent.click(screen.getByRole("button", { name: "Newest first" }));
    expect(names()).toEqual(["Rock", "Jazz", "Chill"]);
    sortBy("Created");
    expect(names()).toEqual(["Rock", "Jazz", "Chill"]);
    sortBy("Name");
    expect(names()).toEqual(["Chill", "Jazz", "Rock"]);
    fireEvent.click(screen.getByRole("button", { name: "A to Z" }));
    expect(names()).toEqual(["Rock", "Jazz", "Chill"]);
  });

  it("sorts the playlists by when they were last heard, the ones never heard last", async () => {
    stubPlaylists(
      [
        playlist(1, { name: "Rock", last_played_at: null }),
        playlist(2, { name: "Chill", last_played_at: "2026-02-01T00:00:00Z" }),
        playlist(3, { name: "Jazz" }),
        playlist(4, { name: "Techno", last_played_at: "2026-02-02T00:00:00Z" }),
      ],
      [],
    );
    renderLibrary("/library");
    await screen.findByRole("link", { name: /Chill/ });
    const names = () => screen.getAllByRole("link", { name: /Rock|Chill|Jazz|Techno/ }).map((link) => link.textContent);
    sortBy("Last played");
    expect(names()).toEqual(["Techno", "Chill", "Rock", "Jazz"]);
    fireEvent.click(screen.getByRole("button", { name: "Newest first" }));
    expect(names()).toEqual(["Chill", "Techno", "Rock", "Jazz"]);
  });

  it("turns the liked songs around", async () => {
    mockFetch({ "GET /api/likes": () => [track(1, { title: "Last" }), track(2, { title: "First" })] });
    renderLibrary("/library/liked");
    await screen.findByText("Last");
    const titles = () => screen.getAllByText(/^(Last|First)$/).map((element) => element.textContent);
    expect(titles()).toEqual(["Last", "First"]);
    fireEvent.click(screen.getByRole("button", { name: "Newest first" }));
    expect(titles()).toEqual(["First", "Last"]);
  });

  it("renders album covers with title, artist and year and filters them", async () => {
    mockFetch({
      "GET /api/albums": () => [
        album(1, { title: "Abbey Road", artist: { id: 2, name: "The Beatles" } }),
        album(2, { title: "The Wall", artist: { id: 3, name: "Pink Floyd" } }),
      ],
    });
    renderLibrary("/library/albums");
    const abbeyRoad = await screen.findByRole("link", { name: /Abbey Road/ });
    expect(abbeyRoad.parentElement?.textContent).toBe("Abbey RoadThe Beatles · 2020");
    fireEvent.change(screen.getByLabelText("Filter"), { target: { value: "beatles" } });
    expect(screen.getByRole("link", { name: /Abbey Road/ })).toBeTruthy();
    expect(screen.queryByRole("link", { name: /The Wall/ })).toBeNull();
  });

  it("shows favorite albums first", async () => {
    mockFetch({
      "GET /api/albums": () => [
        album(1, { title: "Abbey Road" }),
        album(2, { title: "The Wall", favorite: true }),
        album(3, { title: "Wish You Were Here", favorite: true }),
      ],
    });
    renderLibrary("/library/albums");
    const favorites = await screen.findByRole("region", { name: "Favorites" });
    expect(within(favorites).getByRole("link", { name: /The Wall/ })).toBeTruthy();
    expect(within(favorites).getByRole("link", { name: /Wish You/ })).toBeTruthy();
    const others = screen.getByRole("region", { name: "All other albums" });
    expect(within(others).getByRole("link", { name: /Abbey Road/ })).toBeTruthy();
    expect(within(others).queryByRole("link", { name: /The Wall/ })).toBeNull();
    expect(favorites.compareDocumentPosition(others) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("shows the tabs and buttons in German", async () => {
    stubPlaylists([playlist(1, { name: "Chill" })], [playlist(2, { name: "Party mix" })]);
    useLocale.setState({ locale: "de" });
    renderLibrary("/library");
    await screen.findByRole("link", { name: /Chill/ });
    expect(screen.getByRole("link", { name: /Lieblingssongs/ })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Titel" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Neu" }));
    fireEvent.click(screen.getByRole("button", { name: /Neue Playlist/ }));
    expect(screen.getByRole("dialog", { name: "Neue Playlist" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Von anderen geteilt" })).toBeTruthy();
  });
});

describe("ArtistsTab", () => {
  it("sorted by track count shows the artist with more tracks first", async () => {
    mockFetch({
      "GET /api/artists": () => [artist(1, "Zebra", 10), artist(2, "Apple", 3)],
    });
    renderLibrary("/library/artists");
    await screen.findByRole("link", { name: /Apple/ });
    const links = screen.getAllByRole("link").filter((link) => /Zebra|Apple/.test(link.textContent ?? ""));
    expect(links[0]?.textContent).toContain("Apple");

    sortBy("Track count");
    const sorted = screen.getAllByRole("link").filter((link) => /Zebra|Apple/.test(link.textContent ?? ""));
    expect(sorted[0]?.textContent).toContain("Zebra");
    expect(sorted[0]?.getAttribute("href")).toBe("/artists/1");
  });

  it("offers no duplicates when there are none", async () => {
    mockFetch({ "GET /api/artists": () => [artist(1, "Zebra", 10)], "GET /api/artists/duplicates": () => [] });
    renderLibrary("/library/artists");
    await screen.findByRole("link", { name: /Zebra/ });
    expect(screen.queryByRole("button", { name: /duplicates/ })).toBeNull();
  });

  it("merges a possible duplicate into the chosen name and keeps others apart", async () => {
    let pairs = [
      { artists: [artist(1, "Achtiver", 15), artist(2, "AchtVier", 9)] },
      { artists: [artist(3, "Adele", 4), artist(4, "Adela", 1)] },
    ];
    const bodies: unknown[] = [];
    mockFetch({
      "GET /api/artists": () => pairs.flatMap((pair) => pair.artists),
      "GET /api/artists/duplicates": () => pairs,
      "POST /api/artists/1/merge": (init) => {
        bodies.push(JSON.parse(String(init?.body)));
        pairs = pairs.slice(1);
        return artist(2, "AchtVier", 24);
      },
      "POST /api/artists/4/distinct": (init) => {
        bodies.push(JSON.parse(String(init?.body)));
        pairs = [];
        return new Response(null, { status: 204 });
      },
    });
    renderLibrary("/library/artists");
    fireEvent.click(await screen.findByRole("button", { name: "Possible duplicates (2)" }));
    expect((screen.getByRole("radio", { name: "Keep Achtiver" }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole("radio", { name: "Keep AchtVier" }));
    fireEvent.click(screen.getAllByRole("button", { name: "Merge" })[0]!);
    await waitFor(() => expect(screen.queryByRole("radio", { name: "Keep AchtVier" })).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Not the same" }));
    await screen.findByText("No more duplicates.");
    expect(bodies).toEqual([{ into_id: 2 }, { other_id: 3 }]);
  });
});

describe("LikedPage", () => {
  it("filters liked songs by title, artist and album", async () => {
    mockFetch({
      "GET /api/likes": () => [
        track(1, { title: "Beyoncé", artist: { id: 2, name: "Beyoncé" } }),
        track(2, { title: "Rolling in the Deep", artist: { id: 3, name: "Adele" } }),
      ],
    });
    renderLibrary("/library/liked");
    await screen.findAllByText("Beyoncé");
    fireEvent.change(screen.getByLabelText("Filter"), { target: { value: "ad" } });
    expect(screen.getByText("Rolling in the Deep")).toBeTruthy();
    expect(screen.queryAllByText("Beyoncé")).toHaveLength(0);
  });
});

describe("PlaylistCover", () => {
  it("renders a 2x2 collage of four images", () => {
    renderWithProviders(
      <PlaylistCover playlist={playlist(1, { cover_youtube_ids: ["a", "b", "c", "d"] })} size={600} className="size-40" />,
    );
    expect(document.querySelectorAll("img")).toHaveLength(4);
    expect(document.querySelector("img")?.getAttribute("src")).toBe("/api/covers/a?size=120");
  });

  it("renders the first cover full size when there are fewer than four ids", () => {
    renderWithProviders(<PlaylistCover playlist={playlist(1, { cover_youtube_ids: ["a"] })} size={600} className="size-40" />);
    const images = document.querySelectorAll("img");
    expect(images).toHaveLength(1);
    expect(images[0]?.getAttribute("src")).toBe("/api/covers/a?size=600");
  });

  it("renders one image with the cover URL when there is a custom cover", () => {
    renderWithProviders(
      <PlaylistCover playlist={playlist(1, { has_custom_cover: true, updated_at: "2026-03-04T05:06:07Z" })} size={600} className="size-40" />,
    );
    const images = document.querySelectorAll("img");
    expect(images).toHaveLength(1);
    expect(images[0]?.getAttribute("src")).toBe("/api/playlists/1/cover?v=2026-03-04T05:06:07Z");
  });

  it("renders a placeholder without covers", () => {
    renderWithProviders(<PlaylistCover playlist={playlist(1)} size={600} className="size-40" />);
    expect(document.querySelectorAll("img")).toHaveLength(0);
  });
});

describe("Sidebar playlists", () => {
  it("lists the library playlists and links to them", async () => {
    mockFetch({
      "GET /api/auth/me": () => me(),
      "GET /api/playlists": () => [playlist(7, { name: "Road trip" })],
    });
    renderWithProviders(<Sidebar />, { route: "/" });
    const link = await screen.findByRole("link", { name: /Road trip/ });
    expect(link.getAttribute("href")).toBe("/playlists/7");
    expect(screen.getByText("Playlists")).toBeTruthy();
  });
});

function NewPlaylistHarness() {
  const location = useLocation();
  return (
    <>
      <NewPlaylistDialog open onClose={() => {}} />
      <div data-testid="location">{location.pathname}</div>
    </>
  );
}

describe("NewPlaylistDialog", () => {
  it("posts the name and navigates to the new playlist", async () => {
    let postedBody: unknown = null;
    mockFetch({
      "POST /api/playlists": (init) => {
        postedBody = JSON.parse(String(init?.body));
        return playlist(9, { name: "My mix" });
      },
    });
    renderWithProviders(<NewPlaylistHarness />, { route: "/library" });
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "My mix" } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/playlists/9"));
    expect(postedBody).toMatchObject({ name: "My mix", visibility: "private" });
  });
});