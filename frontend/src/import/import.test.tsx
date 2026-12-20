import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useLocale } from "../i18n";
import type { Job, JobDetail, PlaylistPreview, Preview, VideoPreview } from "../lib/types";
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
    renderWithProviders(<ImportPage />, { route: "/import" });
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
    renderWithProviders(<ImportPage />, { route: "/import" });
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
    renderWithProviders(<ImportPage />, { route: "/import" });
    fireEvent.change(screen.getByLabelText("Links"), {
      target: { value: "https://youtu.be/a\nhttps://youtu.be/b" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    const titles = await screen.findAllByLabelText("Title");
    const artists = screen.getAllByLabelText("Artist");
    fireEvent.change(titles[1]!, { target: { value: "Edited Title" } });
    fireEvent.change(artists[1]!, { target: { value: "Edited Artist" } });

    fireEvent.click(screen.getByRole("button", { name: "Import" }));
    await waitFor(() => expect(importBodies).toHaveLength(2));
    expect(importBodies[0]).toEqual({ url: "https://youtu.be/a", mode: "video" });
    expect(importBodies[1]).toEqual({
      url: "https://youtu.be/b",
      mode: "video",
      title: "Edited Title",
      artist: "Edited Artist",
    });
    await waitFor(() =>
      expect((screen.getByLabelText("Links") as HTMLTextAreaElement).value).toBe(""),
    );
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
          track_id: null,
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
    await screen.findByText("48 of 50 imported, 2 unavailable, 0 failed");
    fireEvent.click(screen.getByRole("button", { name: "Show details: Failed video" }));
    await screen.findByText("The video is private.");
    expect(screen.getByText("Attempts: 3")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Retry failed" }));
    await waitFor(() => expect(retryCalls).toBe(1));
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
});
