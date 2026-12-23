/** Takes over what the app stored before it was called Homejam: login, server, offline music and autostart. */
import { existsSync, readdirSync, renameSync, rmdirSync, statSync } from "node:fs";
import { join } from "node:path";

const OLD_NAME = "betterspotify";

function move(from: string, to: string): boolean {
  if (!existsSync(from)) return true;
  try {
    if (existsSync(to)) {
      // Electron creates its folder when somebody only asks for the path.
      if (!statSync(to).isDirectory() || readdirSync(to).length > 0) return true;
      rmdirSync(to);
    }
    renameSync(from, to);
    return true;
  } catch {
    return false;
  }
}

/** The folder to use: the old one as long as it cannot be moved, e.g. while the old app still runs on Windows. */
export function adoptUserData(appData: string, userData: string): string {
  const old = join(appData, OLD_NAME);
  return move(old, userData) ? userData : old;
}

/** The entry for the old program; `LinuxAutostart.refresh` then writes the new path into it. */
export function adoptAutostart(folder: string, path: string): void {
  move(join(folder, `${OLD_NAME}.desktop`), path);
}
