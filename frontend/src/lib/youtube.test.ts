import { describe, expect, it } from "vitest";
import { looksLikeYoutubeUrl, splitLinks } from "./youtube";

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
});
