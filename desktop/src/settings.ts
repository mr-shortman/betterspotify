/** What the shell remembers. Everything about the account and the player lives on the server. */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface ShellSettings {
  /** Origin of the server, null until the first connection. */
  server: string | null;
  width: number;
  height: number;
  maximized: boolean;
}

const defaults: ShellSettings = { server: null, width: 1280, height: 820, maximized: false };

export class SettingsFile {
  private values: ShellSettings;

  constructor(private readonly path: string) {
    this.values = { ...defaults, ...read(path) };
  }

  get(): Readonly<ShellSettings> {
    return this.values;
  }

  update(changes: Partial<ShellSettings>): void {
    this.values = { ...this.values, ...changes };
    mkdirSync(dirname(this.path), { recursive: true });
    // Written next to it and renamed, so that a crash never leaves half a file.
    writeFileSync(`${this.path}.tmp`, JSON.stringify(this.values, null, 2));
    renameSync(`${this.path}.tmp`, this.path);
  }
}

function read(path: string): Partial<ShellSettings> {
  let stored: Record<string, unknown>;
  try {
    stored = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  } catch {
    return {};
  }
  const valid: Partial<ShellSettings> = {};
  if (typeof stored?.server === "string") valid.server = stored.server;
  if (typeof stored?.width === "number") valid.width = stored.width;
  if (typeof stored?.height === "number") valid.height = stored.height;
  if (typeof stored?.maximized === "boolean") valid.maximized = stored.maximized;
  return valid;
}
