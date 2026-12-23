import { describe, expect, it } from "vitest";
import { formatBytes, formatDateTime, formatDuration, formatRelative, formatTime, parseTime } from "./format";

describe("format", () => {
  it("formats durations", () => {
    expect(formatDuration(185)).toBe("3:05");
    expect(formatDuration(3723)).toBe("1:02:03");
    expect(formatDuration(null)).toBe("–");
  });

  it("reads and writes times of text fields", () => {
    expect(["83", "1:23", "01:02:03", "1:23.5", " 0:07,25 "].map(parseTime)).toEqual([
      83_000, 83_000, 3_723_000, 83_500, 7_250,
    ]);
    expect(["", "abc", "1:75", "1:2:3:4", "-5", "1:"].map(parseTime)).toEqual([null, null, null, null, null, null]);
    expect([0, 83_000, 83_500, 7_250, 3_723_000, 59_999].map(formatTime)).toEqual([
      "0:00", "1:23", "1:23.5", "0:07.25", "1:02:03", "1:00",
    ]);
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
