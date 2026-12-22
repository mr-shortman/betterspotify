import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useLocale } from "../i18n";
import type { Job, JobDetail, JobItem } from "../lib/types";
import { mockFetch, renderWithProviders } from "../test/render";
import { ArchivePage } from "./ArchivePage";
import { ImportPage } from "./ImportPage";

function job(id: number, overrides: Partial<Job> = {}): Job {
  return {
    id,
    url: "https://open.spotify.com/playlist/x",
    type: "playlist",
    title: `Job ${id}`,
    status: "done",
    total: 3,
    done: 3,
    failed: 0,
    skipped: 0,
    cancelled: 0,
    unresolved: 0,
    playlist_id: 4,
    created_at: "2026-01-01T10:00:00Z",
    finished_at: "2026-01-01T10:01:00Z",
    archived_at: null,
    private: false,
    user: { id: 1, username: "ada" },
    ...overrides,
  };
}

function item(id: number, overrides: Partial<JobItem> = {}): JobItem {
  return {
    id,
    position: id,
    youtube_id: `vid${id}`,
    title: `Song ${id}`,
    status: "failed",
    progress: 0,
    attempts: 1,
    error_code: "bot_detected",
    error: null,
    track_id: id,
    unresolved: true,
    ...overrides,
  };
}

const noContent = () => new Response(null, { status: 204 });

beforeEach(() => useLocale.setState({ locale: "en" }));
afterEach(cleanup);

describe("Downloads", () => {
  it("deletes a half failed playlist after saying what goes with it", async () => {
    let jobs = [job(1, { title: "Vibe", total: 9, done: 1, failed: 8, unresolved: 8 })];
    const detail: JobDetail = {
      ...jobs[0]!,
      items: [
        item(1, { status: "done", error_code: null, unresolved: false }),
        ...[2, 3, 4, 5, 6, 7, 8].map((id) => item(id)),
        item(9, { error_code: "video_private" }),
      ],
    };
    mockFetch({
      "GET /api/import/jobs": () => jobs,
      "GET /api/import/jobs/1": () => detail,
      "DELETE /api/import/jobs/1": () => {
        jobs = [];
        return noContent();
      },
    });
    renderWithProviders(<ImportPage />, { route: "/import" });
    // One paragraph per reason, long ones shortened.
    await screen.findByText("Song 2, Song 3, Song 4, Song 5, Song 6 and 2 more");
    expect(screen.getByText("Song 9")).toBeTruthy();
    expect(screen.getByText("Incomplete")).toBeTruthy();
    expect(screen.getByText("1 of 9 imported, 8 failed")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    const dialog = screen.getByRole("dialog", { name: "Delete this import?" });
    expect(dialog.textContent).toContain("from the library and from playlists: 8. Loaded songs stay.");
    expect(dialog.textContent).not.toContain("empty playlist");
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(screen.queryByText("Vibe")).toBeNull());
  });

  it("stops a running import after a question", async () => {
    let jobs = [job(1, { status: "running", done: 1 })];
    const stopped = job(1, { done: 1, skipped: 2, cancelled: 2 });
    mockFetch({
      "GET /api/import/jobs": () => jobs,
      "POST /api/import/jobs/1/cancel": () => {
        jobs = [stopped];
        return { ...stopped, items: [] };
      },
    });
    renderWithProviders(<ImportPage />, { route: "/import" });
    fireEvent.click(await screen.findByRole("button", { name: "Stop" }));
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Stop import" }));
    await screen.findByText("1 of 3 imported, 2 stopped");
    expect(screen.getByText("Stopped")).toBeTruthy();
  });

  it("says that stopped own files have to be uploaded again", async () => {
    mockFetch({ "GET /api/import/jobs": () => [job(1, { url: "upload:", status: "running", done: 1 })] });
    renderWithProviders(<ImportPage />, { route: "/import" });
    fireEvent.click(await screen.findByRole("button", { name: "Stop" }));
    expect(screen.getByRole("dialog").textContent).toContain("have to be uploaded again");
  });

  it("archives one import or everything that is done", async () => {
    let jobs = [job(1), job(2), job(3)];
    mockFetch({
      "GET /api/import/jobs": () => jobs,
      "POST /api/import/jobs/3/archive": () => {
        jobs = jobs.filter((entry) => entry.id !== 3);
        return noContent();
      },
      "POST /api/import/archive": () => {
        jobs = [];
        return noContent();
      },
    });
    renderWithProviders(<ImportPage />, { route: "/import" });
    const [newest] = await screen.findAllByRole("button", { name: "Archive" });
    fireEvent.click(newest!);
    await waitFor(() => expect(screen.queryByText("Job 3")).toBeNull());
    expect(screen.getByText("Job 2")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Archive all" }));
    await screen.findByText(/Nothing going on right now/);
    expect(screen.getByRole("link", { name: "Archive" }).getAttribute("href")).toBe("/import/archive");
  });

  it("shows why an action failed", async () => {
    mockFetch({
      "GET /api/import/jobs": () => [job(1)],
      "DELETE /api/import/jobs/1": () =>
        new Response(JSON.stringify({ error: { code: "job_active", message: "x" } }), { status: 409 }),
    });
    renderWithProviders(<ImportPage />, { route: "/import" });
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toContain("Only the entry is deleted.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    expect((await screen.findByRole("alert")).textContent).toBe("This import is still running.");
  });
});

describe("ArchivePage", () => {
  it("lists the archive in German and clears it after a question", async () => {
    useLocale.setState({ locale: "de" });
    let jobs = [job(1, { title: "Alt", archived_at: "2026-01-02T10:00:00Z" })];
    mockFetch({
      "GET /api/import/archive": () => jobs,
      "GET /api/import/jobs/1": () => ({ ...jobs[0], items: [] }),
      "GET /api/spotify-imports": () => [{ id: 7, job_id: 1, status: "imported" }],
      "DELETE /api/import/archive": () => {
        jobs = [];
        return noContent();
      },
    });
    renderWithProviders(<ArchivePage />, { route: "/import/archive" });
    fireEvent.click(await screen.findByRole("button", { name: "Details zeigen: Alt" }));
    expect((await screen.findByRole("link", { name: "Spotify-Treffer" })).getAttribute("href")).toBe(
      "/import/spotify/7",
    );
    expect(screen.getByRole("link", { name: "Playlist öffnen" }).getAttribute("href")).toBe("/playlists/4");
    expect(screen.queryByRole("button", { name: "Archivieren" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Archiv leeren" }));
    const dialog = screen.getByRole("dialog", { name: "Archiv leeren?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Archiv leeren" }));
    await screen.findByText("Das Archiv ist leer.");
  });
});
