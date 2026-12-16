import type { Request, Response, NextFunction } from "express";
import { verifyToken } from "../lib/jwt";
import { logger } from "../lib/logger";
import { db } from "@workspace/db";
import { usersTable } from "@workspace/db/schema";
import { and, eq, isNull } from "drizzle-orm";
import { asyncHandler } from "../lib/asyncHandler";
import {
  getEffectiveModules,
  getModulePermissions,
  hasConfiguredModule,
  parseConfiguredModules,
  canManageModuleSection,
  canManageTaskWorkspace as canManageTaskWorkspaceFromModules,
} from "./moduleAccess";
import { resolveUserRbacPermissions } from "../services/rbacService";

export const PRIVILEGED_ROLES = ["SUPER_ADMIN"] as const;

// Roles are free text, so compare against an exact allow-list. Substring matching
// would promote unrelated roles (for example "THREE_D_ARTIST" contains "HR").
const MANAGER_ROLES: ReadonlySet<string> = new Set([
  "SUPER_ADMIN",
  "ADMIN",
  "MANAGER",
  "PROJECT_MANAGER",
  "ACCOUNT_MANAGER",
  "DIRECTOR",
  "LEAD",
  "PRODUCTION_COORDINATOR",
  "PROJECT_COORDINATOR",
  "COORDINATOR",
  "PC",
  "CREATIVE_DIRECTOR",
  "CONTENT_LEAD",
  "HEAD_OF_CONTENT",
  "OPERATIONS",
  "FOUNDER",
  "CEO",
  "COO",
  "HR",
]);

export function isManagerRole(systemRole?: string | null): boolean {
  if (!systemRole) return false;
  const normalized = String(systemRole).trim().toUpperCase().replace(/[\s-]+/g, "_");
  return MANAGER_ROLES.has(normalized);
}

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

export type UserRole = "ADMIN" | "EMPLOYEE";

export type Permission =
  | "users.manage"
  | "users.view"
  | "settings.view"
  | "settings.update"
  | "leave.approve"
  | "leave.apply"
  | "leave.view"
  | "attendance.view"
  | "attendance.manage"
  | "time.log"
  | "time.view"
  | "meetings.create"
  | "meetings.edit"
  | "meetings.delete"
  | "meetings.view"
  | "attachments.upload"
  | "attachments.view"
  | "projects.create"
  | "projects.edit"
  | "projects.delete"
  | "projects.view"
  | "tasks.create"
  | "tasks.edit"
  | "tasks.delete"
  | "tasks.view"
  | "content.create"
  | "content.edit"
  | "content.delete"
  | "content.view"
  | "invoices.create"
  | "invoices.edit"
  | "invoices.delete"
  | "invoices.view"
  | "quotations.create"
  | "quotations.edit"
  | "quotations.delete"
  | "quotations.view"
  | "proposals.create"
  | "proposals.edit"
  | "proposals.delete"
  | "proposals.view"
  | "purchase_orders.create"
  | "purchase_orders.edit"
  | "purchase_orders.delete"
  | "purchase_orders.view"
  | "sales.create"
  | "sales.edit"
  | "sales.delete"
  | "sales.view"
  | "clients.create"
  | "clients.edit"
  | "clients.delete"
  | "clients.view"
  | "reports.view"
  | "expenses.view"
  | "expenses.manage"
  | "approvals.view"
  | "approvals.approve"
  | "approvals.reject"
  | "approvals.manage"
  | "ideation.view"
  | "ideation.create"
  | "ideation.edit"
  | "ideation.approve"
  | "publishing.view"
  | "publishing.publish"
  | "publishing.manage";

export const ROLE_PERMISSIONS: Record<UserRole, Permission[]> = {
  ADMIN: [
    "users.manage",
    "users.view",
    "settings.view",
    "settings.update",
    "leave.approve",
    "leave.apply",
    "leave.view",
    "attendance.view",
    "attendance.manage",
    "time.log",
    "time.view",
    "meetings.create",
    "meetings.edit",
    "meetings.delete",
    "meetings.view",
    "attachments.upload",
    "attachments.view",
    "projects.create",
    "projects.edit",
    "projects.delete",
    "projects.view",
    "tasks.create",
    "tasks.edit",
    "tasks.delete",
    "tasks.view",
    "content.create",
    "content.edit",
    "content.delete",
    "content.view",
    "invoices.create",
    "invoices.edit",
    "invoices.delete",
    "invoices.view",
    "quotations.create",
    "quotations.edit",
    "quotations.delete",
    "quotations.view",
    "proposals.create",
    "proposals.edit",
    "proposals.delete",
    "proposals.view",
    "purchase_orders.create",
    "purchase_orders.edit",
    "purchase_orders.delete",
    "purchase_orders.view",
    "sales.create",
    "sales.edit",
    "sales.delete",
    "sales.view",
    "clients.create",
    "clients.edit",
    "clients.delete",
    "clients.view",
    "expenses.view",
    "expenses.manage",
    "reports.view",
  ],
  EMPLOYEE: [
    "leave.apply",
    "leave.view",
    "attendance.view",
    "time.log",
    "time.view",
    "users.view",
    "attachments.upload",
    "attachments.view",
    "projects.view",
    "projects.edit",
    "tasks.view",
    "tasks.edit",
    "content.view",
    "invoices.view",
    "quotations.view",
    "proposals.view",
    "sales.view",
    "clients.view",
    "reports.view",
  ],
};

export const requireAuth = asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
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
  return next();
});

const MANAGER_DEFAULT_PERMISSIONS: Permission[] = [
  "projects.create",
  "projects.edit",
  "projects.view",
  "projects.delete",
  "tasks.create",
  "tasks.edit",
  "tasks.view",
  "tasks.delete",
  "content.create",
  "content.edit",
  "content.view",
  "clients.create",
  "clients.edit",
  "clients.view",
  "meetings.create",
  "meetings.edit",
  "meetings.view",
  "time.view",
  "time.log",
  "attendance.view",
  "reports.view",
  "attachments.view",
  "attachments.upload",
  "users.view",
];

function authorizePermissions(
  requiredPermissions: Permission[],
  forbiddenMessage: string,
) {
  return asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
    const userId = (req as any).userId;
    if (!userId) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    const [user] = await db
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
      .where(eq(usersTable.id, userId));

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
    const role: UserRole = isSuperAdmin || isManager || canManageTaskWorkspace(user.systemRole, configuredModulesList, user.role)
      ? "ADMIN"
      : "EMPLOYEE";
    const basePermissions: string[] = isSuperAdmin
      ? [...ROLE_PERMISSIONS.ADMIN]
      : getModulePermissions(user.allowedModules, { includeManage: isManager });

    const effectivePermissions = new Set<string>(basePermissions);
    if (isManager) {
      for (const p of MANAGER_DEFAULT_PERMISSIONS) {
        effectivePermissions.add(p);
      }
      effectivePermissions.add("approvals.view");
      effectivePermissions.add("approvals.approve");
      effectivePermissions.add("approvals.reject");
    }

    // Merge normalized DB RBAC permissions (multi-role + user overrides)
    if (!isSuperAdmin) {
      try {
        const rbac = await resolveUserRbacPermissions(userId);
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
    } else {
      // SUPER_ADMIN always holds all approval/ideation/publishing permissions
      for (const extra of [
        "approvals.view", "approvals.approve", "approvals.reject", "approvals.manage",
        "ideation.view", "ideation.create", "ideation.edit", "ideation.approve",
        "publishing.view", "publishing.publish", "publishing.manage",
      ]) {
        effectivePermissions.add(extra);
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
  });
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

export function requireRole(allowedRole: UserRole) {
  return asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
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
  });
}
