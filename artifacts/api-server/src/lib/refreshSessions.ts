import { randomUUID } from "crypto";
import type { RefreshSessionRecord } from "@workspace/db/schema";

/** An old refresh token is still accepted for this long after it was rotated (parallel refreshes from one tab). */
export const REFRESH_GRACE_MS = 10_000;
/** Upper bound of concurrently remembered sessions (devices / browsers) per user. */
export const MAX_REFRESH_SESSIONS = 20;

export function normalizeSessions(value: unknown): RefreshSessionRecord[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (s): s is RefreshSessionRecord =>
      !!s && typeof s === "object" && typeof (s as any).sid === "string" && typeof (s as any).jti === "string",
  );
}

/** Drops expired sessions and keeps only the most recently used ones. */
export function pruneSessions(sessions: RefreshSessionRecord[], nowMs: number): RefreshSessionRecord[] {
  const live = sessions.filter((s) => typeof s.exp === "number" && s.exp * 1000 > nowMs);
  if (live.length <= MAX_REFRESH_SESSIONS) return live;
  return [...live].sort((a, b) => b.rotatedAt - a.rotatedAt).slice(0, MAX_REFRESH_SESSIONS);
}

/** Starts a new session (login / password change). */
export function startSession(
  sessions: RefreshSessionRecord[],
  nowMs: number,
  lifetimeSeconds: number,
): { sessions: RefreshSessionRecord[]; sid: string; jti: string } {
  const sid = randomUUID();
  const jti = randomUUID();
  const entry: RefreshSessionRecord = {
    sid,
    jti,
    prevJti: null,
    rotatedAt: nowMs,
    exp: Math.floor(nowMs / 1000) + lifetimeSeconds,
  };
  return { sessions: pruneSessions([...sessions, entry], nowMs), sid, jti };
}

export type RotationResult =
  /** The cookie held the current jti: a new jti was issued. */
  | { kind: "rotated"; sessions: RefreshSessionRecord[]; sid: string; jti: string }
  /** The cookie held the previous jti within the grace window: re-issue the CURRENT jti, change nothing. */
  | { kind: "grace"; sessions: RefreshSessionRecord[]; sid: string; jti: string }
  /** The cookie held an old jti outside the grace window: probable theft / replay. */
  | { kind: "reuse" }
  /** The session no longer exists (logged out, expired or evicted). Nothing to steal. */
  | { kind: "unknown" };

/**
 * Pure rotation logic for one refresh request.
 * A token without sid/jti (issued before rotation existed) is treated as unknown.
 */
export function rotateSession(
  sessions: RefreshSessionRecord[],
  presented: { sid?: unknown; jti?: unknown },
  nowMs: number,
  lifetimeSeconds: number,
): RotationResult {
  if (typeof presented.sid !== "string" || typeof presented.jti !== "string") return { kind: "unknown" };
  const live = pruneSessions(sessions, nowMs);
  const entry = live.find((s) => s.sid === presented.sid);
  if (!entry) return { kind: "unknown" };

  if (entry.jti === presented.jti) {
    const jti = randomUUID();
    const next: RefreshSessionRecord = {
      sid: entry.sid,
      jti,
      prevJti: entry.jti,
      rotatedAt: nowMs,
      exp: Math.floor(nowMs / 1000) + lifetimeSeconds,
    };
    return { kind: "rotated", sessions: live.map((s) => (s.sid === entry.sid ? next : s)), sid: entry.sid, jti };
  }

  if (entry.prevJti && entry.prevJti === presented.jti && nowMs - entry.rotatedAt <= REFRESH_GRACE_MS) {
    return { kind: "grace", sessions: live, sid: entry.sid, jti: entry.jti };
  }
  return { kind: "reuse" };
}

export function removeSession(sessions: RefreshSessionRecord[], sid: string): RefreshSessionRecord[] {
  return sessions.filter((s) => s.sid !== sid);
}
