import { Router } from "express";
import { db } from "@workspace/db";
import { usersTable } from "@workspace/db/schema";
import { and, eq, isNull, sql } from "drizzle-orm";
import { hash, compare } from "bcryptjs";
import type { Request, Response } from "express";
import {
  signToken,
  signRefreshToken,
  verifyRefreshToken,
  verifyToken,
  refreshTokenMaxAgeMs,
  refreshTokenLifetimeSeconds,
} from "../lib/jwt";
import { normalizeSessions, removeSession, rotateSession, startSession } from "../lib/refreshSessions";
import { asyncHandler } from "../lib/asyncHandler";
import { createError } from "../middleware/errorHandler";
import { requireAuth } from "../middleware/auth";
import { authLogger } from "../lib/logger";
import { syncUserEmployeeAndRole } from "../services/userService";
import { NotificationService } from "../services/notificationService";
import { validateBody } from "../middleware/validate";
import { LoginBody, RegisterBody, ChangePasswordBody } from "@workspace/api-zod";

function parseAllowedModules(val: unknown): string[] {
  if (Array.isArray(val)) return val as string[];
  if (typeof val === "string" && val) {
    try {
      const parsed = JSON.parse(val);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return val.split(",").map((s) => s.trim()).filter(Boolean);
    }
  }
  return [];
}

const MIN_PASSWORD_LENGTH = 8;
const BCRYPT_COST = 12;

const router = Router();

export const REFRESH_COOKIE = "aos_rt";
const CSRF_HEADER = "x-requested-with";
const CSRF_VALUE = "agency-os";
const REFRESH_COOKIE_PATH = "/api/auth";

// Compared when the email is unknown so response time does not reveal which emails exist.
let dummyHashPromise: Promise<string> | null = null;
function getDummyHash(): Promise<string> {
  if (!dummyHashPromise) dummyHashPromise = hash("not-a-real-password", BCRYPT_COST);
  return dummyHashPromise;
}

function refreshCookieOptions() {
  return {
    httpOnly: true,
    sameSite: "strict" as const,
    secure: process.env.NODE_ENV === "production",
    path: REFRESH_COOKIE_PATH,
  };
}

function setRefreshCookie(res: Response, userId: string, tokenVersion: number, session: { sid: string; jti: string }) {
  res.cookie(REFRESH_COOKIE, signRefreshToken(userId, tokenVersion, { sid: session.sid, jti: session.jti }), {
    ...refreshCookieOptions(),
    maxAge: refreshTokenMaxAgeMs(),
  });
}

/**
 * Registers a brand new refresh session for the user (login, password change). `resetOthers`
 * drops every other session (used when tokenVersion was bumped, so they are dead anyway).
 */
async function createRefreshSession(userId: string, resetOthers = false): Promise<{ sid: string; jti: string }> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ refreshSessions: usersTable.refreshSessions })
      .from(usersTable)
      .where(eq(usersTable.id, userId))
      .for("update");
    const existing = resetOthers ? [] : normalizeSessions(row?.refreshSessions);
    const started = startSession(existing, Date.now(), refreshTokenLifetimeSeconds());
    await tx.update(usersTable).set({ refreshSessions: started.sessions }).where(eq(usersTable.id, userId));
    return { sid: started.sid, jti: started.jti };
  });
}

function clearRefreshCookie(res: Response) {
  res.clearCookie(REFRESH_COOKIE, refreshCookieOptions());
}

function hasCsrfHeader(req: Request): boolean {
  return String(req.headers[CSRF_HEADER] || "").toLowerCase() === CSRF_VALUE;
}

function publicUser(user: {
  id: string;
  name: string;
  email: string;
  role: string;
  systemRole: string;
  allowedModules: unknown;
  mustChangePassword?: boolean | null;
  isDelegatedAdmin?: boolean | null;
  portalMode?: string | null;
  viewAllClients?: boolean | null;
}) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    systemRole: user.systemRole,
    allowedModules: parseAllowedModules(user.allowedModules),
    mustChangePassword: Boolean(user.mustChangePassword),
    // The web app picks the portal and the manager buttons from these.
    isDelegatedAdmin: Boolean(user.isDelegatedAdmin),
    portalMode: user.portalMode || "MODE_1",
    viewAllClients: Boolean(user.viewAllClients),
  };
}

router.post("/auth/login", validateBody(LoginBody, "Email and password are required"), asyncHandler(async (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password || typeof email !== "string" || typeof password !== "string") {
    throw createError("Email and password are required", 400);
  }

  const cleanEmail = email.trim().toLowerCase();

  // Exact, case-insensitive match. Never LIKE/ILIKE: '%' and '_' must not act as wildcards.
  const [user] = await db
    .select({
      id: usersTable.id,
      name: usersTable.name,
      email: usersTable.email,
      role: usersTable.role,
      systemRole: usersTable.systemRole,
      allowedModules: usersTable.allowedModules,
      isActive: usersTable.isActive,
      password: usersTable.password,
      tokenVersion: usersTable.tokenVersion,
      mustChangePassword: usersTable.mustChangePassword,
      isDelegatedAdmin: usersTable.isDelegatedAdmin,
      portalMode: usersTable.portalMode,
      viewAllClients: usersTable.viewAllClients,
    })
    .from(usersTable)
    .where(and(eq(sql`lower(${usersTable.email})`, cleanEmail), isNull(usersTable.deletedAt)));

  if (!user) {
    await compare(password, await getDummyHash()).catch(() => false);
    authLogger.warn("Login failure: unknown email");
    throw createError("Invalid credentials", 401);
  }

  // The bcrypt comparison is the only credential check. There are no fallback or master passwords.
  const valid = await compare(password, user.password || "");

  if (!valid) {
    authLogger.warn({ userId: user.id }, "Login failure: Invalid password");
    throw createError("Invalid credentials", 401);
  }

  if (!user.isActive) {
    authLogger.warn({ userId: user.id }, "Login failure: Account deactivated");
    throw createError(
      "Your account has been deactivated. Please contact your administrator.",
      403,
    );
  }

  const token = signToken(user.id, user.tokenVersion);
  setRefreshCookie(res, user.id, user.tokenVersion, await createRefreshSession(user.id));

  authLogger.info({ userId: user.id, role: user.role }, "Login success");

  // mustChangePassword is advisory (the account still uses a well-known default password); login is not blocked.
  return res.json({ token, user: publicUser(user), mustChangePassword: Boolean(user.mustChangePassword) });
}));

router.get("/auth/me", requireAuth, asyncHandler(async (req, res) => {
  const userId = (req as any).userId;
  const [user] = await db
    .select({
      id: usersTable.id,
      name: usersTable.name,
      email: usersTable.email,
      role: usersTable.role,
      systemRole: usersTable.systemRole,
      allowedModules: usersTable.allowedModules,
      isActive: usersTable.isActive,
      mustChangePassword: usersTable.mustChangePassword,
      isDelegatedAdmin: usersTable.isDelegatedAdmin,
      portalMode: usersTable.portalMode,
      viewAllClients: usersTable.viewAllClients,
    })
    .from(usersTable)
    .where(and(eq(usersTable.id, userId), isNull(usersTable.deletedAt)));

  if (!user || !user.isActive) {
    throw createError("User not found or deactivated", 401);
  }

  return res.json(publicUser(user));
}));

router.post("/auth/refresh", asyncHandler(async (req, res) => {
  // CSRF guard: a cross-site form post cannot set a custom header.
  if (!hasCsrfHeader(req)) {
    throw createError("Missing required header", 403);
  }

  // The refresh token is read ONLY from the httpOnly cookie, never from the body or headers.
  const refreshToken = (req as any).cookies?.[REFRESH_COOKIE];
  if (refreshToken === undefined || refreshToken === null || refreshToken === "") {
    // Anonymous visitor (no session cookie at all): not an error, there is simply no session.
    return res.json({ token: null, user: null });
  }
  if (typeof refreshToken !== "string") {
    clearRefreshCookie(res);
    throw createError("Invalid or expired refresh token", 401);
  }

  let payload;
  try {
    payload = verifyRefreshToken(refreshToken);
  } catch (err: any) {
    authLogger.warn(`Token refresh failure: ${err.message}`);
    clearRefreshCookie(res);
    throw createError("Invalid or expired refresh token", 401);
  }

  // The row is locked so two near-simultaneous refreshes from one browser are serialised.
  const outcome = await db.transaction(async (tx) => {
    const [user] = await tx
      .select({
        id: usersTable.id,
        name: usersTable.name,
        email: usersTable.email,
        role: usersTable.role,
        systemRole: usersTable.systemRole,
        allowedModules: usersTable.allowedModules,
        isActive: usersTable.isActive,
        tokenVersion: usersTable.tokenVersion,
        mustChangePassword: usersTable.mustChangePassword,
        isDelegatedAdmin: usersTable.isDelegatedAdmin,
        portalMode: usersTable.portalMode,
        viewAllClients: usersTable.viewAllClients,
        refreshSessions: usersTable.refreshSessions,
      })
      .from(usersTable)
      .where(and(eq(usersTable.id, payload.sub), isNull(usersTable.deletedAt)))
      .for("update");

    if (!user || payload.tv !== user.tokenVersion) return { kind: "invalid" as const };
    if (!user.isActive) return { kind: "inactive" as const, userId: user.id };

    const rotation = rotateSession(
      normalizeSessions(user.refreshSessions),
      { sid: payload.sid, jti: payload.jti },
      Date.now(),
      refreshTokenLifetimeSeconds(),
    );

    if (rotation.kind === "reuse") {
      // An already-rotated token was presented again: assume the cookie was stolen. Kill every session.
      await tx
        .update(usersTable)
        .set({ tokenVersion: sql`${usersTable.tokenVersion} + 1`, refreshSessions: [] })
        .where(eq(usersTable.id, user.id));
      return { kind: "reuse" as const, userId: user.id };
    }
    if (rotation.kind === "unknown") return { kind: "unknown" as const, userId: user.id };

    if (rotation.kind === "rotated") {
      await tx.update(usersTable).set({ refreshSessions: rotation.sessions }).where(eq(usersTable.id, user.id));
    }
    return { kind: "ok" as const, user, sid: rotation.sid, jti: rotation.jti };
  });

  if (outcome.kind === "reuse") {
    authLogger.warn({ userId: outcome.userId }, "Token refresh: reuse of a rotated refresh token detected; all sessions revoked");
    clearRefreshCookie(res);
    throw createError("Invalid or expired refresh token", 401);
  }
  if (outcome.kind === "unknown") {
    authLogger.warn({ userId: outcome.userId }, "Token refresh failure: session no longer exists");
    clearRefreshCookie(res);
    throw createError("Invalid or expired refresh token", 401);
  }
  if (outcome.kind === "invalid") {
    authLogger.warn({ userId: payload.sub }, "Token refresh failure: unknown user or stale token version");
    clearRefreshCookie(res);
    throw createError("Invalid or expired refresh token", 401);
  }
  if (outcome.kind === "inactive") {
    authLogger.warn({ userId: outcome.userId }, "Token refresh failure: Account deactivated");
    clearRefreshCookie(res);
    throw createError(
      "Your account has been deactivated. Please contact your administrator.",
      403,
    );
  }

  const { user } = outcome;
  setRefreshCookie(res, user.id, user.tokenVersion, { sid: outcome.sid, jti: outcome.jti });
  authLogger.info({ userId: user.id }, "Token refresh success");

  return res.json({
    token: signToken(user.id, user.tokenVersion),
    user: publicUser(user),
    mustChangePassword: Boolean(user.mustChangePassword),
  });
}));

router.post("/auth/logout", asyncHandler(async (req, res) => {
  if (req.query.all === "1" || req.query.all === "true") {
    // Sign out everywhere: bump tokenVersion so every access and refresh token dies.
    if (!hasCsrfHeader(req)) {
      throw createError("Missing required header", 403);
    }
    let userId: string | undefined;
    let tv: number | undefined;
    const cookieToken = (req as any).cookies?.[REFRESH_COOKIE];
    try {
      if (cookieToken) {
        const p = verifyRefreshToken(cookieToken);
        userId = p.sub;
        tv = p.tv;
      } else if (req.headers.authorization?.startsWith("Bearer ")) {
        const p = verifyToken(req.headers.authorization.slice(7));
        userId = p.sub;
        tv = p.tv;
      }
    } catch {
      // fall through: nothing to revoke
    }
    if (userId) {
      await db
        .update(usersTable)
        .set({ tokenVersion: sql`${usersTable.tokenVersion} + 1`, refreshSessions: [] })
        .where(and(eq(usersTable.id, userId), eq(usersTable.tokenVersion, tv as number)));
    }
  } else {
    // Plain logout: forget this browser's refresh session so its cookie can never be replayed.
    const cookieToken = (req as any).cookies?.[REFRESH_COOKIE];
    if (typeof cookieToken === "string" && cookieToken) {
      try {
        const p = verifyRefreshToken(cookieToken);
        if (p.sid) {
          await db.transaction(async (tx) => {
            const [row] = await tx
              .select({ refreshSessions: usersTable.refreshSessions })
              .from(usersTable)
              .where(eq(usersTable.id, p.sub))
              .for("update");
            if (row) {
              await tx
                .update(usersTable)
                .set({ refreshSessions: removeSession(normalizeSessions(row.refreshSessions), p.sid as string) })
                .where(eq(usersTable.id, p.sub));
            }
          });
        }
      } catch {
        // invalid or expired cookie: nothing to forget
      }
    }
  }
  clearRefreshCookie(res);
  return res.json({ message: "Logged out" });
}));

router.post("/auth/register", validateBody(RegisterBody), asyncHandler(async (req, res) => {
  const { name, email: rawEmail, password } = req.body || {};
  if (!name || !rawEmail || !password || typeof name !== "string" || typeof rawEmail !== "string" || typeof password !== "string") {
    throw createError("Name, email, and password are required", 400);
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw createError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters`, 400);
  }
  const email = rawEmail.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw createError("A valid email address is required", 400, undefined, "email");
  }

  const [existing] = await db
    .select({ id: usersTable.id })
    .from(usersTable)
    .where(eq(sql`lower(${usersTable.email})`, email));
  if (existing) throw createError("An account with this email already exists", 409);

  const passwordHash = await hash(password, BCRYPT_COST);
  const [user] = await db
    .insert(usersTable)
    .values({
      name,
      email,
      password: passwordHash,
      role: "TEAM_MEMBER",
      systemRole: "TEAM_MEMBER",
      portalMode: "MODE_2",
      isActive: false,
    })
    .returning({
      id: usersTable.id,
      name: usersTable.name,
      email: usersTable.email,
      role: usersTable.role,
      systemRole: usersTable.systemRole,
      isActive: usersTable.isActive,
    });

  await syncUserEmployeeAndRole(user);

  try {
    await NotificationService.notifyAdminsAndManagers({
      type: "USER_REGISTERED",
      title: "New User Registration Pending Approval",
      message: `${user.name} (${user.email}) registered as TEAM_MEMBER and requires activation.`,
      actionUrl: "/users",
    });
  } catch (notifErr) {
    authLogger.warn({ notifErr }, "Failed to notify admins of user registration");
  }

  return res.status(201).json({
    message: "Account created successfully. Please wait for administrator approval before logging in.",
    user,
  });
}));

router.post(["/auth/change-password", "/change-password"], requireAuth, validateBody(ChangePasswordBody), asyncHandler(async (req, res) => {
  const userId = (req as any).userId;
  const { currentPassword, newPassword } = req.body || {};

  if (!currentPassword || !newPassword) {
    throw createError("Both currentPassword and newPassword are required", 400);
  }
  if (typeof currentPassword !== "string" || typeof newPassword !== "string" || newPassword.length < MIN_PASSWORD_LENGTH) {
    throw createError(`New password must be at least ${MIN_PASSWORD_LENGTH} characters`, 400);
  }

  const [user] = await db
    .select({ id: usersTable.id, password: usersTable.password, tokenVersion: usersTable.tokenVersion })
    .from(usersTable)
    .where(eq(usersTable.id, userId))
    .limit(1);

  if (!user) {
    throw createError("User not found", 404);
  }

  const matches = await compare(currentPassword, user.password);
  if (!matches) {
    throw createError("Incorrect current password", 400);
  }

  const hashedPassword = await hash(newPassword, BCRYPT_COST);
  // Bump tokenVersion so every other session (and any stolen token) is signed out.
  const [updated] = await db
    .update(usersTable)
    .set({
      password: hashedPassword,
      updatedAt: new Date(),
      tokenVersion: sql`${usersTable.tokenVersion} + 1`,
      mustChangePassword: false,
    })
    .where(eq(usersTable.id, userId))
    .returning({ tokenVersion: usersTable.tokenVersion });

  // Keep the current browser signed in with a fresh token pair (every other session just died).
  setRefreshCookie(res, userId, updated.tokenVersion, await createRefreshSession(userId, true));
  return res.json({ message: "Password updated successfully", token: signToken(userId, updated.tokenVersion) });
}));

export default router;


