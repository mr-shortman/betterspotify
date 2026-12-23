/** Autostart: a file in ~/.config/autostart on Linux, where Electron's login items do not exist, the registry on Windows. */
import type { App } from "electron";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** Starts the app in the tray, without a window. */
export const HIDDEN_FLAG = "--hidden";

export interface Autostart {
  isEnabled(): boolean;
  set(enabled: boolean): void;
}

function quoted(argument: string): string {
  // Two levels of the desktop entry spec: quoting for Exec, then escaping of backslashes in every string value.
  const exec = argument.replace(/(["`$\\])/g, "\\$1").replace(/%/g, "%%");
  return `"${exec.replace(/\\/g, "\\\\")}"`;
}

export function autostartEntry(command: readonly string[]): string {
  return [
    "[Desktop Entry]",
    "Type=Application",
    "Name=betterspotify",
    "Icon=betterspotify",
    `Exec=${[...command, HIDDEN_FLAG].map(quoted).join(" ")}`,
    "X-GNOME-Autostart-enabled=true",
    "",
  ].join("\n");
}

export class LinuxAutostart implements Autostart {
  constructor(
    private readonly path: string,
    private readonly command: readonly string[],
  ) {}

  /** The desktop's own settings switch an entry off by editing it instead of deleting it. */
  isEnabled(): boolean {
    let entry: string;
    try {
      entry = readFileSync(this.path, "utf8");
    } catch {
      return false;
    }
    return !/^(Hidden\s*=\s*true|X-GNOME-Autostart-enabled\s*=\s*false)\s*$/m.test(entry);
  }

  set(enabled: boolean): void {
    if (enabled) {
      mkdirSync(dirname(this.path), { recursive: true });
      writeFileSync(this.path, autostartEntry(this.command));
    } else {
      rmSync(this.path, { force: true });
    }
  }

  /** An AppImage may have been moved or replaced by a newer one since. */
  refresh(): void {
    if (this.isEnabled()) this.set(true);
  }
}

export class WindowsAutostart implements Autostart {
  private readonly command: { path: string; args: string[] };

  constructor(
    private readonly app: Pick<App, "getLoginItemSettings" | "setLoginItemSettings">,
    [path, ...args]: readonly [string, ...string[]],
  ) {
    // Electron writes both into the registry as they are, and the home folder may have a space in its name.
    this.command = { path: `"${path}"`, args: [...args.map((arg) => `"${arg}"`), HIDDEN_FLAG] };
  }

  /** False as well when the task manager or the settings of Windows switched the entry off. */
  isEnabled(): boolean {
    return this.app.getLoginItemSettings(this.command).executableWillLaunchAtLogin;
  }

  set(enabled: boolean): void {
    this.app.setLoginItemSettings({ ...this.command, openAtLogin: enabled });
  }
}
