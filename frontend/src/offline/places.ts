/**
 * Where the downloaded songs lie: in the storage of the browser, or in a folder the user chose (Chromium and the desktop
 * app). Only the songs move; covers and lists stay in Cache Storage. The first place takes new songs. Earlier ones stay
 * readable until `moveSongs` has emptied them, so a move may stop at any time.
 */
import { desktopShell } from "../desktop/shell";

export const AUDIO_CACHE = "bs-offline-audio";
/** `pwaCaching.ts` reads this database in the service worker, with names of its own: it cannot import anything. */
const DATABASE = "bs-offline-places";
const STORE = "places";
const KEY = "list";
/** Made inside of the folder the user picks, so everything in it is ours to delete. */
const FOLDER = "Homejam";

export interface FolderPlace {
  id: string;
  /** What the user picked. */
  parent: FileSystemDirectoryHandle;
  folder: FileSystemDirectoryHandle;
}

/** Null is the storage of the browser. */
export type Place = FolderPlace | null;

/** `ask`: the browser wants a click first. `gone`: deleted, or on a drive that is not connected. */
export type PlaceAccess = "ok" | "ask" | "gone";

/** Not in the types of TypeScript, because only Chromium has it. */
interface Permissions {
  queryPermission: (options: { mode: "readwrite" }) => Promise<PermissionState>;
  requestPermission: (options: { mode: "readwrite" }) => Promise<PermissionState>;
}
type Picker = (options: { id: string; mode: "readwrite"; startIn: string }) => Promise<FileSystemDirectoryHandle>;

function picker(): Picker | undefined {
  return (globalThis as { showDirectoryPicker?: Picker }).showDirectoryPicker;
}

function permissions(handle: FileSystemDirectoryHandle): Permissions {
  return handle as unknown as Permissions;
}

/** Older desktop apps have the picker, but refuse the access. */
export function canChooseFolder(): boolean {
  const shell = desktopShell();
  return picker() !== undefined && (shell === undefined || shell.canChooseFolder === true);
}

function done<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function withStore<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => Promise<T>): Promise<T> {
  const opening = indexedDB.open(DATABASE, 1);
  opening.onupgradeneeded = () => opening.result.createObjectStore(STORE);
  const database = await done(opening);
  try {
    return await run(database.transaction(STORE, mode).objectStore(STORE));
  } finally {
    database.close();
  }
}

function listFrom(stored: unknown): Place[] {
  return Array.isArray(stored) && stored.length > 0 ? (stored as Place[]) : [null];
}

export async function readPlaces(): Promise<Place[]> {
  try {
    return listFrom(await withStore("readonly", (store) => done(store.get(KEY))));
  } catch {
    return [null];
  }
}

async function updatePlaces(change: (places: Place[]) => Place[]): Promise<void> {
  await withStore("readwrite", async (store) => {
    await done(store.put(change(listFrom(await done(store.get(KEY)))), KEY));
  });
}

function samePlace(one: Place | undefined, other: Place | undefined): boolean {
  return one?.id === other?.id;
}

export async function currentPlace(): Promise<Place> {
  return (await readPlaces())[0] ?? null;
}

export async function accessTo(place: Place): Promise<PlaceAccess> {
  if (place === null) return "ok";
  try {
    if ((await permissions(place.folder).queryPermission({ mode: "readwrite" })) !== "granted") return "ask";
    await place.folder.keys().next();
    return "ok";
  } catch {
    return "gone";
  }
}

/** Only after a click. */
export async function askForAccess(): Promise<void> {
  const place = await currentPlace();
  if (place !== null) await permissions(place.folder).requestPermission({ mode: "readwrite" });
}

async function ownFolder(parent: FileSystemDirectoryHandle): Promise<FileSystemDirectoryHandle> {
  for (let number = 1; ; number += 1) {
    const name = number === 1 ? FOLDER : `${FOLDER} ${number}`;
    try {
      // Another browser or another app may use it; both would delete the songs of the other one.
      await parent.getDirectoryHandle(name);
    } catch (error) {
      const { name: reason } = error as DOMException;
      if (reason === "NotFoundError") return parent.getDirectoryHandle(name, { create: true });
      if (reason !== "TypeMismatchError") throw error;
    }
  }
}

/** Only after a click. False when the user picked nothing. */
export async function chooseFolder(): Promise<boolean> {
  let parent: FileSystemDirectoryHandle;
  try {
    parent = await picker()!({ id: "homejam-downloads", mode: "readwrite", startIn: "music" });
  } catch (error) {
    if ((error as DOMException).name === "AbortError") return false;
    throw error;
  }
  let known: FolderPlace | undefined;
  for (const place of await readPlaces()) {
    if (place === null) continue;
    if ((await place.parent.isSameEntry(parent)) || (await place.folder.isSameEntry(parent))) known = place;
  }
  const chosen: FolderPlace =
    known !== undefined && (await accessTo(known)) === "ok"
      ? known
      : { id: crypto.randomUUID(), parent, folder: await ownFolder(parent) };
  await updatePlaces((places) => [
    chosen,
    ...places.filter((place) => !samePlace(place, chosen) && (known === undefined || !samePlace(place, known))),
  ]);
  return true;
}

export async function chooseBrowserStorage(): Promise<void> {
  await updatePlaces((places) => [null, ...places.filter((place) => place !== null)]);
}

// --- songs -------------------------------------------------------------------------------------------------

export function offlineAudioUrl(youtubeId: string): string {
  return `/offline/audio/${youtubeId}.m4a`;
}

const fileName = (youtubeId: string): string => `${youtubeId}.m4a`;

function idFromName(name: string): string | null {
  return /^([\w-]+)\.m4a$/.exec(name)?.[1] ?? null;
}

async function idsIn(place: Place): Promise<Set<string>> {
  const ids = new Set<string>();
  if (place === null) {
    const cache = await caches.open(AUDIO_CACHE);
    for (const { url } of await cache.keys()) {
      const id = idFromName(decodeURIComponent(url.split("/").pop() ?? ""));
      if (id !== null) ids.add(id);
    }
    return ids;
  }
  for await (const [name, handle] of place.folder.entries()) {
    const id = idFromName(name);
    // An empty one is left when the browser is closed during a download.
    if (id !== null && handle.kind === "file" && (await (handle as FileSystemFileHandle).getFile()).size > 0) ids.add(id);
  }
  return ids;
}

async function write(place: Place, youtubeId: string, body: ReadableStream | null, size: number): Promise<void> {
  if (place === null) {
    const cache = await caches.open(AUDIO_CACHE);
    const headers = { "Content-Type": "audio/mp4", "Content-Length": String(size) };
    await cache.put(offlineAudioUrl(youtubeId), new Response(body, { headers }));
    return;
  }
  const file = await place.folder.getFileHandle(fileName(youtubeId), { create: true });
  try {
    // The browser writes next to the file and replaces it at the end, so what is not empty is complete.
    await (body ?? new Blob().stream()).pipeTo(await file.createWritable());
  } catch (error) {
    await remove(place, youtubeId).catch(() => undefined);
    throw error;
  }
}

async function read(place: Place, youtubeId: string): Promise<{ body: ReadableStream | null; size: number } | null> {
  if (place !== null) {
    const file = await (await place.folder.getFileHandle(fileName(youtubeId))).getFile();
    return { body: file.stream(), size: file.size };
  }
  const stored = await (await caches.open(AUDIO_CACHE)).match(offlineAudioUrl(youtubeId));
  return stored ? { body: stored.body, size: Number(stored.headers.get("Content-Length")) } : null;
}

async function remove(place: Place, youtubeId: string): Promise<void> {
  if (place === null) await (await caches.open(AUDIO_CACHE)).delete(offlineAudioUrl(youtubeId));
  else await place.folder.removeEntry(fileName(youtubeId));
}

/** Every song that can be played now. */
export async function storedIds(): Promise<Set<string>> {
  const ids = new Set<string>();
  for (const place of await readPlaces()) {
    try {
      for (const id of await idsIn(place)) ids.add(id);
    } catch {
      // `accessTo` says why.
    }
  }
  return ids;
}

export async function saveSong(youtubeId: string, body: ReadableStream | null, size: number): Promise<void> {
  await write(await currentPlace(), youtubeId, body, size);
}

export async function deleteSong(youtubeId: string): Promise<void> {
  for (const place of await readPlaces()) {
    // Not in this one, or not reachable: then the next sync finds it unwanted.
    await remove(place, youtubeId).catch(() => undefined);
  }
}

export async function deleteSongs(): Promise<void> {
  for (const place of await readPlaces()) {
    if (place === null) {
      await caches.delete(AUDIO_CACHE);
      continue;
    }
    try {
      for (const id of await idsIn(place)) await remove(place, id);
    } catch {
      // As above.
    }
  }
}

export async function hasSongsToMove(): Promise<boolean> {
  return (await readPlaces()).length > 1;
}

/** Brings the songs of earlier places into the current one. A place that cannot be reached is tried again next time. */
export async function moveSongs(): Promise<void> {
  const [current = null, ...earlier] = await readPlaces();
  if ((await accessTo(current)) !== "ok") return;
  const here = await idsIn(current);
  for (const place of earlier) {
    if ((await accessTo(place)) !== "ok") continue;
    for (const id of await idsIn(place)) {
      // The user chose again meanwhile.
      if (!samePlace(await currentPlace(), current)) return;
      if (!here.has(id)) {
        const song = await read(place, id);
        if (song !== null) await write(current, id, song.body, song.size);
        here.add(id);
      }
      await remove(place, id);
    }
    if (place === null) await caches.delete(AUDIO_CACHE);
    // Not when somebody put something else into it.
    else await place.parent.removeEntry(place.folder.name).catch(() => undefined);
    await updatePlaces((places) => places.filter((other, index) => index === 0 || !samePlace(other, place)));
  }
}
