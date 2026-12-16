/**
 * Client session state.
 *
 * The access token (15 min) lives ONLY in this module's memory, never in
 * localStorage/sessionStorage. The long-lived refresh token is an httpOnly
 * cookie (`aos_rt`) that script cannot read; `POST /api/auth/refresh` with
 * `credentials: "include"` + `X-Requested-With: agency-os` exchanges it for a
 * new access token.
 */
import type { User } from "@workspace/api-client-react";

let accessToken: string | null = null;

/**
 * Session epoch: bumped on logout and login. A refresh that started in an older
 * epoch is discarded, and once logout has started no new refresh is made, so a late
 * 401 handler cannot resurrect a session the user just ended.
 */
let sessionEpoch = 0;
let loggedOut = false;

/** Call when the user signs in (resets the logged-out latch). */
export function markLoggedIn(): void {
  sessionEpoch++;
  loggedOut = false;
}

export function getAuthToken(): string {
  return accessToken ?? "";
}

export function setAuthToken(token: string | null): void {
  accessToken = token || null;
}

/** Keys older versions of the app wrote the token / profile data into. */
const LEGACY_STORAGE_KEYS = [
  "agency_token",
  "token",
  "auth_token",
  "agency_jwt_token",
  "agency_user",
  "user",
  "session_expired_message",
  "agencyos_biz_details",
];

export function clearLegacyStorage(): void {
  if (typeof window === "undefined") return;
  for (const key of LEGACY_STORAGE_KEYS) {
    try {
      window.localStorage.removeItem(key);
      window.sessionStorage.removeItem(key);
    } catch {
      // storage unavailable
    }
  }
}

// The unpatched fetch, so session calls never recurse through the app's interceptor.
const rawFetch: typeof fetch | null =
  typeof window !== "undefined" && typeof window.fetch === "function" ? window.fetch.bind(window) : null;

export type SessionResult = { token: string; user: User };

let refreshInFlight: Promise<SessionResult | null> | null = null;
let lastFailedRefreshAt = 0;
const FAILED_REFRESH_COOLDOWN_MS = 3000;

/**
 * Exchange the httpOnly refresh cookie for a new access token. Concurrent
 * callers share one request. Returns null when there is no valid session.
 */
export function refreshSession(): Promise<SessionResult | null> {
  if (loggedOut) return Promise.resolve(null);
  if (refreshInFlight) return refreshInFlight;
  if (Date.now() - lastFailedRefreshAt < FAILED_REFRESH_COOLDOWN_MS) return Promise.resolve(null);

  const doFetch = rawFetch ?? fetch;
  const epoch = sessionEpoch;
  refreshInFlight = (async () => {
    try {
      const res = await doFetch("/api/auth/refresh", {
        method: "POST",
        credentials: "include",
        headers: { "X-Requested-With": "agency-os", Accept: "application/json" },
      });
      if (!res.ok) return null;
      const data = (await res.json()) as { token?: string; user?: User };
      // 200 { token: null, user: null } means "no cookie": simply not logged in.
      if (!data?.token || !data.user) return null;
      if (epoch !== sessionEpoch || loggedOut) return null;
      accessToken = data.token;
      return { token: data.token, user: data.user };
    } catch {
      return null;
    }
  })().then((result) => {
    if (!result) lastFailedRefreshAt = Date.now();
    refreshInFlight = null;
    return result;
  });
  return refreshInFlight;
}

/** Tell the server to clear the refresh cookie. Best effort. */
export async function serverLogout(): Promise<void> {
  const doFetch = rawFetch ?? fetch;
  const token = accessToken;
  // Latch first: from here on no 401 handler may refresh or restore the session.
  sessionEpoch++;
  loggedOut = true;
  accessToken = null;
  // Let a refresh that was already in flight land first so our clear-cookie wins.
  const pending = refreshInFlight;
  if (pending) await pending.catch(() => null);
  try {
    await doFetch("/api/auth/logout", {
      method: "POST",
      credentials: "include",
      headers: {
        "X-Requested-With": "agency-os",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    });
  } catch {
    // network failure: the local state is cleared regardless
  }
}

/** Invalidate every session of this user (bumps tokenVersion on the server). Resolves true on success. */
export async function serverLogoutAll(): Promise<boolean> {
  const doFetch = rawFetch ?? fetch;
  try {
    const res = await doFetch("/api/auth/logout?all=1", {
      method: "POST",
      credentials: "include",
      headers: {
        "X-Requested-With": "agency-os",
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      },
    });
    return res.ok;
  } catch {
    return false;
  }
}

// ─── Session-lost notification (refresh failed after a 401) ───────────────
type Listener = () => void;
const sessionLostListeners = new Set<Listener>();

export function onSessionLost(listener: Listener): () => void {
  sessionLostListeners.add(listener);
  return () => sessionLostListeners.delete(listener);
}

export function notifySessionLost(): void {
  sessionLostListeners.forEach((l) => l());
}

// ─── fetch wrapper for raw `fetch("/api/...")` callers ─────────────────────
function urlOf(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (typeof URL !== "undefined" && input instanceof URL) return input.toString();
  return (input as Request).url;
}

function isSameOriginApi(url: string): boolean {
  if (url.startsWith("/")) return url.startsWith("/api/") || url === "/api";
  try {
    const u = new URL(url, window.location.origin);
    return u.origin === window.location.origin && u.pathname.startsWith("/api/");
  } catch {
    return false;
  }
}

function isAuthEndpoint(url: string): boolean {
  return /\/api\/(v1\/)?auth\//.test(url);
}

/**
 * Wrap a fetch so same-origin /api calls carry the in-memory token, auth
 * endpoints send credentials, and a 401 triggers one refresh + one retry
 * (otherwise the session is reported lost).
 */
export function withAuth(base: typeof fetch): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = urlOf(input);
    if (!isSameOriginApi(url) || (typeof Request !== "undefined" && input instanceof Request)) {
      return base(input, init);
    }

    const authEndpoint = isAuthEndpoint(url);
    const headers = new Headers(init?.headers);
    if (!headers.has("authorization") && accessToken) {
      headers.set("authorization", `Bearer ${accessToken}`);
    }
    const nextInit: RequestInit = { ...init, headers };
    if (authEndpoint && !nextInit.credentials) nextInit.credentials = "include";

    const res = await base(input, nextInit);
    if (res.status !== 401 || authEndpoint) return res;

    const session = await refreshSession();
    if (!session) {
      notifySessionLost();
      return res;
    }
    const retryHeaders = new Headers(nextInit.headers);
    retryHeaders.set("authorization", `Bearer ${session.token}`);
    const retry = await base(input, { ...nextInit, headers: retryHeaders });
    if (retry.status === 401) notifySessionLost();
    return retry;
  }) as typeof fetch;
}
