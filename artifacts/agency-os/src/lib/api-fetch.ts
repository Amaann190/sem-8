/**
 * The one HTTP helper for the app (besides the generated hooks in @workspace/api-client-react).
 *
 *  - `apiFetch`  drop-in `fetch` for same-origin `/api/...` calls: attaches the in-memory access token,
 *                sends cookies to `/api/auth/*`, and on a 401 does one single-flight refresh + one retry
 *                (when that fails the session is reported lost and the user is signed out).
 *  - `apiJson`   `apiFetch` + JSON in/out. Throws `ApiError` whose `message` is the server's message,
 *                read from `{error:{message}}`, `{error:"..."}` or `{message}`.
 *  - `apiBlob`   `apiFetch` returning a Blob (downloads) with the same error handling.
 *  - `onApiMutation` lets the app react to a successful write (it invalidates the react-query cache).
 */
import { getAuthToken, notifySessionLost, refreshSession } from "@/lib/auth-session";

/** Error thrown for a non-2xx response; `message` is the server's message when it sent one. */
export class ApiError extends Error {
  status: number;
  code?: string;
  field?: string;
  data?: unknown;
  constructor(message: string, status: number, code?: string, data?: unknown, field?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.field = field;
    this.data = data;
  }
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v : undefined;
}

/** Read a human message out of an error body: `{error:{message}}`, `{error:"..."}` or `{message}`. */
export function extractErrorMessage(data: unknown, fallback = "Request failed"): string {
  if (typeof data === "string") return str(data)?.slice(0, 300) ?? fallback;
  if (data && typeof data === "object") {
    const d = data as Record<string, unknown>;
    const err = d.error;
    if (err && typeof err === "object") {
      const m = str((err as Record<string, unknown>).message);
      if (m) return m;
    }
    return str(err) ?? str(d.message) ?? fallback;
  }
  return fallback;
}

function errorCode(data: unknown): string | undefined {
  if (!data || typeof data !== "object") return undefined;
  const d = data as Record<string, unknown>;
  const err = d.error;
  if (err && typeof err === "object") return str((err as Record<string, unknown>).code) ?? str(d.code);
  return str(d.code);
}

function errorField(data: unknown): string | undefined {
  if (!data || typeof data !== "object") return undefined;
  const d = data as Record<string, unknown>;
  const err = d.error;
  if (err && typeof err === "object") return str((err as Record<string, unknown>).field) ?? str(d.field);
  return str(d.field);
}

/** Build an `ApiError` from a non-2xx response (reads the body once). */
export async function errorFromResponse(res: Response, fallback?: string): Promise<ApiError> {
  const text = await res.text().catch(() => "");
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text && text.length < 300 ? text : null;
  }
  return new ApiError(
    extractErrorMessage(data, fallback ?? `Request failed (${res.status})`),
    res.status,
    errorCode(data),
    data,
    errorField(data),
  );
}

/**
 * Message to show in a toast for anything thrown by the helpers, the generated hooks (their errors carry the
 * server body in `data` and a message prefixed "HTTP 409 Conflict: ") or any Error.
 */
export function errorMessage(err: unknown, fallback = "Something went wrong"): string {
  if (err && typeof err === "object" && "data" in err) {
    const fromBody = extractErrorMessage((err as { data?: unknown }).data, "");
    if (fromBody && !fromBody.trimStart().startsWith("<")) return fromBody;
  }
  if (err instanceof Error && err.message) {
    return err.message.replace(/^HTTP \d{3}[^:]*:\s*/, "") || fallback;
  }
  return fallback;
}

// ─── mutation listeners ────────────────────────────────────────────────
type MutationListener = (info: { url: string; method: string }) => void;
const mutationListeners = new Set<MutationListener>();

export function onApiMutation(listener: MutationListener): () => void {
  mutationListeners.add(listener);
  return () => mutationListeners.delete(listener);
}

// ─── URL helpers ───────────────────────────────────────────────────────
function basePrefix(): string {
  try {
    return (import.meta.env?.BASE_URL ?? "/").replace(/\/$/, "");
  } catch {
    return "";
  }
}

/** Prefix a root-relative path with the app's base path (`/` by default). */
export function withBase(path: string): string {
  const base = basePrefix();
  if (!base || !path.startsWith("/") || path.startsWith("//")) return path;
  if (path === base || path.startsWith(`${base}/`)) return path;
  return `${base}${path}`;
}

function isApiPath(url: string): boolean {
  const base = basePrefix();
  let p = url;
  if (!p.startsWith("/")) {
    try {
      const u = new URL(p, typeof window !== "undefined" ? window.location.origin : "http://localhost");
      if (typeof window !== "undefined" && u.origin !== window.location.origin) return false;
      p = u.pathname;
    } catch {
      return false;
    }
  }
  if (base && p.startsWith(`${base}/`)) p = p.slice(base.length);
  return p === "/api" || p.startsWith("/api/");
}

function isAuthEndpoint(url: string): boolean {
  return /\/api\/(v1\/)?auth\//.test(url);
}

// ─── apiFetch ──────────────────────────────────────────────────────────
export async function apiFetch(input: string | URL, init: RequestInit = {}): Promise<Response> {
  const raw = typeof input === "string" ? input : input.toString();
  const url = withBase(raw);
  const method = (init.method ?? "GET").toUpperCase();

  if (!isApiPath(url)) {
    // Public endpoints (/public/...) and other same-origin paths: no token.
    return fetch(url, init);
  }

  const authEndpoint = isAuthEndpoint(url);
  const headers = new Headers(init.headers);
  const token = getAuthToken();
  if (!headers.has("authorization") && token) headers.set("authorization", `Bearer ${token}`);
  const nextInit: RequestInit = { ...init, headers };
  if (authEndpoint && !nextInit.credentials) nextInit.credentials = "include";

  let res = await fetch(url, nextInit);
  if (res.status === 401 && !authEndpoint) {
    const session = await refreshSession();
    if (!session) {
      notifySessionLost();
      return res;
    }
    const retryHeaders = new Headers(nextInit.headers);
    retryHeaders.set("authorization", `Bearer ${session.token}`);
    res = await fetch(url, { ...nextInit, headers: retryHeaders });
    if (res.status === 401) notifySessionLost();
  }

  if (res.ok && method !== "GET" && method !== "HEAD" && !authEndpoint) {
    mutationListeners.forEach((l) => {
      try {
        l({ url, method });
      } catch {
        // a listener must never break the request
      }
    });
  }
  return res;
}

export type ApiJsonInit = {
  method?: string;
  /** Plain objects are sent as JSON; FormData, Blob and strings are sent as given. */
  body?: unknown;
  headers?: Record<string, string>;
  signal?: AbortSignal;
};

function encodeBody(body: unknown, headers: Headers): BodyInit | undefined {
  if (body === undefined || body === null) return undefined;
  if (typeof FormData !== "undefined" && body instanceof FormData) return body;
  if (typeof Blob !== "undefined" && body instanceof Blob) return body;
  if (typeof body === "string") return body;
  if (!headers.has("content-type")) headers.set("content-type", "application/json");
  return JSON.stringify(body);
}

/** JSON request. Resolves with the parsed body (undefined for 204); throws `ApiError` for non-2xx. */
export async function apiJson<T = any>(path: string, init: ApiJsonInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  const body = encodeBody(init.body, headers);
  const method = init.method ?? (body === undefined ? "GET" : "POST");
  const res = await apiFetch(path, { method, headers, body, signal: init.signal });
  if (!res.ok) throw await errorFromResponse(res);
  if (res.status === 204 || res.status === 205) return undefined as T;
  const text = await res.text();
  if (!text) return undefined as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new ApiError("The server sent an unreadable response", res.status);
  }
}

/** Authenticated download. Throws `ApiError` for non-2xx. */
export async function apiBlob(path: string, init: ApiJsonInit = {}): Promise<Blob> {
  const headers = new Headers(init.headers);
  const body = encodeBody(init.body, headers);
  const res = await apiFetch(path, { method: init.method ?? (body === undefined ? "GET" : "POST"), headers, body, signal: init.signal });
  if (!res.ok) throw await errorFromResponse(res);
  return res.blob();
}
