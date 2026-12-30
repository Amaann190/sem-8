import { Router } from "express";
import { db } from "@workspace/db";
import {
  rolesTable,
  permissionsTable,
  rolePermissionsTable,
  userRolesTable,
  userPermissionOverridesTable,
  auditLogsTable,
  usersTable,
} from "@workspace/db/schema";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { asyncHandler } from "../lib/asyncHandler";
import { createError } from "../middleware/errorHandler";
import { requirePermission } from "../middleware/auth";
import { isValidUUID } from "../lib/validation";
import { isRootUser, isElevatedRoleName, isProtectedAccount } from "../lib/userGuards";
import { PERMISSION_KEYS, RBAC_ACTIONS, RBAC_MODULES, normalizePermissionKey } from "@workspace/permissions";
import {
  ensureRbacSeeded,
  bumpRoleUsersTokenVersion,
  bumpUserTokenVersion,
  recordPermissionAudit,
} from "../services/rbacService";
import { validateBody } from "../middleware/validate";
import { CreateRoleBody, SetRolePermissionsBody, SetUserRolesBody } from "@workspace/api-zod";

const router = Router();

const VALID_SCOPES = ["OWN", "ASSIGNED", "TEAM", "DEPARTMENT", "PROJECT", "ORG"] as const;

function assertValidScope(scope: unknown): string {
  if (scope === undefined || scope === null || scope === "") return "ORG";
  if (typeof scope !== "string" || !(VALID_SCOPES as readonly string[]).includes(scope)) {
    throw createError(`Invalid scope. Allowed: ${VALID_SCOPES.join(", ")}`, 400, undefined, "scope");
  }
  return scope;
}

async function assertPermissionIdsExist(ids: string[]): Promise<void> {
  const unique = [...new Set(ids)];
  if (unique.some((id) => !isValidUUID(id))) throw createError("Invalid permission ID format", 400);
  if (unique.length === 0) return;
  const found = await db.select({ id: permissionsTable.id }).from(permissionsTable).where(inArray(permissionsTable.id, unique));
  if (found.length !== unique.length) throw createError("One or more permissions do not exist", 400);
}

// Only the Super Admin hands these out.
const ROOT_ONLY_PERMISSIONS = new Set(["settings.update", "payroll.manage", "users.manage"]);

async function permissionCodes(ids: string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const rows = await db.select({ code: permissionsTable.code }).from(permissionsTable).where(inArray(permissionsTable.id, ids));
  return rows.map((r) => normalizePermissionKey(r.code));
}

/** A delegated admin may only pass on what they hold themselves, and never a root-only permission. */
function assertMayGrant(req: any, codes: string[]): void {
  const held: Set<string> = req.userPermissions ?? new Set();
  const refused = [...new Set(codes.filter((code) => ROOT_ONLY_PERMISSIONS.has(code) || !held.has(code)))];
  if (refused.length > 0) {
    throw createError(`Forbidden: Only a Super Admin can grant ${refused.join(", ")}`, 403);
  }
}

router.get("/", requirePermission("users.view"), asyncHandler(async (_req, res) => {
  const roles = await db
    .select({ id: rolesTable.id, name: rolesTable.name, description: rolesTable.description })
    .from(rolesTable)
    .where(isNull(rolesTable.deletedAt))
    .orderBy(asc(rolesTable.name));
  return res.json(roles);
}));

router.post("/", requirePermission("users.manage"), validateBody(CreateRoleBody), asyncHandler(async (req, res) => {
  const rawName = typeof req.body?.name === "string" ? req.body.name.trim() : "";
  const name = rawName.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  if (name.length < 2) throw createError("Role name must contain at least two letters or numbers", 400);
  if (["SUPER_ADMIN", "ADMIN", "MANAGER"].includes(name)) {
    throw createError("That role already exists", 409);
  }
  if ((req as any).userSystemRole !== "SUPER_ADMIN" && isElevatedRoleName(name)) {
    throw createError("Forbidden: Only a Super Admin can create a manager-level role", 403);
  }

  const [role] = await db
    .insert(rolesTable)
    .values({
      name,
      description: typeof req.body?.description === "string" ? req.body.description.trim().slice(0, 240) : null,
      createdBy: (req as any).userId,
    })
    .onConflictDoNothing()
    .returning({ id: rolesTable.id, name: rolesTable.name, description: rolesTable.description });
  if (!role) throw createError("A role with that name already exists", 409);
  const [adminUser] = await db
    .select({ name: usersTable.name })
    .from(usersTable)
    .where(eq(usersTable.id, (req as any).userId));
  await db.insert(auditLogsTable).values({
    adminUserId: (req as any).userId,
    adminUserName: adminUser?.name || "Administrator",
    // audit_logs targets users today; retain the required target id while
    // identifying the newly-created role in the target name and details.
    targetUserId: (req as any).userId,
    targetUserName: `Role: ${role.name}`,
    action: "ROLE_CREATED",
    permissionsAdded: [],
    permissionsRemoved: [],
    reason: "Custom role created",
    details: JSON.stringify({ roleId: role.id, roleName: role.name, description: role.description }),
  });
  return res.status(201).json(role);
}));

// GET /api/roles/matrix — Owner-editable RBAC matrix (roles, permissions, assignments)
router.get("/matrix", requirePermission("users.view"), asyncHandler(async (_req, res) => {
  await ensureRbacSeeded();
  const [roles, permissions, rolePermissions] = await Promise.all([
    db.select().from(rolesTable).where(isNull(rolesTable.deletedAt)).orderBy(asc(rolesTable.name)),
    db.select().from(permissionsTable).where(isNull(permissionsTable.deletedAt)).orderBy(asc(permissionsTable.module), asc(permissionsTable.action)),
    db.select().from(rolePermissionsTable),
  ]);
  // `registry` lists every permission the server checks, so the UI can show them all (the matrix used to
  // miss meetings, time, attachments, proposals, sales, expenses and payroll).
  return res.json({
    roles,
    permissions,
    rolePermissions,
    registry: { modules: RBAC_MODULES, actions: RBAC_ACTIONS, permissions: PERMISSION_KEYS },
  });
}));

// PUT /api/roles/:id/permissions — Replace role permissions & scopes atomically + revoke active sessions
router.put("/:id/permissions", requirePermission("users.manage"), validateBody(SetRolePermissionsBody), asyncHandler(async (req, res) => {
  const roleId = req.params.id as string;
  if (!isValidUUID(roleId)) throw createError("Invalid role ID format", 400);

  const actorId = (req as any).userId;
  const actorRole = (req as any).userSystemRole || (req as any).userRole;
  if (actorRole !== "SUPER_ADMIN" && !(req as any).userIsDelegatedAdmin) {
    throw createError("Forbidden: Only Owner / Super Admin can edit the role permission matrix", 403);
  }

  const entries: Array<{ permissionId: string; scope?: string }> = Array.isArray(req.body?.permissions)
    ? req.body.permissions
    : [];
  const [roleExists] = await db.select({ id: rolesTable.id, name: rolesTable.name }).from(rolesTable).where(and(eq(rolesTable.id, roleId), isNull(rolesTable.deletedAt)));
  if (!roleExists) throw createError("Role not found", 404);
  if (actorRole !== "SUPER_ADMIN" && isElevatedRoleName(roleExists.name)) {
    throw createError("Forbidden: Only a Super Admin can change the permissions of a manager-level role", 403);
  }
  for (const e of entries) assertValidScope(e?.scope);
  await assertPermissionIdsExist(entries.map((e) => e?.permissionId));
  if (actorRole !== "SUPER_ADMIN") {
    const current = await db.select({ id: rolePermissionsTable.permissionId }).from(rolePermissionsTable).where(eq(rolePermissionsTable.roleId, roleId));
    const already = new Set(current.map((r) => r.id));
    assertMayGrant(req, await permissionCodes(entries.map((e) => e.permissionId).filter((id) => !already.has(id))));
  }
  const codes = await permissionCodes(entries.map((e) => e.permissionId));

  await db.transaction(async (tx) => {
    await tx.delete(rolePermissionsTable).where(eq(rolePermissionsTable.roleId, roleId));
    if (entries.length > 0) {
      await tx.insert(rolePermissionsTable).values(
        entries.map((e) => ({
          roleId,
          permissionId: e.permissionId,
          scope: assertValidScope(e.scope),
          createdBy: actorId,
        })),
      );
    }
  });

  await bumpRoleUsersTokenVersion(roleId);
  await recordPermissionAudit({
    actorId,
    targetId: roleId,
    targetName: `Role:${roleId}`,
    action: "ROLE_PERMISSIONS_UPDATED",
    reason: "Permission matrix updated",
    details: { roleId, permissionCount: entries.length, permissions: codes },
  });

  return res.json({ success: true, roleId, permissionCount: entries.length });
}));

// GET /api/roles/users/:userId — Fetch user's assigned RBAC roles & permission overrides
router.get("/users/:userId", requirePermission("users.view"), asyncHandler(async (req, res) => {
  const targetUserId = req.params.userId as string;
  if (!isValidUUID(targetUserId)) throw createError("Invalid user ID format", 400);

  const [roles, overrides] = await Promise.all([
    db.select().from(userRolesTable).where(eq(userRolesTable.userId, targetUserId)),
    db.select().from(userPermissionOverridesTable).where(eq(userPermissionOverridesTable.userId, targetUserId)),
  ]);
  return res.json({ roleIds: roles.map((r) => r.roleId), overrides });
}));

// PUT /api/roles/users/:userId — Assign multi-roles & permission overrides (prevents self-escalation)
router.put("/users/:userId", requirePermission("users.manage"), validateBody(SetUserRolesBody), asyncHandler(async (req, res) => {
  const targetUserId = req.params.userId as string;
  if (!isValidUUID(targetUserId)) throw createError("Invalid user ID format", 400);

  const actorId = (req as any).userId;
  if (targetUserId === actorId) {
    throw createError("Forbidden: Users cannot modify their own roles or grant themselves permissions", 403);
  }

  // Same rule as the permission matrix: only a Super Admin or delegated admin may assign
  // roles/overrides, and only a Super Admin may touch a Super Admin account.
  const actorIsRoot = (req as any).userSystemRole === "SUPER_ADMIN";
  if (!actorIsRoot && !(req as any).userIsDelegatedAdmin) {
    throw createError("Forbidden: Only Owner / Super Admin can assign roles and permission overrides", 403);
  }
  const [targetUser] = await db
    .select({ id: usersTable.id, systemRole: usersTable.systemRole, role: usersTable.role, isDelegatedAdmin: usersTable.isDelegatedAdmin })
    .from(usersTable)
    .where(and(eq(usersTable.id, targetUserId), isNull(usersTable.deletedAt)));
  if (!targetUser) throw createError("User not found", 404);
  if (isRootUser(targetUser) && !actorIsRoot) {
    throw createError("Forbidden: Only a Super Admin can modify a Super Admin account", 403);
  }
  if (!actorIsRoot && isProtectedAccount(targetUser)) {
    throw createError("Forbidden: Only a Super Admin can change the access of an administrator account", 403);
  }

  const roleIds: string[] = Array.isArray(req.body?.roleIds) ? req.body.roleIds : [];
  const overrides: Array<{ permissionId: string; scope?: string; effect?: "ALLOW" | "DENY" }> =
    Array.isArray(req.body?.overrides) ? req.body.overrides : [];

  const uniqueRoleIds = [...new Set(roleIds)];
  if (uniqueRoleIds.some((id) => !isValidUUID(id))) throw createError("Invalid role ID format", 400);
  if (uniqueRoleIds.length > 0) {
    const foundRoles = await db
      .select({ id: rolesTable.id, name: rolesTable.name })
      .from(rolesTable)
      .where(and(inArray(rolesTable.id, uniqueRoleIds), isNull(rolesTable.deletedAt)));
    if (foundRoles.length !== uniqueRoleIds.length) throw createError("One or more roles do not exist", 400);
    if (!actorIsRoot) {
      // A delegated admin may keep roles a user already has, but may not newly grant a
      // manager-level role (OWNER, ADMINISTRATOR, *_MANAGER, DIRECTOR, ...).
      const current = await db.select({ roleId: userRolesTable.roleId }).from(userRolesTable).where(eq(userRolesTable.userId, targetUserId));
      const already = new Set(current.map((r) => r.roleId));
      if (foundRoles.some((r) => !already.has(r.id) && isElevatedRoleName(r.name))) {
        throw createError("Forbidden: Only a Super Admin can assign a manager-level role", 403);
      }
      const added = uniqueRoleIds.filter((id) => !already.has(id));
      if (added.length > 0) {
        const rows = await db.select({ id: rolePermissionsTable.permissionId }).from(rolePermissionsTable).where(inArray(rolePermissionsTable.roleId, added));
        assertMayGrant(req, await permissionCodes(rows.map((r) => r.id)));
      }
    }
  }
  for (const ov of overrides) assertValidScope(ov?.scope);
  await assertPermissionIdsExist(overrides.map((ov) => ov?.permissionId));
  const allowIds = overrides.filter((ov) => ov.effect !== "DENY").map((ov) => ov.permissionId);
  if (!actorIsRoot) {
    const current = await db
      .select({ id: userPermissionOverridesTable.permissionId, effect: userPermissionOverridesTable.effect })
      .from(userPermissionOverridesTable)
      .where(eq(userPermissionOverridesTable.userId, targetUserId));
    const already = new Set(current.filter((o) => o.effect !== "DENY").map((o) => o.id));
    assertMayGrant(req, await permissionCodes(allowIds.filter((id) => !already.has(id))));
  }
  const allowed = await permissionCodes(allowIds);

  await db.transaction(async (tx) => {
    await tx.delete(userRolesTable).where(eq(userRolesTable.userId, targetUserId));
    if (roleIds.length > 0) {
      await tx.insert(userRolesTable).values(
        roleIds.map((roleId) => ({ userId: targetUserId, roleId, createdBy: actorId })),
      );
    }

    await tx.delete(userPermissionOverridesTable).where(eq(userPermissionOverridesTable.userId, targetUserId));
    if (overrides.length > 0) {
      await tx.insert(userPermissionOverridesTable).values(
        overrides.map((ov) => ({
          userId: targetUserId,
          permissionId: ov.permissionId,
          scope: assertValidScope(ov.scope),
          effect: ov.effect === "DENY" ? "DENY" : "ALLOW",
          createdBy: actorId,
        })),
      );
    }
  });

  await bumpUserTokenVersion(targetUserId);
  await recordPermissionAudit({
    actorId,
    targetId: targetUserId,
    action: "USER_RBAC_UPDATED",
    reason: "User roles / permission overrides updated",
    details: { roleIds, overridesCount: overrides.length, allowedPermissions: allowed },
  });

  return res.json({ success: true, userId: targetUserId, roleIds, overridesCount: overrides.length });
}));

export default router;