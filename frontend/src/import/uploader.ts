/** Sends own music files to the server. Lives outside the pages, so that uploads go on while the
 * user looks at something else. */
import { create } from "zustand";
import { ApiError } from "../lib/api";
import { clientId } from "../lib/clientId";
import { checkConnection, useConnection } from "../lib/connection";
import type { Upload } from "../lib/types";

const PARALLEL = 3;
/** As on the server. */
export const MAX_FILE_BYTES = 1024 ** 3;

export interface FailedUpload {
  file: File;
  error: unknown;
}

interface UploaderState {
  active: boolean;
  total: number;
  finished: number;
  totalBytes: number;
  sentBytes: number;
  /** Files that the library has already. */
  known: number;
  failed: FailedUpload[];
  add: (files: File[]) => void;
  retry: () => void;
  cancel: () => void;
  /** The offline mode is on: everything that is not there yet can be repeated later. */
  interrupt: () => void;
  /** Forget the result of the last upload. */
  dismiss: () => void;
}

const EMPTY = {
  active: false,
  total: 0,
  finished: 0,
  totalBytes: 0,
  sentBytes: 0,
  known: 0,
  failed: [] as FailedUpload[],
};

/** `fetch` cannot report how much of a body is sent. */
export function sendFile(
  file: File,
  onProgress: (bytes: number) => void,
  requests: Set<XMLHttpRequest>,
): Promise<Upload> {
  return new Promise((resolve, reject) => {
    const offlineMode = () => useConnection.getState().offlineMode;
    if (offlineMode()) throw new ApiError(0, "offline", "The offline mode is on");
    const request = new XMLHttpRequest();
    requests.add(request);
    request.open("POST", `/api/uploads?file_name=${encodeURIComponent(file.name.slice(-255))}`);
    request.setRequestHeader("X-Client-Id", clientId);
    request.setRequestHeader("Content-Type", "application/octet-stream");
    request.upload.onprogress = (event) => onProgress(event.loaded);
    request.onload = () => {
      if (request.status >= 200 && request.status < 300) {
        try {
          resolve(JSON.parse(request.responseText) as Upload);
        } catch {
          // The page of a proxy instead of an answer.
          reject(new ApiError(request.status, "http_error", "Unexpected answer"));
        }
        return;
      }
      let code = request.status === 413 ? "too_large" : "http_error";
      try {
        const body = JSON.parse(request.responseText) as { error?: { code?: string } };
        code = body.error?.code ?? code;
      } catch {
        // An answer of a proxy.
      }
      reject(new ApiError(request.status, code, request.statusText));
    };
    request.onerror = () => {
      void checkConnection();
      reject(new ApiError(0, "offline", "Server not reachable"));
    };
    request.onabort = () => reject(new ApiError(0, offlineMode() ? "offline" : "cancelled", "Upload cancelled"));
    request.onloadend = () => requests.delete(request);
    request.send(file);
  });
}

function warnBeforeLeaving(event: BeforeUnloadEvent): void {
  event.preventDefault();
}

export const useUploader = create<UploaderState>((set, get) => {
  let queue: File[] = [];
  let running = 0;
  /** Grows with every cancel: what was started before no longer counts. */
  let round = 0;
  const requests = new Set<XMLHttpRequest>();

  function setActive(active: boolean): void {
    if (active === get().active) return;
    // Electron would not close its window at all and says nothing about it.
    if (active && !navigator.userAgent.includes("Electron")) window.addEventListener("beforeunload", warnBeforeLeaving);
    else window.removeEventListener("beforeunload", warnBeforeLeaving);
    set({ active });
  }

  async function run(file: File, own: number): Promise<void> {
    let sent = 0;
    function progress(bytes: number): void {
      if (own !== round) return;
      const next = Math.min(bytes, file.size);
      const added = next - sent;
      sent = next;
      set((state) => ({ sentBytes: state.sentBytes + added }));
    }
    try {
      if (file.size > MAX_FILE_BYTES) throw new ApiError(413, "too_large", "File too large");
      await sendFile(file, progress, requests);
    } catch (error) {
      if (own !== round) return;
      if (error instanceof ApiError && error.code === "already_in_library") {
        set((state) => ({ known: state.known + 1 }));
      } else {
        set((state) => ({ failed: [...state.failed, { file, error }] }));
      }
    }
    if (own !== round) return;
    progress(file.size);
    set((state) => ({ finished: state.finished + 1 }));
    running -= 1;
    next();
  }

  function next(): void {
    while (running < PARALLEL) {
      const file = queue.shift();
      if (file === undefined) break;
      running += 1;
      void run(file, round);
    }
    setActive(running > 0);
  }

  return {
    ...EMPTY,
    add: (files) => {
      if (files.length === 0) return;
      if (!get().active) set(EMPTY);
      const bytes = files.reduce((sum, file) => sum + file.size, 0);
      set((state) => ({ total: state.total + files.length, totalBytes: state.totalBytes + bytes }));
      queue.push(...files);
      next();
    },
    retry: () => {
      const files = get().failed.map((entry) => entry.file);
      set({ failed: [] });
      get().add(files);
    },
    cancel: () => {
      round += 1;
      queue = [];
      running = 0;
      for (const request of [...requests]) request.abort();
      setActive(false);
      set(EMPTY);
    },
    interrupt: () => {
      for (const request of [...requests]) request.abort();
    },
    dismiss: () => {
      if (!get().active) set(EMPTY);
    },
  };
});
