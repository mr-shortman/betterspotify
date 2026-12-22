import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Autostart, autostartEntry } from "../src/autostart.js";
import { SettingsFile } from "../src/settings.js";

let folder: string;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "betterspotify-"));
});

afterEach(() => {
  rmSync(folder, { recursive: true });
});

describe("Autostart", () => {
  it("writes and removes the entry", () => {
    const path = join(folder, "autostart", "betterspotify.desktop");
    const autostart = new Autostart(path, ["/opt/betterspotify/betterspotify"]);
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
    const autostart = new Autostart(path, ["/new"]);
    for (const line of ["Hidden=true", "X-GNOME-Autostart-enabled=false"]) {
      writeFileSync(path, `[Desktop Entry]\nExec=/old\n${line}\n`);
      expect(autostart.isEnabled()).toBe(false);
      autostart.refresh();
      expect(readFileSync(path, "utf8")).toContain("/old");
    }
  });

  it("follows a moved AppImage", () => {
    const path = join(folder, "betterspotify.desktop");
    new Autostart(path, ["/old.AppImage"]).set(true);
    new Autostart(path, ["/new.AppImage"]).refresh();
    expect(readFileSync(path, "utf8")).toContain("/new.AppImage");
  });

  it("quotes special characters of the path", () => {
    expect(autostartEntry(["/home/a b/100%$.AppImage"])).toContain('Exec="/home/a b/100%%\\\\$.AppImage" "--hidden"');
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
