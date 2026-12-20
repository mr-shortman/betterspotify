import { describe, expect, it } from "vitest";
import { formatBytes, formatDateTime, formatDuration, formatRelative } from "./format";

describe("format", () => {
  it("formats durations", () => {
    expect(formatDuration(185)).toBe("3:05");
    expect(formatDuration(3723)).toBe("1:02:03");
    expect(formatDuration(null)).toBe("–");
  });

  it("formats byte sizes", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(1024)).toBe("1.0 KB");
    expect(formatBytes(5 * 1024 ** 3)).toBe("5.0 GB");
    expect(formatBytes(3 * 1024 ** 4)).toBe("3.0 TB");
  });

  it("formats dates by locale", () => {
    expect(formatDateTime("2026-01-02T15:04:00Z", "en")).toContain("2026");
    expect(formatDateTime("2026-01-02T15:04:00Z", "de")).toContain("2026");
  });

  it("formats relative times", () => {
    const now = new Date("2026-01-01T12:00:00Z");
    expect(formatRelative("2026-01-01T12:00:00Z", "en", now)).toBe("now");
    expect(formatRelative("2026-01-01T11:59:50Z", "en", now)).toBe("10 seconds ago");
    expect(formatRelative("2026-01-01T11:55:00Z", "de", now)).toBe("vor 5 Minuten");
    expect(formatRelative("2026-01-01T10:00:00Z", "en", now)).toBe("2 hours ago");
    expect(formatRelative("2025-12-30T12:00:00Z", "en", now)).toBe("2 days ago");
  });
});
