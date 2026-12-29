import type { Request, Response, NextFunction } from "express";
import { verifyToken } from "../lib/jwt";
import { logger } from "../lib/logger";
import { db } from "@workspace/db";
import { usersTable } from "@workspace/db/schema";
import { and, eq, isNull } from "drizzle-orm";
import { asyncHandler } from "../lib/asyncHandler";
import { tagGuard } from "./guardMeta";
import {
  getEffectiveModules,
  getModulePermissions,
  hasConfiguredModule,
  parseConfiguredModules,
  canManageModuleSection,
  canManageTaskWorkspace as canManageTaskWorkspaceFromModules,
} from "./moduleAccess";
import { resolveUserRbacPermissions } from "../services/rbacService";
import {
  isManagerRole,
  MANAGER_DEFAULT_PERMISSIONS,
  SUPER_ADMIN_PERMISSIONS,
  type Permission,
} from "@workspace/permissions";

export const PRIVILEGED_ROLES = ["SUPER_ADMIN"] as const;

// Permission keys, role defaults, module bundles and the manager-role list live in one registry
// (lib/permissions). Re-exported here because most routes import them from this module.
export { isManagerRole, MANAGER_ROLES } from "@workspace/permissions";
export type { Permission } from "@workspace/permissions";

export function isPrivilegedRole(systemRole?: string | null): boolean {
  if (!systemRole) return false;
  return PRIVILEGED_ROLES.includes(systemRole as any);
}

// Account managers have delegated access to modules such as Sales, but they
// are still employees for the task workspace. Only these roles can see and
// manage the company-wide task board.
export function canManageTaskWorkspace(systemRole?: string | null, allowedModules?: unknown, role?: string | null): boolean {
  if (isManagerRole(systemRole) || isManagerRole(role)) return true;
  return canManageTaskWorkspaceFromModules(systemRole, allowedModules);
}

export function canManageEnabledSection(
  systemRole: string | null | undefined,
  module: string,
  allowedModules: unknown,
): boolean {
  if (isManagerRole(systemRole) && ["projects", "tasks", "content", "clients", "meetings", "reports"].includes(module)) {
    return true;
  }
  return canManageModuleSection(systemRole, module, allowedModules);
}

export function canManageProjectWorkspace(systemRole?: string | null, allowedModules?: unknown, role?: string | null): boolean {
  if (isManagerRole(systemRole) || isManagerRole(role)) return true;
  return canManageEnabledSection(systemRole, "projects", allowedModules);
}

export function canManageMeetingWorkspace(systemRole?: string | null, allowedModules?: unknown): boolean {
  return canManageEnabledSection(systemRole, "meetings", allowedModules);
}

/**
 * Coarse access tier used by a few routes. "ADMIN" here means a Super Admin or a manager-class account (or a
 * delegated admin) when it comes from `authorizePermissions`, and the Super Admin only when it comes from
 * `requireRole("ADMIN")`. Module switches never raise it: the task workspace uses `canManageTaskWorkspace`.
 */
export type UserRole = "ADMIN" | "EMPLOYEE";

export const requireAuth = tagGuard(asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
  const header = req.headers.authorization;
  if (!header?.startsWith("Bearer ")) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  const token = header.slice(7);
  let payload;
  try {
    // Access tokens only: refresh tokens and tokens without a version are rejected here.
    payload = verifyToken(token);
  } catch {
    return res.status(401).json({ error: "Invalid or expired token" });
  }

  const userId = payload.sub;

  const [user] = await db
    .select({
      isActive: usersTable.isActive,
      systemRole: usersTable.systemRole,
      role: usersTable.role,
      tokenVersion: usersTable.tokenVersion,
      allowedModules: usersTable.allowedModules,
      isDelegatedAdmin: usersTable.isDelegatedAdmin,
      portalMode: usersTable.portalMode,
      viewAllClients: usersTable.viewAllClients,
    })
    .from(usersTable)
    .where(and(eq(usersTable.id, userId), isNull(usersTable.deletedAt)));

  if (!user) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  if (!user.isActive) {
    return res.status(401).json({ error: "Your account is inactive or pending approval." });
  }

  if (payload.tv !== user.tokenVersion) {
    return res.status(401).json({ error: "Session expired due to permission update. Please sign in again." });
  }

  (req as Request & { userId: string }).userId = userId;
  (req as any).userSystemRole = user.systemRole;
  (req as any).userRoleText = user.role;
  // Router-level guards (routes/meetings.ts) read this before any permission middleware has run.
  (req as any).userConfiguredModules = parseConfiguredModules(user.allowedModules);
  // Per-request cache: the permission middleware reuses this row instead of reading the user a second time.
  // It lives only on this request, so a role or module change is always seen by the next request.
  (req as any).authUserRow = user;
  return next();
}), { kind: "auth" });

function authorizePermissions(
  requiredPermissions: Permission[],
  forbiddenMessage: string,
) {
  return tagGuard(asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
    const userId = (req as any).userId;
    if (!userId) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    const user =
      ((req as any).authUserRow as {
        systemRole: string | null;
        role: string | null;
        isActive: boolean;
        allowedModules: unknown;
        isDelegatedAdmin: boolean | null;
        portalMode: string | null;
        viewAllClients: boolean | null;
      } | undefined) ??
      (
        await db
          .select({
            systemRole: usersTable.systemRole,
            role: usersTable.role,
            isActive: usersTable.isActive,
            allowedModules: usersTable.allowedModules,
            isDelegatedAdmin: usersTable.isDelegatedAdmin,
            portalMode: usersTable.portalMode,
            viewAllClients: usersTable.viewAllClients,
          })
          .from(usersTable)
          .where(eq(usersTable.id, userId))
      )[0];

    if (!user) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    if (!user.isActive) {
      return res.status(401).json({ error: "Your account is inactive or pending approval." });
    }

    const isSuperAdmin = user.systemRole === "SUPER_ADMIN" || user.role === "SUPER_ADMIN";
    const isDelegated = Boolean(user.isDelegatedAdmin);
    const isManager = isManagerRole(user.systemRole) || isManagerRole(user.role) || isDelegated;
    const allowedModulesList = getEffectiveModules(user.allowedModules);
    const configuredModulesList = parseConfiguredModules(user.allowedModules);
    const role: UserRole = isSuperAdmin || isManager ? "ADMIN" : "EMPLOYEE";
    const basePermissions: string[] = isSuperAdmin
      ? [...SUPER_ADMIN_PERMISSIONS]
      : getModulePermissions(user.allowedModules, { includeManage: isManager });

    const effectivePermissions = new Set<string>(basePermissions);
    if (isManager) {
      for (const p of MANAGER_DEFAULT_PERMISSIONS) {
        effectivePermissions.add(p);
      }
    }

    // Merge normalized DB RBAC permissions (multi-role + user overrides)
    if (!isSuperAdmin) {
      try {
        // Several permission middlewares can run for one request (router-level plus route-level): resolve once.
        const memo = ((req as any).rbacMemo ??= resolveUserRbacPermissions(userId)) as ReturnType<typeof resolveUserRbacPermissions>;
        const rbac = await memo;
        for (const p of rbac.granted) effectivePermissions.add(p);
        for (const p of rbac.denied) effectivePermissions.delete(p);
        (req as any).userPermissionScopes = rbac.scopes;
        (req as any).userRbacRoles = rbac.roleNames;
      } catch (err) {
        // Fail closed: if RBAC denials cannot be resolved we cannot know which permissions are
        // revoked, so deny rather than silently granting.
        logger.error({ err, userId }, "RBAC permission resolution failed; denying request");
        return res.status(503).json({ error: "Permission check temporarily unavailable" });
      }
    }

    if (!requiredPermissions.some((p) => effectivePermissions.has(p))) {
      return res.status(403).json({ error: forbiddenMessage });
    }

    (req as any).userPermissions = effectivePermissions;
    (req as any).userRole = role;
    (req as any).userSystemRole = user.systemRole;
    (req as any).userRoleText = user.role;
    (req as any).userIsDelegatedAdmin = isDelegated;
    (req as any).userPortalMode = user.portalMode || "MODE_1";
    (req as any).userViewAllClients = Boolean(user.viewAllClients) || isSuperAdmin || isManager;
    (req as any).userAllowedModules = allowedModulesList;
    (req as any).userConfiguredModules = configuredModulesList ?? [];

    return next();
  }), { kind: "permission", anyOf: requiredPermissions });
}

/** True when the permission middleware resolved this permission for the current request. */
export function hasPermission(req: Request, permission: Permission): boolean {
  const set = (req as any).userPermissions as Set<string> | undefined;
  return Boolean(set && set.has(permission));
}

export function requirePermission(permission: Permission) {
  return authorizePermissions([permission], `Forbidden: Missing required permission ${permission}`);
}

export function requireAnyPermission(...permissions: Permission[]) {
  return authorizePermissions(permissions, `Forbidden: Missing required permission (one of ${permissions.join(", ")})`);
}

/**
 * Role gate with deliberately narrow meaning: `requireRole("ADMIN")` passes ONLY for a SUPER_ADMIN (root).
 * Managers and delegated admins hold permissions through `requirePermission`, not through this gate.
 * The old per-role permission tables (`ROLE_PERMISSIONS`) were dead and are gone: role defaults live in
 * @workspace/permissions (SUPER_ADMIN_PERMISSIONS, MANAGER_DEFAULT_PERMISSIONS, DEFAULT_EMPLOYEE_PERMISSIONS).
 */
export function requireRole(allowedRole: UserRole) {
  return tagGuard(asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
    const userId = (req as any).userId;
    if (!userId) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    const [user] = await db
      .select({
        systemRole: usersTable.systemRole,
        isActive: usersTable.isActive,
        isDelegatedAdmin: usersTable.isDelegatedAdmin,
        portalMode: usersTable.portalMode
      })
      .from(usersTable)
      .where(eq(usersTable.id, userId));

    if (!user) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    if (!user.isActive) {
      return res.status(401).json({ error: "Your account is inactive or pending approval." });
    }

    const isSuperAdmin = user.systemRole === "SUPER_ADMIN";
    const isDelegatedAdmin = Boolean(user.isDelegatedAdmin);

    const role: UserRole = isSuperAdmin ? "ADMIN" : "EMPLOYEE";
    if (allowedRole === "ADMIN" && role !== "ADMIN") {
      return res.status(403).json({ error: `Forbidden: ${allowedRole} role required` });
    }

    (req as any).userRole = role;
    (req as any).userSystemRole = user.systemRole;
    (req as any).userIsDelegatedAdmin = Boolean(user.isDelegatedAdmin);

    return next();
    // "EMPLOYEE" lets every active account through, so it is only a sign-in check.
  }), allowedRole === "ADMIN" ? { kind: "check", name: "root" } : { kind: "auth" });
}
