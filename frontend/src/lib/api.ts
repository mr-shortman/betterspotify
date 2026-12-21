/** Thin fetch wrapper for /api. Errors follow SPEC appendix B: `{ "error": { "code", "message" } }`. */
import { checkConnection } from "./connection";

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  /** Extra fields of the error object (SPEC appendix B, e.g. `other_id` on 409 `artist_exists`). */
  readonly details: Record<string, unknown>;

  constructor(status: number, code: string, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

type Json = Record<string, unknown> | unknown[];

async function request<T>(method: string, path: string, body?: Json | FormData): Promise<T> {
  const init: RequestInit = { method, credentials: "same-origin", headers: {} };
  if (body instanceof FormData) {
    init.body = body;
  } else if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers = { "Content-Type": "application/json" };
  }
  let response: Response;
  try {
    response = await fetch(path, init);
  } catch {
    void checkConnection();
    throw new ApiError(0, "offline", "Server not reachable");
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
      // body was not JSON
    }
    throw new ApiError(response.status, code, message, details);
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

export const api = {
  get: <T>(path: string) => request<T>("GET", path),
  post: <T>(path: string, body?: Json | FormData) => request<T>("POST", path, body),
  put: <T>(path: string, body?: Json | FormData) => request<T>("PUT", path, body),
  patch: <T>(path: string, body?: Json) => request<T>("PATCH", path, body),
  delete: <T>(path: string, body?: Json) => request<T>("DELETE", path, body),
};
