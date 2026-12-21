import { describe, expect, it } from "vitest";
import type { SpotifyCandidate } from "./types";
import { looksLikeSpotifyUrl, scoreLevel, youtubeThumbnail, youtubeWatchUrl } from "./spotify";

function candidate(overrides: Partial<SpotifyCandidate> = {}): SpotifyCandidate {
  return {
    youtube_id: "dQw4w9WgXcQ",
    title: "Song",
    channel: "Artist - Topic",
    duration_s: 180,
    thumbnail_url: null,
    source: "search",
    score: 90,
    breakdown: { title: 40, artist: 25, duration: 20, channel: 10, penalty: 0 },
    penalty_words: [],
    existing_track_id: null,
    ...overrides,
  };
}

describe("looksLikeSpotifyUrl", () => {
  it("recognises Spotify playlist and artist links and URIs", () => {
    expect(looksLikeSpotifyUrl("https://open.spotify.com/playlist/37i9dQZF1DX4UtSsGT1Sbe")).toBe(true);
    expect(looksLikeSpotifyUrl("spotify:playlist:x")).toBe(true);
    expect(looksLikeSpotifyUrl("  open.spotify.com/playlist/x")).toBe(true);
    expect(looksLikeSpotifyUrl("https://open.spotify.com/artist/1Xyo4u8uXC1cM7sEhH4uY")).toBe(true);
    expect(looksLikeSpotifyUrl("spotify:artist:1Xyo4u8uXC1cM7sEhH4uY")).toBe(true);
  });

  it("rejects other links and text", () => {
    expect(looksLikeSpotifyUrl("https://youtu.be/x")).toBe(false);
    expect(looksLikeSpotifyUrl("hello world")).toBe(false);
  });
});

describe("scoreLevel", () => {
  it("classifies scores at the thresholds", () => {
    expect(scoreLevel(80)).toBe("good");
    expect(scoreLevel(100)).toBe("good");
    expect(scoreLevel(79)).toBe("check");
    expect(scoreLevel(60)).toBe("check");
    expect(scoreLevel(59)).toBe("poor");
    expect(scoreLevel(0)).toBe("poor");
  });
});

describe("youtubeThumbnail", () => {
  it("uses thumbnail_url when set", () => {
    expect(youtubeThumbnail(candidate({ thumbnail_url: "https://img.example/thumb.jpg" }))).toBe(
      "https://img.example/thumb.jpg",
    );
  });

  it("falls back to the YouTube thumbnail URL", () => {
    expect(youtubeThumbnail(candidate())).toBe(
      "https://i.ytimg.com/vi/dQw4w9WgXcQ/mqdefault.jpg",
    );
  });
});

describe("youtubeWatchUrl", () => {
  it("builds the watch URL", () => {
    expect(youtubeWatchUrl("dQw4w9WgXcQ")).toBe("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  });
});
