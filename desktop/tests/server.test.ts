import { describe, expect, it, vi } from "vitest";
import { candidates, findServer, isFrom, type Fetch } from "../src/server.js";

function answer(url: string, body: unknown = { status: "ok" }, status = 200): Response {
  const response = new Response(JSON.stringify(body), { status });
  Object.defineProperty(response, "url", { value: url });
  return response;
}

describe("candidates", () => {
  it("tries https before http when no protocol is given", () => {
    expect(candidates(" music.example.net:8444 ")).toEqual([
      "https://music.example.net:8444",
      "http://music.example.net:8444",
    ]);
  });

  it("keeps a given protocol and drops the path", () => {
    expect(candidates("http://192.168.1.5:8000/library?x=1")).toEqual(["http://192.168.1.5:8000"]);
  });

  it.each(["", "  ", "not an address", "file:///etc/passwd", "https://"])("refuses %j", (input) => {
    expect(candidates(input)).toEqual([]);
  });
});

describe("findServer", () => {
  it("falls back to http", async () => {
    const fetch = vi.fn<Fetch>(async (url) => {
      if (url.startsWith("https:")) throw new TypeError("refused");
      return answer(url);
    });
    expect(await findServer("localhost:8000", fetch)).toBe("http://localhost:8000");
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      "https://localhost:8000/api/health",
      "http://localhost:8000/api/health",
    ]);
  });

  it("takes the address the server redirects to", async () => {
    const fetch: Fetch = async () => answer("https://music.example.net/api/health");
    expect(await findServer("http://music.example.net", fetch)).toBe("https://music.example.net");
  });

  it("does not take another web server for betterspotify", async () => {
    expect(await findServer("https://example.net", async (url) => new Response(`<html>${url}`))).toBe("unreachable");
    expect(await findServer("https://example.net", async (url) => answer(url, null))).toBe("unreachable");
    expect(await findServer("https://example.net", async (url) => answer(url, { status: "ok" }, 502))).toBe(
      "unreachable",
    );
  });

  it("reports input that is no address", async () => {
    expect(await findServer("??", vi.fn())).toBe("invalid");
  });
});

describe("isFrom", () => {
  it("compares whole origins", () => {
    expect(isFrom("https://music.net", "https://music.net/library")).toBe(true);
    expect(isFrom("https://music.net", "https://music.net.evil.com/")).toBe(false);
    expect(isFrom("https://music.net", "http://music.net/")).toBe(false);
    expect(isFrom(null, "https://music.net/")).toBe(false);
    expect(isFrom("https://music.net", "")).toBe(false);
  });
});
