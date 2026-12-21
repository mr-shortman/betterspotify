import type { SpotifyCandidate } from "./types";

export const GOOD_SCORE = 80;
export const AUTO_SELECT_SCORE = 60;

export function looksLikeSpotifyUrl(text: string): boolean {
  const lower = text.toLowerCase();
  return lower.includes("open.spotify.com/") || lower.trim().startsWith("spotify:");
}

export function scoreLevel(score: number): "good" | "check" | "poor" {
  if (score >= GOOD_SCORE) return "good";
  if (score >= AUTO_SELECT_SCORE) return "check";
  return "poor";
}

export function youtubeThumbnail(candidate: SpotifyCandidate): string {
  return (
    candidate.thumbnail_url ||
    `https://i.ytimg.com/vi/${candidate.youtube_id}/mqdefault.jpg`
  );
}

export function youtubeWatchUrl(youtubeId: string): string {
  return `https://www.youtube.com/watch?v=${youtubeId}`;
}
