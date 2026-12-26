import { describe, expect, it } from "vitest";
import { ApiError } from "../lib/api";
import { errorMessage } from "./errors";

describe("errorMessage", () => {
  it("translates known API error codes", () => {
    expect(errorMessage(new ApiError(404, "track_not_found", "x"), "de")).toBe("Titel nicht gefunden.");
    expect(errorMessage("video_private", "en")).toBe("The video is private.");
  });


  it("translates the Spotify and source error codes in English and German", () => {
    const table: Array<[string, string, string]> = [
      ["spotify_import_not_found", "Spotify import not found.", "Spotify-Import nicht gefunden."],
      [
        "spotify_playlist_not_found",
        "Spotify does not know this playlist or it is private.",
        "Spotify kennt diese Playlist nicht oder sie ist privat.",
      ],
      [
        "spotify_unavailable",
        "Spotify could not be read. Try again later or ask an admin.",
        "Spotify konnte nicht gelesen werden. Versuch es später oder frag einen Admin.",
      ],
      [
        "invalid_csv",
        "This CSV file has no title and artist columns.",
        "Diese CSV-Datei hat keine Titel- und Künstler-Spalten.",
      ],
      [
        "empty_playlist",
        "The playlist has no tracks that can be imported.",
        "Die Playlist hat keine importierbaren Titel.",
      ],
      ["not_a_candidate", "This video is not one of the matches.", "Dieses Video gehört nicht zu den Treffern."],
      ["spotify_import_not_ready", "The search is still running.", "Die Suche läuft noch."],
      [
        "spotify_import_done",
        "This playlist was already imported.",
        "Diese Playlist wurde schon importiert.",
      ],
      [
        "nothing_selected",
        "No track has a selected video.",
        "Kein Titel hat ein ausgewähltes Video.",
      ],
      ["same_source", "The track already uses this video.", "Der Titel nutzt dieses Video schon."],
      [
        "source_in_use",
        "Another track already uses this video.",
        "Ein anderer Titel nutzt dieses Video schon.",
      ],
    ];
    for (const [code, en, de] of table) {
      expect(errorMessage(new ApiError(400, code, "x"), "en")).toBe(en);
      expect(errorMessage(new ApiError(400, code, "x"), "de")).toBe(de);
    }
  });

  it("translates the YouTube Music error codes", () => {
    expect(errorMessage("ytmusic_unavailable", "en")).toBe("YouTube Music could not be reached. Try again later.");
    expect(errorMessage("ytmusic_rate_limited", "en")).toBe(
      "YouTube Music is limiting requests right now. Try again in a few minutes.",
    );
    expect(errorMessage("ytmusic_not_found", "de")).toBe(
      "YouTube Music kennt dieses Album oder diesen Künstler nicht.",
    );
  });

  it("names every service in unsupported_url", () => {
    expect(errorMessage("unsupported_url", "en")).toBe(
      "Only links to YouTube videos and playlists, single SoundCloud songs and Spotify playlists are supported.",
    );
    expect(errorMessage("unsupported_url", "de")).toBe(
      "Nur Links zu YouTube-Videos und -Playlists, einzelnen SoundCloud-Songs und Spotify-Playlists werden unterstützt.",
    );
  });

  it("falls back to unknown_error", () => {
    expect(errorMessage(new ApiError(500, "weird", "x"), "en")).toBe("Something went wrong.");
    expect(errorMessage(new Error("boom"), "de")).toBe("Etwas ist schiefgelaufen.");
  });
});
