/**
 * Updates of the AppImage from the releases on GitHub (`scripts/release-desktop.sh`). It loads a new version by itself and
 * replaces its file when the app quits, so that no music stops. The pacman package gets its updates from pacman.
 */
import { spawn } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { dirname } from "node:path";
import type { AppImageUpdater } from "electron-updater";

const FIRST_CHECK_MS = 30_000;
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;

type Updater = Pick<AppImageUpdater, "checkForUpdates"> & {
  logger: unknown;
  on(event: "update-downloaded", listener: (info: { version: string }) => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
};

/** The AppImage that can be replaced, or null: in the pacman package, in the source and in folders of the system. */
export function replaceableAppImage(isPackaged: boolean, appImage: string | undefined): string | null {
  if (!isPackaged || !appImage) return null;
  try {
    accessSync(dirname(appImage), constants.W_OK);
  } catch {
    return null;
  }
  return appImage;
}

/**
 * Starts the AppImage as soon as this app is gone. The restart of the updater does not wait, and the new app would find the lock
 * of the single instance; `app.relaunch` waits in a program of the AppImage, which is gone with the app.
 */
export function startAfterExit(appImage: string, pid = process.pid): void {
  const script = 'while kill -0 "$1" 2>/dev/null; do sleep 0.1; done; exec "$2"';
  spawn("/bin/sh", ["-c", script, "sh", String(pid), appImage], { detached: true, stdio: "ignore" }).unref();
}

export class Updates {
  /** The version that is there after the next start. */
  ready: string | null = null;

  constructor(
    private readonly updater: Updater,
    onReady: () => void,
  ) {
    updater.logger = null;
    updater.on("update-downloaded", ({ version }) => {
      this.ready = version;
      onReady();
    });
    // Mostly there is just no connection. The next check tries again.
    updater.on("error", (error) => console.warn("Update:", error.message));
  }

  start(): void {
    const check = () => void this.updater.checkForUpdates().catch(() => undefined);
    setTimeout(check, FIRST_CHECK_MS);
    // The app runs for days in the tray.
    setInterval(check, CHECK_EVERY_MS);
  }
}
