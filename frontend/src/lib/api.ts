/** Thin fetch wrapper for /api. Errors look like `{ "error": { "code", "message" } }`. */
import { noteAnswer } from "./cachedAnswers";
import { clientId } from "./clientId";
import { offlineAnswer } from "../offline/answers";
import { isLocalPath, realPath, withWaiting } from "../offline/waitingChanges";
import { checkConnection, useConnection } from "./connection";

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  /** Extra fields of the error object (e.g. `other_id` on 409 `artist_exists`). */
  readonly details: Record<string, unknown>;

  constructor(status: number, code: string, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

type Json = Record<string, unknown> | unknown[];

/** A request on a connection that died silently would never end and block the ones after it. */
const READ_TIMEOUT_MS = 30_000;
/** The player waits for its requests one by one. */
const PLAYER_TIMEOUT_MS = 10_000;

function timeoutOf(method: string, path: string): number | null {
  if (path.startsWith("/api/player")) return PLAYER_TIMEOUT_MS;
  // Uploads and imports may take longer.
  return method === "GET" ? READ_TIMEOUT_MS : null;
}

function notReachable(message: string): ApiError {
  return new ApiError(0, "offline", message);
}

/** Every request goes through here, so nothing leaves the device in the offline mode. */
async function request<T>(method: string, path: string, body?: Json | FormData): Promise<T> {
  if (useConnection.getState().offlineMode) throw notReachable("The offline mode is on");
  const timeoutMs = timeoutOf(method, path);
  if (timeoutMs === null) return send<T>(method, path, body);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await send<T>(method, path, body, controller.signal);
  } catch (error) {
    // Also when only the body of the answer did not arrive.
    if (controller.signal.aborted && !(error instanceof ApiError)) {
      void checkConnection();
      throw notReachable("Server did not answer in time");
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function send<T>(
  method: string,
  path: string,
  body?: Json | FormData,
  signal?: AbortSignal,
): Promise<T> {
  const init: RequestInit = { method, credentials: "same-origin", headers: { "X-Client-Id": clientId } };
  if (signal !== undefined) init.signal = signal;
  if (body instanceof FormData) {
    init.body = body;
  } else if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers = { "X-Client-Id": clientId, "Content-Type": "application/json" };
  }
  let response: Response;
  try {
    response = await fetch(path, init);
  } catch {
    void checkConnection();
    throw notReachable("Server not reachable");
  }
  if (!response.ok) {
    let code = "http_error";
    let message = response.statusText;
    let details: Record<string, unknown> = {};
    try {
      const data = (await response.json()) as { error?: Record<string, unknown> };
      const err = data.error ?? {};
      if (typeof err.code === "string") code = err.code;
      if (typeof err.message === "string") message = err.message;
      details = { ...err };
      delete details.code;
      delete details.message;
    } catch {
      // The body was not JSON: the size limit of the server or of a proxy in front of it.
      if (response.status === 413) code = "too_large";
    }
    throw new ApiError(response.status, code, message, details);
  }
  noteAnswer(response);
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

/** No answer, or only the error page of a proxy: the server itself gives every error a code. */
export function isUnreachable(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  return error.status === 0 || (error.code === "http_error" && error.status >= 502 && error.status <= 504);
}

/**
 * Without a connection the downloads of this device answer, as far as they can. What the user changed meanwhile is in every
 * answer, also in one of a server that does not know it yet.
 */
async function get<T>(asked: string): Promise<T> {
  const path = realPath(asked);
  const answer = isLocalPath(path) ? undefined : await answerOf<T>(path);
  const complete = withWaiting(path, answer);
  if (complete === undefined) throw new ApiError(404, "playlist_not_found", "This playlist does not exist any more");
  return complete;
}

async function answerOf<T>(path: string): Promise<T> {
  try {
    const answer = await request<T>("GET", path);
    // The offline mode came on meanwhile: the page has to show the downloads.
    if (!useConnection.getState().offlineMode) return answer;
  } catch (error) {
    // A single request that failed must not make a page look as if there were only the downloads.
    if (!isUnreachable(error) || (await checkConnection())) throw error;
  }
  const stored = await offlineAnswer(path);
  if (stored === undefined) throw notReachable("Server not reachable");
  return stored as T;
}

export const api = {
  get,
  /** Only from the server. */
  getFresh: <T>(path: string) => request<T>("GET", path),
  post: <T>(path: string, body?: Json | FormData) => request<T>("POST", path, body),
  put: <T>(path: string, body?: Json | FormData) => request<T>("PUT", path, body),
  patch: <T>(path: string, body?: Json) => request<T>("PATCH", path, body),
  delete: <T>(path: string, body?: Json) => request<T>("DELETE", path, body),
};
