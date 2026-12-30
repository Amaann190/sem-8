import type { Request } from "express";
import { db } from "@workspace/db";
import { permissionsTable, rolePermissionsTable, rolesTable, userRolesTable, usersTable } from "@workspace/db/schema";
import { and, eq, inArray } from "drizzle-orm";
import { MODULE_PERMISSIONS, normalizePermissionKey } from "@workspace/permissions";
import { canManageEnabledSection } from "../middleware/auth";
import { createError } from "../middleware/errorHandler";
import { resolveUserRbacPermissions } from "../services/rbacService";
import { buildAccessProfile, isSuperAdminRow, type AccessProfile } from "./accessProfile";
import { canViewAllClients } from "./clientAccess";
import { canApproveOvertime } from "./overtimeAccess";
import { isRootUser } from "./userGuards";

// Nobody can give out, or take over, access they do not have themselves (docs/decisions.md, Record 38).
// Call these after requirePermission(...): they read what that middleware puts on the request.

const callerIsRoot = (req: Request): boolean => isRootUser({ systemRole: req.userSystemRole, role: req.userRoleText });

/** Only the Super Admin hands these out, also when the caller holds them. */
const ROOT_ONLY_PERMISSIONS: ReadonlySet<string> = new Set(["settings.update", "payroll.manage", "users.manage"]);

export async function permissionCodes(ids: string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const rows = await db.select({ code: permissionsTable.code }).from(permissionsTable).where(inArray(permissionsTable.id, ids));
  return rows.map((r) => normalizePermissionKey(r.code));
}

/** Anyone but a Super Admin may only pass on what they hold themselves, and never a root-only permission. */
export function assertMayGrant(req: Request, codes: string[]): void {
  const held = req.userPermissions ?? new Set<string>();
  const refused = [...new Set(codes.filter((code) => ROOT_ONLY_PERMISSIONS.has(code) || !held.has(code)))];
  if (refused.length > 0) {
    throw createError(`Forbidden: Only a Super Admin can grant ${refused.join(", ")}`, 403);
  }
}

/**
 * A system role brings the permissions of the RBAC role with the same name (services/userService.ts adds it), so giving
 * the role is granting them. A role that the account in `userId` already has as an RBAC role adds nothing.
 */
export async function assertMayGiveRole(req: Request, roleName: string, userId?: string): Promise<void> {
  if (callerIsRoot(req)) return;
  const rows = await db
    .select({ roleId: rolesTable.id, code: permissionsTable.code })
    .from(rolesTable)
    .innerJoin(rolePermissionsTable, eq(rolePermissionsTable.roleId, rolesTable.id))
    .innerJoin(permissionsTable, eq(rolePermissionsTable.permissionId, permissionsTable.id))
    .where(eq(rolesTable.name, roleName));
  if (rows.length === 0) return;
  if (userId) {
    const [has] = await db
      .select({ id: userRolesTable.roleId })
      .from(userRolesTable)
      .where(and(eq(userRolesTable.userId, userId), eq(userRolesTable.roleId, rows[0].roleId)));
    if (has) return;
  }
  assertMayGrant(req, rows.map((r) => normalizePermissionKey(r.code)));
}

/** Some rights come from a module switch and have no permission key, so the sections are compared too. */
const SECTIONS = Object.keys(MODULE_PERMISSIONS);

function reachesBeyond(caller: AccessProfile, target: AccessProfile): boolean {
  if ([...target.userPermissions].some((p) => !caller.userPermissions.has(p))) return true;
  const rules: Array<(who: AccessProfile) => boolean> = [
    canViewAllClients,
    (who) => canApproveOvertime(who as unknown as Request),
    ...SECTIONS.map((section) => (who: AccessProfile) => canManageEnabledSection(who.userSystemRole, section, who.userConfiguredModules)),
  ];
  return rules.some((allows) => allows(target) && !allows(caller));
}

/**
 * Refuses when the account may do something that the caller may not. Whoever sets the password of an account, or moves
 * its sign-in address, can use it. `action` completes "Only a Super Admin can ...".
 */
export async function assertWithinCallerAccess(req: Request, userId: string, action: string): Promise<void> {
  if (callerIsRoot(req)) return;
  const [user] = await db
    .select({
      systemRole: usersTable.systemRole,
      role: usersTable.role,
      allowedModules: usersTable.allowedModules,
      isDelegatedAdmin: usersTable.isDelegatedAdmin,
      portalMode: usersTable.portalMode,
      viewAllClients: usersTable.viewAllClients,
    })
    .from(usersTable)
    .where(eq(usersTable.id, userId));
  if (!user) throw createError("User not found", 404);
  // An error while reading the roles reaches the caller, so a change is never allowed on half the facts.
  const target = buildAccessProfile(user, isSuperAdminRow(user) ? null : await resolveUserRbacPermissions(userId));
  if (reachesBeyond(req as unknown as AccessProfile, target)) {
    throw createError(`Forbidden: This person has access that you do not have. Only a Super Admin can ${action}.`, 403);
  }
}
