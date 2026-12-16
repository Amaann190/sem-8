/**
 * Client session state.
 *
 * The access token (15 min) lives ONLY in this module's memory, never in
 * localStorage/sessionStorage. The long-lived refresh token is an httpOnly
 * cookie (`aos_rt`) that script cannot read; `POST /api/auth/refresh` with
 * `credentials: "include"` + `X-Requested-With: agency-os` exchanges it for a
 * new access token.
 */
import type { AppUser as User } from "@/lib/app-user";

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

  const epoch = sessionEpoch;
  refreshInFlight = (async () => {
    try {
      const res = await fetch("/api/auth/refresh", {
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
  const token = accessToken;
  // Latch first: from here on no 401 handler may refresh or restore the session.
  sessionEpoch++;
  loggedOut = true;
  accessToken = null;
  // Let a refresh that was already in flight land first so our clear-cookie wins.
  const pending = refreshInFlight;
  if (pending) await pending.catch(() => null);
  try {
    await fetch("/api/auth/logout", {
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
  try {
    const res = await fetch("/api/auth/logout?all=1", {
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
