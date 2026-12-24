import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { replaceableAppImage, startAfterExit, Updates } from "../src/updates.js";

describe("replaceableAppImage", () => {
  let folder: string;
  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "homejam-"));
  });
  afterEach(() => {
    chmodSync(folder, 0o700);
    rmSync(folder, { recursive: true });
  });

  it("is only an AppImage in a folder of the user", () => {
    const path = join(folder, "Homejam-x86_64.AppImage");
    expect(replaceableAppImage(true, path)).toBe(path);
    expect(replaceableAppImage(false, path)).toBeNull();
    expect(replaceableAppImage(true, undefined)).toBeNull();
    chmodSync(folder, 0o500);
    expect(replaceableAppImage(true, path)).toBeNull();
  });
});

describe("startAfterExit", () => {
  it("waits until the app is gone", async () => {
    const folder = mkdtempSync(join(tmpdir(), "homejam app-"));
    const app = join(folder, "app");
    writeFileSync(app, '#!/bin/sh\ntouch "$0.started"\n', { mode: 0o755 });
    const old = spawn("sleep", ["60"]);
    startAfterExit(app, old.pid);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(existsSync(`${app}.started`)).toBe(false);
    old.kill();
    await vi.waitFor(() => expect(existsSync(`${app}.started`)).toBe(true), 3000);
    rmSync(folder, { recursive: true });
  });
});

describe("Updates", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("says which version is ready", () => {
    const updater = Object.assign(new EventEmitter(), { logger: console as unknown, checkForUpdates: vi.fn() });
    const onReady = vi.fn();
    const updates = new Updates(updater, onReady);
    expect(updates.ready).toBeNull();
    updater.emit("update-downloaded", { version: "1.2.3" });
    expect(updates.ready).toBe("1.2.3");
    expect(onReady).toHaveBeenCalledOnce();
  });

  it("keeps looking after a failed check", async () => {
    const checkForUpdates = vi.fn().mockRejectedValue(new Error("offline"));
    new Updates(Object.assign(new EventEmitter(), { logger: null, checkForUpdates }), vi.fn()).start();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(checkForUpdates).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(12 * 60 * 60 * 1000);
    expect(checkForUpdates).toHaveBeenCalledTimes(3);
  });
});
