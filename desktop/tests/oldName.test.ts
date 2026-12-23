import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LinuxAutostart } from "../src/autostart.js";
import { adoptAutostart, adoptUserData } from "../src/oldName.js";

let folder: string;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "homejam-"));
});
afterEach(() => {
  rmSync(folder, { recursive: true });
});

describe("data of the app under its old name", () => {
  it("moves the folder once", () => {
    const [old, current] = [join(folder, "betterspotify"), join(folder, "Homejam")];
    mkdirSync(old);
    writeFileSync(join(old, "settings.json"), "{}");
    expect(adoptUserData(folder, current)).toBe(current);
    expect(existsSync(old)).toBe(false);
    expect(readFileSync(join(current, "settings.json"), "utf8")).toBe("{}");
    expect(adoptUserData(folder, current)).toBe(current);
  });

  it("takes the place of the empty folder that Electron creates", () => {
    const current = join(folder, "Homejam");
    mkdirSync(join(folder, "betterspotify"));
    writeFileSync(join(folder, "betterspotify", "settings.json"), "{}");
    mkdirSync(current);
    expect(adoptUserData(folder, current)).toBe(current);
    expect(existsSync(join(current, "settings.json"))).toBe(true);
  });

  it("never replaces a folder that is in use", () => {
    const current = join(folder, "Homejam");
    mkdirSync(join(folder, "betterspotify"));
    mkdirSync(current);
    writeFileSync(join(current, "settings.json"), "{}");
    expect(adoptUserData(folder, current)).toBe(current);
    expect(existsSync(join(folder, "betterspotify"))).toBe(true);
  });

  it("stays with the old folder when it cannot be moved", () => {
    mkdirSync(join(folder, "betterspotify"));
    expect(adoptUserData(folder, join(folder, "missing", "Homejam"))).toBe(join(folder, "betterspotify"));
  });

  it("points the autostart to the new program and keeps it switched off if it was", () => {
    const path = join(folder, "homejam.desktop");
    const autostart = new LinuxAutostart(path, ["/opt/Homejam/homejam"]);
    writeFileSync(join(folder, "betterspotify.desktop"), "[Desktop Entry]\nExec=/opt/betterspotify/betterspotify\n");
    adoptAutostart(folder, path);
    autostart.refresh();
    expect(existsSync(join(folder, "betterspotify.desktop"))).toBe(false);
    expect(readFileSync(path, "utf8")).toContain('Exec="/opt/Homejam/homejam" "--hidden"');

    rmSync(path);
    writeFileSync(join(folder, "betterspotify.desktop"), "[Desktop Entry]\nHidden=true\n");
    adoptAutostart(folder, path);
    autostart.refresh();
    expect(autostart.isEnabled()).toBe(false);
  });
});
