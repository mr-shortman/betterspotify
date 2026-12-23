import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LoginItemSettings } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { autostartEntry, LinuxAutostart, WindowsAutostart } from "../src/autostart.js";
import { SettingsFile } from "../src/settings.js";

let folder: string;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "betterspotify-"));
});

afterEach(() => {
  rmSync(folder, { recursive: true });
});

describe("LinuxAutostart", () => {
  it("writes and removes the entry", () => {
    const path = join(folder, "autostart", "betterspotify.desktop");
    const autostart = new LinuxAutostart(path, ["/opt/betterspotify/betterspotify"]);
    expect(autostart.isEnabled()).toBe(false);
    autostart.set(true);
    expect(autostart.isEnabled()).toBe(true);
    expect(readFileSync(path, "utf8")).toContain('\nExec="/opt/betterspotify/betterspotify" "--hidden"\n');
    autostart.set(false);
    expect(autostart.isEnabled()).toBe(false);
    autostart.set(false);
  });

  it("respects an entry that the desktop switched off", () => {
    const path = join(folder, "betterspotify.desktop");
    const autostart = new LinuxAutostart(path, ["/new"]);
    for (const line of ["Hidden=true", "X-GNOME-Autostart-enabled=false"]) {
      writeFileSync(path, `[Desktop Entry]\nExec=/old\n${line}\n`);
      expect(autostart.isEnabled()).toBe(false);
      autostart.refresh();
      expect(readFileSync(path, "utf8")).toContain("/old");
    }
  });

  it("follows a moved AppImage", () => {
    const path = join(folder, "betterspotify.desktop");
    new LinuxAutostart(path, ["/old.AppImage"]).set(true);
    new LinuxAutostart(path, ["/new.AppImage"]).refresh();
    expect(readFileSync(path, "utf8")).toContain("/new.AppImage");
  });

  it("quotes special characters of the path", () => {
    expect(autostartEntry(["/home/a b/100%$.AppImage"])).toContain('Exec="/home/a b/100%%\\\\$.AppImage" "--hidden"');
  });
});

describe("WindowsAutostart", () => {
  it("quotes paths, because Electron does not", () => {
    const set = vi.fn();
    const get = vi.fn(() => ({ executableWillLaunchAtLogin: true }) as LoginItemSettings);
    const autostart = new WindowsAutostart({ setLoginItemSettings: set, getLoginItemSettings: get }, [
      "C:\\Users\\Max M\\electron.exe",
      "C:\\my app",
    ]);
    const command = { path: '"C:\\Users\\Max M\\electron.exe"', args: ['"C:\\my app"', "--hidden"] };
    autostart.set(true);
    expect(set).toHaveBeenCalledWith({ ...command, openAtLogin: true });
    expect(autostart.isEnabled()).toBe(true);
    expect(get).toHaveBeenCalledWith(command);
  });
});

describe("SettingsFile", () => {
  it("keeps values over a restart", () => {
    const path = join(folder, "new", "settings.json");
    new SettingsFile(path).update({ server: "https://music.net" });
    new SettingsFile(path).update({ width: 900 });
    expect(new SettingsFile(path).get()).toEqual({
      server: "https://music.net",
      width: 900,
      height: 820,
      maximized: false,
    });
  });

  it.each(["", "{", "null", "[]", '{"server": 5, "width": "wide"}'])("starts with defaults for %j", (content) => {
    const path = join(folder, "settings.json");
    writeFileSync(path, content);
    expect(new SettingsFile(path).get()).toMatchObject({ server: null, width: 1280 });
  });
});
