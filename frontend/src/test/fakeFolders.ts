/** Folders as Chromium hands them out, and the database that remembers them, for jsdom tests. */
import { Blob } from "node:buffer";
import { vi } from "vitest";

function missing(): DOMException {
  return new DOMException("not there", "NotFoundError");
}

class FakeFile {
  readonly kind = "file";
  content = new Blob([]);

  constructor(
    readonly name: string,
    private readonly root: FakeFolder,
  ) {}

  async getFile(): Promise<Blob> {
    return this.content;
  }

  async createWritable(): Promise<WritableStream> {
    const parts: Uint8Array<ArrayBuffer>[] = [];
    return new WritableStream({
      write: (part: Uint8Array<ArrayBuffer>) => {
        if (this.root.full) throw new DOMException("no room", "QuotaExceededError");
        parts.push(part);
      },
      close: () => {
        this.content = new Blob(parts);
      },
    });
  }
}

export class FakeFolder {
  readonly kind = "directory";
  readonly children = new Map<string, FakeFolder | FakeFile>();
  permission: PermissionState = "granted";
  connected = true;
  full = false;
  private readonly root: FakeFolder;

  constructor(
    readonly name: string,
    root?: FakeFolder,
  ) {
    this.root = root ?? this;
  }

  private check(): void {
    if (this.root.permission !== "granted") throw new DOMException("not allowed", "NotAllowedError");
    if (!this.root.connected) throw missing();
  }

  async getDirectoryHandle(name: string, { create = false } = {}): Promise<FakeFolder> {
    this.check();
    const found = this.children.get(name);
    if (found instanceof FakeFolder) return found;
    if (found) throw new DOMException("a file", "TypeMismatchError");
    if (!create) throw missing();
    const made = new FakeFolder(name, this.root);
    this.children.set(name, made);
    return made;
  }

  async getFileHandle(name: string, { create = false } = {}): Promise<FakeFile> {
    this.check();
    const found = this.children.get(name);
    if (found instanceof FakeFile) return found;
    if (!create) throw missing();
    const made = new FakeFile(name, this.root);
    this.children.set(name, made);
    return made;
  }

  async removeEntry(name: string): Promise<void> {
    this.check();
    const found = this.children.get(name);
    if (!found) throw missing();
    if (found instanceof FakeFolder && found.children.size > 0) throw new DOMException("not empty", "InvalidModificationError");
    this.children.delete(name);
  }

  async *entries(): AsyncGenerator<[string, FakeFolder | FakeFile]> {
    this.check();
    yield* [...this.children];
  }

  async *keys(): AsyncGenerator<string> {
    this.check();
    yield* [...this.children.keys()];
  }

  async isSameEntry(other: unknown): Promise<boolean> {
    return other === this;
  }

  async queryPermission(): Promise<PermissionState> {
    return this.root.permission;
  }

  async requestPermission(): Promise<PermissionState> {
    this.root.permission = "granted";
    return "granted";
  }

  /** Names of the files in a folder inside of this one. */
  list(folder: string): string[] {
    const found = this.children.get(folder);
    return found instanceof FakeFolder ? [...found.children.keys()].sort() : [];
  }
}

function answer<T>(result: T): IDBRequest<T> {
  const request = { result } as { result: T; onsuccess?: () => void };
  queueMicrotask(() => request.onsuccess?.());
  return request as unknown as IDBRequest<T>;
}

/** The next click on "Choose folder" picks what `pick` was given. */
export function installFakeFolders(): { pick: (folder: FakeFolder) => void } {
  const values = new Map<string, unknown>();
  const store = {
    get: (key: string) => answer(values.get(key)),
    put: (value: unknown, key: string) => {
      values.set(key, value);
      return answer(key);
    },
  };
  const database = { transaction: () => ({ objectStore: () => store }), close: () => undefined };
  vi.stubGlobal("indexedDB", { open: () => answer(database) });
  let next: FakeFolder | null = null;
  vi.stubGlobal("showDirectoryPicker", async () => {
    if (next === null) throw new DOMException("closed", "AbortError");
    return next;
  });
  return {
    pick: (folder) => {
      next = folder;
    },
  };
}
