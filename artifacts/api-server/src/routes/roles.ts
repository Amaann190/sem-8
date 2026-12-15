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
import { asc, eq, isNull } from "drizzle-orm";
import { asyncHandler } from "../lib/asyncHandler";
import { createError } from "../middleware/errorHandler";
import { requirePermission } from "../middleware/auth";
import { isValidUUID } from "../lib/validation";
import {
  ensureRbacSeeded,
  bumpRoleUsersTokenVersion,
  bumpUserTokenVersion,
  recordPermissionAudit,
} from "../services/rbacService";

const router = Router();

router.get("/", requirePermission("users.view"), asyncHandler(async (_req, res) => {
  const roles = await db
    .select({ id: rolesTable.id, name: rolesTable.name, description: rolesTable.description })
    .from(rolesTable)
    .where(isNull(rolesTable.deletedAt))
    .orderBy(asc(rolesTable.name));
  return res.json(roles);
}));

router.post("/", requirePermission("users.manage"), asyncHandler(async (req, res) => {
  const rawName = typeof req.body?.name === "string" ? req.body.name.trim() : "";
  const name = rawName.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  if (name.length < 2) throw createError("Role name must contain at least two letters or numbers", 400);
  if (["SUPER_ADMIN", "ADMIN", "MANAGER"].includes(name)) {
    throw createError("That role already exists", 409);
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
  return res.json({ roles, permissions, rolePermissions });
}));

// PUT /api/roles/:id/permissions — Replace role permissions & scopes atomically + revoke active sessions
router.put("/:id/permissions", requirePermission("users.manage"), asyncHandler(async (req, res) => {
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

  await db.transaction(async (tx) => {
    await tx.delete(rolePermissionsTable).where(eq(rolePermissionsTable.roleId, roleId));
    if (entries.length > 0) {
      await tx.insert(rolePermissionsTable).values(
        entries.map((e) => ({
          roleId,
          permissionId: e.permissionId,
          scope: e.scope || "ORG",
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
    details: { roleId, permissionCount: entries.length },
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
router.put("/users/:userId", requirePermission("users.manage"), asyncHandler(async (req, res) => {
  const targetUserId = req.params.userId as string;
  if (!isValidUUID(targetUserId)) throw createError("Invalid user ID format", 400);

  const actorId = (req as any).userId;
  if (targetUserId === actorId) {
    throw createError("Forbidden: Users cannot modify their own roles or grant themselves permissions", 403);
  }

  const roleIds: string[] = Array.isArray(req.body?.roleIds) ? req.body.roleIds : [];
  const overrides: Array<{ permissionId: string; scope?: string; effect?: "ALLOW" | "DENY" }> =
    Array.isArray(req.body?.overrides) ? req.body.overrides : [];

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
          scope: ov.scope || "ORG",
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
    details: { roleIds, overridesCount: overrides.length },
  });

  return res.json({ success: true, userId: targetUserId, roleIds, overridesCount: overrides.length });
}));

export default router;