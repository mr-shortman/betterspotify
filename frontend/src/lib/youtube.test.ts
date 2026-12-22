import { describe, expect, it } from "vitest";
import { looksLikeYoutubeUrl, splitLinks, youtubeMusicPath } from "./youtube";

describe("youtube", () => {
  it("detects YouTube links in text", () => {
    expect(looksLikeYoutubeUrl("see https://youtu.be/x")).toBe(true);
    expect(looksLikeYoutubeUrl("https://www.youtube.com/watch?v=abc")).toBe(true);
    expect(looksLikeYoutubeUrl("https://music.youtube.com/watch?v=abc")).toBe(true);
    expect(looksLikeYoutubeUrl("https://www.youtube-nocookie.com/embed/abc")).toBe(true);
    expect(looksLikeYoutubeUrl("https://vimeo.com/1")).toBe(false);
  });

  it("splits, trims and deduplicates non-empty lines", () => {
    expect(splitLinks(" a \n\nb\na ")).toEqual(["a", "b"]);
    expect(splitLinks("https://youtu.be/a\r\nhttps://youtu.be/b")).toEqual([
      "https://youtu.be/a",
      "https://youtu.be/b",
    ]);
  });

  it("finds the page for YouTube Music artist and album links", () => {
    const artist = "UCRr1xG_2WIDs18a6cIiCxeA";
    expect(youtubeMusicPath(`https://music.youtube.com/channel/${artist}?si=x`)).toBe(`/ytmusic/artists/${artist}`);
    expect(youtubeMusicPath(`music.youtube.com/browse/${artist}`)).toBe(`/ytmusic/artists/${artist}`);
    expect(youtubeMusicPath(" https://music.youtube.com/browse/MPREb_K8qWMWVqXGi ")).toBe(
      "/ytmusic/albums/MPREb_K8qWMWVqXGi",
    );
    expect(youtubeMusicPath("https://music.youtube.com/watch?v=dQw4w9WgXcQ")).toBeNull();
    expect(youtubeMusicPath(`https://www.youtube.com/channel/${artist}`)).toBeNull();
    expect(youtubeMusicPath("daft punk")).toBeNull();
  });
});
