/** Autostart through an entry in ~/.config/autostart: Electron's login items do not exist on Linux. */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** Starts the app in the tray, without a window. */
export const HIDDEN_FLAG = "--hidden";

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

export class Autostart {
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
