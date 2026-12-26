import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useLocale } from "../i18n";
import type {
  Job,
  JobDetail,
  PlaylistPreview,
  Preview,
  SpotifyImport,
  VideoPreview,
} from "../lib/types";
import { mockFetch, renderWithProviders } from "../test/render";
import { ImportPage } from "./ImportPage";

function video(overrides: Partial<VideoPreview> = {}): VideoPreview {
  return {
    youtube_id: "vid00000001",
    title: "Song A",
    artist: "Artist A",
    album: null,
    year: null,
    duration_s: 185,
    thumbnail_url: "https://i.ytimg.com/vi/vid00000001/hq.jpg",
    source_title: "Song A",
    source_channel: "Channel A",
    existing_track_id: null,
    ...overrides,
  };
}

function playlist(overrides: Partial<PlaylistPreview> = {}): PlaylistPreview {
  return {
    youtube_playlist_id: "PL1234567890",
    title: "My Playlist",
    channel: "Channel P",
    count: 2,
    truncated: false,
    entries: [
      { youtube_id: "a0000000001", title: "Entry A", duration_s: 120, available: true, existing_track_id: null },
      { youtube_id: "b0000000002", title: "Entry B", duration_s: 60, available: false, existing_track_id: null },
    ],
    ...overrides,
  };
}

function job(id: number, overrides: Partial<Job> = {}): Job {
  return {
    id,
    url: `https://youtu.be/${id}`,
    type: "video",
    title: `Job ${id}`,
    status: "done",
    total: 1,
    done: 1,
    failed: 0,
    skipped: 0,
    cancelled: 0,
    unresolved: 0,
    archived_at: null,
    private: false,
    playlist_id: null,
    created_at: "2026-01-01T10:00:00Z",
    finished_at: "2026-01-01T10:01:00Z",
    user: { id: 1, username: "ada" },
    ...overrides,
  };
}

function bodyOf(init?: RequestInit): Record<string, unknown> {
  return JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
}

function spotifyImport(overrides: Partial<SpotifyImport> = {}): SpotifyImport {
  return {
    id: 5,
    source: "link",
    url: "https://open.spotify.com/playlist/37i9dQZF1DX4UtSsGT1Sbe",
    name: "Road trip",
    spotify_playlist_id: "37i9dQZF1DX4UtSsGT1Sbe",
    cover_url: null,
    status: "searching",
    total: 10,
    searched: 3,
    truncated: false,
    job_id: null,
    playlist_id: null,
    created_at: "2026-01-01T10:00:00Z",
    ...overrides,
  };
}

function errorResponse(status: number, code: string, message: string) {
  return new Response(JSON.stringify({ error: { code, message } }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{location.pathname}</div>;
}

function renderImportWithProbe(route = "/import") {
  return renderWithProviders(
    <Routes>
      <Route
        path="/import"
        element={
          <>
            <ImportPage />
            <LocationProbe />
          </>
        }
      />
      <Route path="/import/spotify/:id" element={<LocationProbe />} />
    </Routes>,
    { route },
  );
}

beforeEach(() => {
  useLocale.setState({ locale: "en" });
});

afterEach(() => {
  cleanup();
});

describe("ImportPage", () => {
  it("previews two pasted links and shows editable video cards", async () => {
    const previews: Preview[] = [
      { kind: "video", video: video() },
      { kind: "video", video: video({ youtube_id: "vid00000002", title: "Song B", artist: "Artist B" }) },
    ];
    let previewCalls = 0;
    mockFetch({
      "GET /api/import/jobs": () => [],
      "POST /api/import/preview": () => {
        const result = previews[previewCalls];
        previewCalls += 1;
        return result;
      },
    });
    renderWithProviders(<ImportPage />, { route: "/import?add=1" });
    fireEvent.change(screen.getByLabelText("Links"), {
      target: { value: "https://youtu.be/a\nhttps://youtu.be/b" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));

    const titles = await screen.findAllByLabelText("Title");
    expect(titles).toHaveLength(2);
    expect((titles[0] as HTMLInputElement).value).toBe("Song A");
    expect((titles[1] as HTMLInputElement).value).toBe("Song B");
    const artists = screen.getAllByLabelText("Artist");
    expect((artists[0] as HTMLInputElement).value).toBe("Artist A");
    expect((artists[1] as HTMLInputElement).value).toBe("Artist B");
    expect((titles[0] as HTMLInputElement).disabled).toBe(false);
  });

  it("asks for video or playlist and re-posts preview with the chosen mode", async () => {
    const bodies: Record<string, unknown>[] = [];
    mockFetch({
      "GET /api/import/jobs": () => [],
      "POST /api/import/preview": (init) => {
        const body = bodyOf(init);
        bodies.push(body);
        if (body.mode === "playlist") return { kind: "playlist", playlist: playlist() };
        return { kind: "needs_choice", video_id: "vid00000001", playlist_id: "PL1234567890" };
      },
    });
    renderWithProviders(<ImportPage />, { route: "/import?add=1" });
    fireEvent.change(screen.getByLabelText("Links"), {
      target: { value: "https://www.youtube.com/watch?v=vid00000001&list=PL1234567890" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    await screen.findByText("This link contains a video and a playlist.");
    expect(screen.getByRole("button", { name: "Only this video" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Whole playlist" }));
    await screen.findByText("My Playlist");
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1]).toEqual({
      url: "https://www.youtube.com/watch?v=vid00000001&list=PL1234567890",
      mode: "playlist",
    });
  });

  it("imports checked cards with mode video and sends title/artist only when edited", async () => {
    const previews: Preview[] = [
      { kind: "video", video: video() },
      { kind: "video", video: video({ youtube_id: "vid00000002", title: "Song B", artist: "Artist B" }) },
    ];
    let previewCalls = 0;
    const importBodies: Record<string, unknown>[] = [];
    mockFetch({
      "GET /api/import/jobs": () => [],
      "POST /api/import/preview": () => {
        const result = previews[previewCalls];
        previewCalls += 1;
        return result;
      },
      "POST /api/import": (init) => {
        importBodies.push(bodyOf(init));
        return job(1);
      },
    });
    renderWithProviders(<ImportPage />, { route: "/import?add=1" });
    fireEvent.change(screen.getByLabelText("Links"), {
      target: { value: "https://youtu.be/a\nhttps://youtu.be/b" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    const titles = await screen.findAllByLabelText("Title");
    const artists = screen.getAllByLabelText("Artist");
    fireEvent.change(titles[1]!, { target: { value: "Edited Title" } });
    fireEvent.change(artists[1]!, { target: { value: "Edited Artist" } });

    fireEvent.click(screen.getByRole("button", { name: "Add to library" }));
    await waitFor(() => expect(importBodies).toHaveLength(2));
    expect(importBodies[0]).toEqual({ url: "https://youtu.be/a", mode: "video" });
    expect(importBodies[1]).toEqual({
      url: "https://youtu.be/b",
      mode: "video",
      title: "Edited Title",
      artist: "Edited Artist",
    });
    // The form closes, the downloads below stay.
    await waitFor(() => expect(screen.queryByLabelText("Links")).toBeNull());
    expect(screen.queryByLabelText("Title")).toBeNull();
  });

  it("shows finished job reports, failed item errors and retries failed jobs", async () => {
    const finishedPlaylist = job(1, {
      type: "playlist",
      title: "Finished playlist",
      status: "done",
      total: 50,
      done: 48,
      skipped: 2,
      failed: 0,
    });
    const failedJob = job(2, {
      title: "Failed video",
      status: "failed",
      total: 1,
      done: 0,
      failed: 1,
      unresolved: 1,
    });
    const detail: JobDetail = {
      ...failedJob,
      items: [
        {
          id: 11,
          position: 0,
          youtube_id: "priv0000001",
          title: "Private song",
          status: "failed",
          progress: 0,
          attempts: 3,
          error_code: "video_private",
          error: "Private",
          track_id: 5,
          unresolved: true,
        },
      ],
    };
    let retryCalls = 0;
    mockFetch({
      "GET /api/import/jobs": () => [finishedPlaylist, failedJob],
      "GET /api/import/jobs/2": () => detail,
      "POST /api/import/jobs/2/retry": () => {
        retryCalls += 1;
        return detail;
      },
    });
    renderWithProviders(<ImportPage />, { route: "/import" });
    await screen.findByText("48 of 50 imported, 2 unavailable");
    // The missing song and its reason show without opening the details.
    await screen.findByText("The video is private.");
    expect(screen.getByText("Private song")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show details: Failed video" }));
    expect(screen.getByText("Attempts: 3")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(retryCalls).toBe(1));
  });

  it("sorts imports by what they need from the user", async () => {
    const jobs = [
      job(1, { title: "Finished", status: "done", total: 1, done: 1 }),
      job(2, { title: "Failed long ago", status: "failed", total: 1, done: 0, failed: 1, unresolved: 1 }),
      job(3, { title: "Settled since", status: "failed", total: 1, done: 0, failed: 1 }),
      job(4, { title: "Still going", status: "running", total: 3, done: 1 }),
    ];
    mockFetch({
      "GET /api/import/jobs": () => jobs,
      "GET /api/spotify-imports": () => [
        spotifyImport({ id: 5, name: "To review", status: "review" }),
        spotifyImport({ id: 6, name: "Already a job", status: "imported", job_id: 4 }),
      ],
    });
    renderWithProviders(<ImportPage />, { route: "/import" });
    const section = async (name: string) =>
      (await screen.findByRole("heading", { name })).closest("section") as HTMLElement;
    const attention = await section("Needs you");
    expect(within(attention).getByText("Failed long ago")).toBeTruthy();
    expect(within(attention).getByRole("link", { name: "Review" }).getAttribute("href")).toBe(
      "/import/spotify/5",
    );
    expect(within(await section("Loading")).getByText("Still going")).toBeTruthy();
    const done = await section("Done");
    expect(within(done).getByText("Finished")).toBeTruthy();
    expect(within(done).getByText("Settled since")).toBeTruthy();
    expect(screen.queryByText("Already a job")).toBeNull();
  });

  it("starts the preview automatically from ?url=", async () => {
    const bodies: Record<string, unknown>[] = [];
    mockFetch({
      "GET /api/import/jobs": () => [],
      "POST /api/import/preview": (init) => {
        bodies.push(bodyOf(init));
        return { kind: "video", video: video({ title: "Auto Song" }) };
      },
    });
    const url = "https://youtu.be/dQw4w9WgXcQ";
    renderWithProviders(<ImportPage />, { route: `/import?url=${encodeURIComponent(url)}` });
    await screen.findByDisplayValue("Auto Song");
    expect((screen.getByLabelText("Links") as HTMLTextAreaElement).value).toBe(url);
    expect(bodies[0]).toEqual({ url });
  });

  it("imports only the part between two times", async () => {
    const importBodies: Record<string, unknown>[] = [];
    mockFetch({
      "GET /api/import/jobs": () => [],
      "POST /api/import/preview": () => ({ kind: "video", video: video({ duration_s: 600 }) }),
      "POST /api/import": (init) => {
        importBodies.push(bodyOf(init));
        return job(1);
      },
    });
    renderWithProviders(<ImportPage />, { route: "/import?url=https%3A%2F%2Fyoutu.be%2Fa" });
    const start = await screen.findByLabelText("Start");
    const add = screen.getByRole("button", { name: "Add to library" }) as HTMLButtonElement;
    fireEvent.change(start, { target: { value: "2:00" } });
    fireEvent.change(screen.getByLabelText("End"), { target: { value: "1:59" } });
    expect(add.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("End"), { target: { value: "5:30.5" } });
    expect(add.disabled).toBe(false);
    fireEvent.click(add);
    await waitFor(() => expect(importBodies).toHaveLength(1));
    expect(importBodies[0]).toEqual({
      url: "https://youtu.be/a",
      mode: "video",
      cut: { start_ms: 120_000, end_ms: 330_500 },
    });
  });

  it("previews a Spotify link locally and only posts the YouTube link", async () => {
    const previewBodies: Record<string, unknown>[] = [];
    mockFetch({
      "GET /api/import/jobs": () => [],
      "GET /api/spotify-imports": () => [],
      "GET /api/playlists": () => [],
      "POST /api/import/preview": (init) => {
        previewBodies.push(bodyOf(init));
        return { kind: "video", video: video() };
      },
    });
    renderWithProviders(<ImportPage />, { route: "/import?add=1" });
    const spotifyUrl = "https://open.spotify.com/playlist/37i9dQZF1DX4UtSsGT1Sbe";
    fireEvent.change(screen.getByLabelText("Links"), {
      target: { value: `${spotifyUrl}\nhttps://youtu.be/a` },
    });
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));

    await screen.findByText("Spotify playlist");
    expect(
      screen.getByText(
        "The tracks are searched on YouTube Music. You review the matches before anything is downloaded.",
      ),
    ).toBeTruthy();
    expect(screen.getByText(spotifyUrl)).toBeTruthy();
    await screen.findByDisplayValue("Song A");
    expect(previewBodies).toEqual([{ url: "https://youtu.be/a" }]);
  });

  it("shows the Spotify card for a Spotify ?url= parameter without previewing", async () => {
    let previewCalls = 0;
    mockFetch({
      "GET /api/import/jobs": () => [],
      "GET /api/spotify-imports": () => [],
      "GET /api/playlists": () => [],
      "POST /api/import/preview": () => {
        previewCalls += 1;
        return { kind: "video", video: video() };
      },
    });
    const spotifyUrl = "https://open.spotify.com/playlist/37i9dQZF1DX4UtSsGT1Sbe";
    renderWithProviders(<ImportPage />, {
      route: `/import?url=${encodeURIComponent(spotifyUrl)}`,
    });
    await screen.findByText("Spotify playlist");
    expect(screen.getAllByText(spotifyUrl)).toHaveLength(2);
    expect(previewCalls).toBe(0);
  });

  it("imports a checked Spotify card and navigates to its review page", async () => {
    const importBodies: Record<string, unknown>[] = [];
    const spotifyUrl = "https://open.spotify.com/playlist/37i9dQZF1DX4UtSsGT1Sbe";
    mockFetch({
      "GET /api/import/jobs": () => [],
      "GET /api/spotify-imports": () => [],
      "GET /api/playlists": () => [],
      "POST /api/spotify-imports": (init) => {
        importBodies.push(bodyOf(init));
        return spotifyImport({ id: 9, url: spotifyUrl });
      },
    });
    renderImportWithProbe("/import?add=1");
    fireEvent.change(screen.getByLabelText("Links"), { target: { value: spotifyUrl } });
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    await screen.findByText("Spotify playlist");
    fireEvent.click(screen.getByRole("button", { name: "Add to library" }));

    await waitFor(() => expect(importBodies).toEqual([{ url: spotifyUrl }]));
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/import/spotify/9"));
  });

  it("shows a translated error when the Spotify playlist is not found", async () => {
    const spotifyUrl = "https://open.spotify.com/playlist/37i9dQZF1DX4UtSsGT1Sbe";
    mockFetch({
      "GET /api/import/jobs": () => [],
      "GET /api/spotify-imports": () => [],
      "GET /api/playlists": () => [],
      "POST /api/spotify-imports": () =>
        errorResponse(404, "spotify_playlist_not_found", "not found"),
    });
    renderImportWithProbe("/import?add=1");
    fireEvent.change(screen.getByLabelText("Links"), { target: { value: spotifyUrl } });
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    await screen.findByText("Spotify playlist");
    fireEvent.click(screen.getByRole("button", { name: "Add to library" }));

    await screen.findByText("Spotify does not know this playlist or it is private.");
    expect(screen.getByTestId("location").textContent).toBe("/import");
  });

  it("uploads a Spotify CSV file and navigates to the review page", async () => {
    let uploadInit: RequestInit | undefined;
    mockFetch({
      "GET /api/import/jobs": () => [],
      "GET /api/spotify-imports": () => [],
      "GET /api/playlists": () => [],
      "POST /api/spotify-imports/csv": (init) => {
        uploadInit = init;
        return spotifyImport({ id: 12, source: "csv", url: "" });
      },
    });
    renderImportWithProbe();
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    const file = new File(["Title,Artist\nSong A,Artist A\n"], "playlist.csv", {
      type: "text/csv",
    });
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    expect(input.accept).toBe(".csv,text/csv");
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    fireEvent.change(input);

    await waitFor(() => expect(uploadInit?.method).toBe("POST"));
    const form = uploadInit?.body as FormData;
    expect(form).toBeInstanceOf(FormData);
    expect((form.get("file") as File).name).toBe("playlist.csv");
    await waitFor(() =>
      expect(screen.getByTestId("location").textContent).toBe("/import/spotify/12"),
    );
  });

  it("shows the translated invalid_csv error for a CSV upload", async () => {
    mockFetch({
      "GET /api/import/jobs": () => [],
      "GET /api/spotify-imports": () => [],
      "GET /api/playlists": () => [],
      "POST /api/spotify-imports/csv": () =>
        errorResponse(400, "invalid_csv", "bad columns"),
    });
    renderImportWithProbe();
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    const file = new File(["foo,bar\n1,2\n"], "bad.csv", { type: "text/csv" });
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    fireEvent.change(input);

    await screen.findByText("This CSV file has no title and artist columns.");
    expect(screen.getByTestId("location").textContent).toBe("/import");
  });

  it("lists Spotify imports with status, open link and delete confirmation", async () => {
    let deletePath = "";
    mockFetch({
      "GET /api/import/jobs": () => [],
      "GET /api/playlists": () => [],
      "GET /api/spotify-imports": () => [spotifyImport({ id: 5, status: "searching" })],
      "DELETE /api/spotify-imports/5": (init) => {
        deletePath = init?.method ?? "";
        return new Response(null, { status: 204 });
      },
    });
    renderWithProviders(<ImportPage />, { route: "/import" });
    await screen.findByRole("heading", { name: "Loading" });
    expect(screen.getByText("Road trip")).toBeTruthy();
    expect(screen.getByText("Spotify link · Searching 3/10")).toBeTruthy();
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("30");
    const open = screen.getByRole("link", { name: "Open" });
    expect(open.getAttribute("href")).toBe("/import/spotify/5");

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    const dialog = screen.getByRole("dialog", { name: "Delete this Spotify import?" });
    expect(
      within(dialog).getByText("Playlists and tracks that were already imported stay."),
    ).toBeTruthy();
    expect(deletePath).toBe("");
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(deletePath).toBe("DELETE"));
  });

  it("shows German texts on the import page and Spotify import list", async () => {
    useLocale.setState({ locale: "de" });
    const spotifyUrl = "https://open.spotify.com/playlist/37i9dQZF1DX4UtSsGT1Sbe";
    mockFetch({
      "GET /api/import/jobs": () => [],
      "GET /api/playlists": () => [],
      "GET /api/spotify-imports": () => [spotifyImport({ id: 5, status: "searching" })],
    });
    renderWithProviders(<ImportPage />, { route: "/import?add=1" });
    expect(
      screen.getByPlaceholderText("Ein YouTube-, SoundCloud- oder Spotify-Playlist-Link pro Zeile"),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Hinzufügen" }));
    const add = screen.getByRole("dialog", { name: "Neu" });
    expect(within(add).getByRole("button", { name: /Spotify-CSV hochladen/ })).toBeTruthy();
    expect(
      within(add).getByText(
        "Für private Playlists und Lieblingssongs, exportiert zum Beispiel mit Exportify",
      ),
    ).toBeTruthy();
    fireEvent.click(within(add).getByRole("button", { name: "Schließen" }));
    await screen.findByRole("heading", { name: "Lädt gerade" });
    expect(screen.getByText("Spotify-Link · Suche 3/10")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Öffnen" })).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Links"), { target: { value: spotifyUrl } });
    fireEvent.click(screen.getByRole("button", { name: "Vorschau" }));
    await screen.findByText("Spotify-Playlist");
    expect(
      screen.getByText(
        "Die Titel werden auf YouTube Music gesucht. Du prüfst die Treffer, bevor etwas heruntergeladen wird.",
      ),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Löschen" }));
    const dialog = screen.getByRole("dialog", { name: "Diesen Spotify-Import löschen?" });
    expect(
      within(dialog).getByText("Bereits importierte Playlists und Titel bleiben erhalten."),
    ).toBeTruthy();
  });

  it("opens the artist page for a YouTube Music artist link", async () => {
    mockFetch({ "GET /api/import/jobs": () => [], "GET /api/spotify-imports": () => [], "GET /api/playlists": () => [] });
    const artist = "UCRr1xG_2WIDs18a6cIiCxeA";
    renderWithProviders(
      <Routes>
        <Route path="/import" element={<ImportPage />} />
        <Route path="*" element={<LocationProbe />} />
      </Routes>,
      { route: `/import?url=${encodeURIComponent(`https://music.youtube.com/channel/${artist}`)}` },
    );
    expect((await screen.findByTestId("location")).textContent).toBe(`/ytmusic/artists/${artist}`);
  });
});
