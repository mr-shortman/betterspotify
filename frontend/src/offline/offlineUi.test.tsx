import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLocale } from "../i18n";
import { LikedPage } from "../library/LikedPage";
import { useConnection } from "../lib/connection";
import type { Me, PlaylistDetail, PlaylistEntry, Track } from "../lib/types";
import { PlaylistPage } from "../playlists/PlaylistPage";
import { SettingsPage } from "../settings/SettingsPage";
import { installFakeCaches } from "../test/fakeCaches";
import { mockFetch, renderWithProviders } from "../test/render";
import { useToast, ToastViewport } from "../ui/Toast";
import { DownloadButton } from "./DownloadButton";
import { DownloadsSection } from "./DownloadsSection";
import type { OfflineSource } from "./files";
import { offlineSupported } from "./files";
import { OfflineToasts } from "./OfflineToasts";
import { useOffline } from "./store";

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
    liked: false,
    can_delete: false,
    can_make_private: false,
    ...overrides,
  };
}

function entry(item: Track, position = 0): PlaylistEntry {
  return {
    track: item,
    position,
    added_by: null,
    added_at: "2026-01-01T00:00:00Z",
    can_remove: true,
  };
}

function playlistDetail(id: number, name: string, tracks: Track[]): PlaylistDetail {
  return {
    id,
    name,
    description: "",
    visibility: "private",
    owner: { id: 1, username: "ada" },
    track_count: tracks.length,
    duration_s: 180 * tracks.length,
    cover_youtube_ids: [],
    has_custom_cover: false,
    followed: false,
    is_owner: true,
    can_add: true,
    can_reorder: false,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    entries: tracks.map((item, index) => entry(item, index)),
  };
}

function playlistSource(id: number, tracks: Track[]): OfflineSource {
  return { key: `playlist:${id}`, type: "playlist", id, name: `Playlist ${id}`, tracks };
}

function likedSource(tracks: Track[]): OfflineSource {
  return { key: "liked", type: "liked", id: null, name: "", tracks };
}

function me(overrides: Partial<Me> = {}): Me {
  return {
    id: 1,
    username: "ada",
    role: "admin",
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

function audioResponse(size: number): Response {
  return new Response("audio-bytes", {
    status: 200,
    headers: { "Content-Type": "audio/mp4", "Content-Length": String(size) },
  });
}

function renderSettings() {
  mockFetch({
    "GET /api/auth/me": () => me(),
    "GET /api/me/sessions": () => [],
  });
  return renderWithProviders(<SettingsPage />, { route: "/settings/offline", path: "/settings/:section?" });
}

let originalStorage: PropertyDescriptor | undefined;

beforeEach(() => {
  originalStorage = Object.getOwnPropertyDescriptor(navigator, "storage");
  useLocale.setState({ locale: "en" });
  useToast.setState({ messages: [] });
  useConnection.setState({ online: true });
  useOffline.setState({
    userId: 1,
    sources: [],
    available: new Set<string>(),
    bytes: {},
    status: "idle",
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "serviceWorker");
  Reflect.deleteProperty(globalThis, "caches");
  if (originalStorage) {
    Object.defineProperty(navigator, "storage", originalStorage);
  } else {
    Reflect.deleteProperty(navigator, "storage");
  }
});

describe("without Cache Storage", () => {
  it("renders neither the download button nor the settings section", () => {
    expect(offlineSupported()).toBe(false);
    const source = playlistSource(1, [track(1)]);
    const { container } = renderWithProviders(
      <div>
        <DownloadButton source={source} />
        <DownloadsSection />
      </div>,
    );
    expect(container.textContent).toBe("");
  });
});

describe("DownloadButton", () => {
  it("downloads a playlist, shows the toast and progress, then Downloaded", async () => {
    installFakeCaches();
    let releaseSecond!: () => void;
    const secondGate = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });
    mockFetch({
      "GET /api/playlists/1": () =>
        playlistDetail(1, "Road trip", [
          track(1),
          track(2),
          track(3, { status: "pending" }),
        ]),
      "GET /api/playlists": () => [],
      "GET /api/tracks/1/stream": () => audioResponse(1024),
      "GET /api/tracks/2/stream": async () => {
        await secondGate;
        return audioResponse(2048);
      },
    });

    renderWithProviders(
      <>
        <PlaylistPage />
        <ToastViewport />
      </>,
      { route: "/playlists/1", path: "/playlists/:id" },
    );
    await screen.findByRole("heading", { name: "Road trip" });

    fireEvent.click(screen.getByRole("button", { name: "Download" }));
    expect(
      await screen.findByText("Downloading. Keep the app open until it is done."),
    ).toBeDefined();
    await waitFor(() =>
      expect(useOffline.getState().sources.some((source) => source.key === "playlist:1")).toBe(
        true,
      ),
    );

    await waitFor(() => expect(screen.getByText("1/2")).toBeDefined());
    const downloading = screen.getByRole("button", { name: "Downloading, 1 of 2" });
    expect(downloading.getAttribute("aria-pressed")).toBe("true");

    releaseSecond();
    await waitFor(() => expect(screen.getByRole("button", { name: "Downloaded" })).toBeDefined());
    const downloaded = screen.getByRole("button", { name: "Downloaded" });
    expect(downloaded.getAttribute("aria-pressed")).toBe("true");
    expect(useOffline.getState().available.has("vid00000002")).toBe(true);
  });

  it("asks before removing a source; cancel keeps it and confirm removes it", async () => {
    installFakeCaches();
    const tracks = [track(1)];
    const source = playlistSource(1, tracks);
    useOffline.setState({
      sources: [source],
      available: new Set(["vid00000001"]),
      bytes: { vid00000001: 1024 },
    });
    mockFetch({ "GET /api/playlists": () => [] });

    renderWithProviders(<DownloadButton source={source} />);
    const button = screen.getByRole("button", { name: "Downloaded" });
    fireEvent.click(button);

    expect(await screen.findByText("Remove download")).toBeDefined();
    expect(
      screen.getByText("The tracks are deleted from this device. They stay in the library."),
    ).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(useOffline.getState().sources).toHaveLength(1);

    fireEvent.click(button);
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(useOffline.getState().sources).toHaveLength(0));
  });

  it("is disabled offline or without ready tracks", () => {
    installFakeCaches();
    useConnection.setState({ online: false });
    const source = playlistSource(1, [track(1)]);
    renderWithProviders(<DownloadButton source={source} />);
    const button = screen.getByRole("button", { name: "Download" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);

    useConnection.setState({ online: true });
    cleanup();
    const pending = playlistSource(2, [track(2, { status: "pending" })]);
    renderWithProviders(<DownloadButton source={pending} />);
    expect((screen.getByRole("button", { name: "Download" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it("syncs when the ready track ids change while on, not on the first render", async () => {
    installFakeCaches();
    const first = track(1);
    const second = track(2);
    const source = playlistSource(1, [first]);
    useOffline.setState({
      sources: [source],
      available: new Set(["vid00000001"]),
      bytes: { vid00000001: 1024 },
    });
    mockFetch({
      "GET /api/playlists/1": () => playlistDetail(1, "Playlist 1", [first, second]),
      "GET /api/playlists": () => [],
      "GET /api/tracks/2/stream": () => audioResponse(2048),
    });

    const { rerender } = render(<DownloadButton source={source} />);
    expect(useOffline.getState().sources[0]?.tracks).toHaveLength(1);

    rerender(<DownloadButton source={playlistSource(1, [first, second])} />);
    await waitFor(() => expect(useOffline.getState().available.has("vid00000002")).toBe(true));
  });
});

describe("LikedPage download", () => {
  it("downloads all liked tracks even when a text filter is active", async () => {
    installFakeCaches();
    const all = [track(1), track(2)];
    mockFetch({
      "GET /api/likes": () => all,
      "GET /api/playlists": () => [],
      "GET /api/tracks/1/stream": () => audioResponse(1024),
      "GET /api/tracks/2/stream": () => audioResponse(1024),
    });

    renderWithProviders(<LikedPage />);
    await screen.findByText("Song 1");
    expect(screen.getByText("Song 2")).toBeDefined();
    fireEvent.change(screen.getByRole("searchbox", { name: "Filter" }), {
      target: { value: "Song 1" },
    });
    expect(screen.queryByText("Song 2")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Download" }));
    await waitFor(() => {
      const source = useOffline.getState().sources.find((item) => item.key === "liked");
      expect(source?.tracks.map((item) => item.id)).toEqual([1, 2]);
    });
  });
});

describe("DownloadsSection", () => {
  it("shows used and free space, one row per source and the status texts", async () => {
    installFakeCaches();
    Object.defineProperty(navigator, "storage", {
      configurable: true,
      value: {
        estimate: () => Promise.resolve({ quota: 10 * 1024 ** 3, usage: 2 * 1024 ** 3 }),
      },
    });
    useOffline.setState({
      sources: [
        { ...playlistSource(1, [track(1), track(2)]), name: "Road trip" },
        likedSource([track(3)]),
      ],
      available: new Set(["vid00000001", "vid00000003"]),
      bytes: { vid00000001: 1536, vid00000002: 2048 },
      status: "syncing",
    });

    renderSettings();
    await screen.findByRole("heading", { name: "Settings" });
    expect(screen.getByRole("heading", { name: "Downloads on this device" })).toBeDefined();
    expect(await screen.findByText("3.5 KB used, 8.0 GB free")).toBeDefined();
    expect(screen.getByText("Road trip")).toBeDefined();
    expect(screen.getByText("1/2")).toBeDefined();
    expect(screen.getByText("Liked songs")).toBeDefined();
    expect(screen.getByText("1/1")).toBeDefined();
    expect(screen.getByText("Downloading, 1 tracks left")).toBeDefined();
    expect(screen.getByText("Downloads run only while the app is open.")).toBeDefined();

    act(() => useOffline.setState({ status: "paused" }));
    expect(screen.getByText("Paused, no connection")).toBeDefined();
    act(() => useOffline.setState({ status: "full" }));
    expect(
      screen.getByText("The device is full. Free some space or remove downloads."),
    ).toBeDefined();
  });

  it("shows the empty text and deletes all downloads after the confirm", async () => {
    installFakeCaches();
    useOffline.setState({
      sources: [playlistSource(1, [track(1)])],
      available: new Set(["vid00000001"]),
      bytes: { vid00000001: 1024 },
    });
    renderSettings();
    await screen.findByRole("heading", { name: "Settings" });
    expect(screen.getByText("1/1")).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: "Delete all downloads" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete all downloads" }));
    await waitFor(() => expect(useOffline.getState().sources).toHaveLength(0));
    expect(useOffline.getState().bytes).toEqual({});
    expect(
      screen.getByText("Nothing downloaded. Use “Download” on a playlist, an album or your liked songs, or in the menu of a track."),
    ).toBeDefined();
  });

  it("removes one source after the same confirm", async () => {
    installFakeCaches();
    const tracks = [track(1)];
    const source = playlistSource(1, tracks);
    useOffline.setState({
      sources: [source],
      available: new Set(["vid00000001"]),
      bytes: { vid00000001: 1024 },
    });
    mockFetch({ "GET /api/playlists": () => [] });
    renderWithProviders(<DownloadsSection />);

    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Remove download")).toBeDefined();
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(useOffline.getState().sources).toHaveLength(0));
  });
});

describe("OfflineToasts", () => {
  it("shows one toast when the status changes to full", () => {
    renderWithProviders(<OfflineToasts />);
    expect(useToast.getState().messages).toHaveLength(0);

    act(() => useOffline.setState({ status: "full" }));
    expect(useToast.getState().messages).toHaveLength(1);
    expect(useToast.getState().messages[0]?.message).toBe(
      "The device is full. Free some space or remove downloads.",
    );

    act(() => useOffline.setState({ status: "syncing" }));
    act(() => useOffline.setState({ status: "full" }));
    expect(useToast.getState().messages).toHaveLength(2);
  });
});

describe("German texts", () => {
  it("shows the German button texts and confirmation", async () => {
    installFakeCaches();
    useLocale.setState({ locale: "de" });
    const source = playlistSource(1, [track(1)]);
    useOffline.setState({
      sources: [source],
      available: new Set(["vid00000001"]),
      bytes: { vid00000001: 1024 },
    });
    renderWithProviders(<DownloadButton source={source} />);

    fireEvent.click(screen.getByRole("button", { name: "Heruntergeladen" }));
    expect(await screen.findByText("Download entfernen")).toBeDefined();
    expect(
      screen.getByText("Die Titel werden von diesem Gerät gelöscht. In der Bibliothek bleiben sie."),
    ).toBeDefined();
    expect(screen.getByRole("button", { name: "Entfernen" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Abbrechen" })).toBeDefined();
  });

  it("shows the German settings texts", async () => {
    installFakeCaches();
    useLocale.setState({ locale: "de" });
    useOffline.setState({
      sources: [likedSource([track(1)])],
      available: new Set(["vid00000001"]),
      bytes: { vid00000001: 1024 },
      status: "paused",
    });
    renderSettings();
    await screen.findByRole("heading", { name: "Einstellungen" });
    expect(screen.getByRole("heading", { name: "Downloads auf diesem Gerät" })).toBeDefined();
    expect(screen.getByText("Lieblingssongs")).toBeDefined();
    expect(screen.getByText("1/1")).toBeDefined();
    expect(screen.getByText("Pausiert, keine Verbindung")).toBeDefined();
    expect(screen.getByText("Downloads laufen nur, solange die App offen ist.")).toBeDefined();
    expect(screen.getByRole("button", { name: "Alle Downloads löschen" })).toBeDefined();
  });
});
