import { db } from "@workspace/db";
import {
  rolesTable,
  permissionsTable,
  rolePermissionsTable,
  userRolesTable,
  userPermissionOverridesTable,
  usersTable,
  auditLogsTable,
} from "@workspace/db/schema";
import { eq, inArray, sql } from "drizzle-orm";

export type PermissionScope = "OWN" | "ASSIGNED" | "TEAM" | "DEPARTMENT" | "PROJECT" | "ORG";

export const STANDARD_ROLES = [
  { name: "OWNER", description: "Owner / Super Admin with full organizational authority", isSystem: true },
  { name: "ADMINISTRATOR", description: "System Administrator", isSystem: true },
  { name: "OPERATIONS_MANAGER", description: "Operations Manager overseeing delivery & capacity", isSystem: true },
  { name: "HR_MANAGER", description: "HR Manager overseeing attendance, leaves & payroll", isSystem: true },
  { name: "ACCOUNT_MANAGER", description: "Account Manager owning client relationships & commitments", isSystem: true },
  { name: "DEPARTMENT_HEAD", description: "Department Head managing department team & approvals", isSystem: true },
  { name: "PROJECT_MANAGER", description: "Project Manager managing timelines, tasks & milestones", isSystem: true },
  { name: "CONTENT_STRATEGIST", description: "Content Strategist planning monthly calendars & pillars", isSystem: true },
  { name: "IDEATION_SPECIALIST", description: "Ideation Specialist creating ideas and reference packs", isSystem: true },
  { name: "COPYWRITER", description: "Copywriter preparing scripts, captions & hooks", isSystem: true },
  { name: "GRAPHIC_DESIGNER", description: "Graphic Designer creating static posts, carousels & thumbnails", isSystem: true },
  { name: "VIDEO_EDITOR", description: "Video Editor editing reels & video deliverables", isSystem: true },
  { name: "CREATIVE_DIRECTOR", description: "Creative Director reviewing & approving creative direction", isSystem: true },
  { name: "QUALITY_REVIEWER", description: "Quality Reviewer checking brand guidelines & QC checklists", isSystem: true },
  { name: "SOCIAL_MEDIA_MANAGER", description: "Social Media Manager coordinating schedules & channels", isSystem: true },
  { name: "PUBLISHER", description: "Publisher / Upload Executive uploading final assets & live URLs", isSystem: true },
  { name: "CLIENT_APPROVER", description: "External Client Approver reviewing client-ready deliverables", isSystem: true },
  { name: "FREELANCER", description: "External Freelancer with assigned-only scope", isSystem: true },
  { name: "EMPLOYEE", description: "Standard Agency Employee", isSystem: true },
] as const;

export const RBAC_MODULES = [
  "ideation",
  "content",
  "tasks",
  "projects",
  "clients",
  "approvals",
  "publishing",
  "reports",
  "invoices",
  "quotations",
  "purchase_orders",
  "attendance",
  "leave",
  "users",
  "settings",
] as const;

export const RBAC_ACTIONS = [
  "view",
  "create",
  "edit",
  "delete",
  "assign",
  "review",
  "approve",
  "reject",
  "publish",
  "export",
  "manage",
  "configure",
] as const;

let seeded = false;

export async function ensureRbacSeeded(): Promise<void> {
  if (seeded) return;
  try {
    // Seed standard roles idempotently
    for (const r of STANDARD_ROLES) {
      await db
        .insert(rolesTable)
        .values({ name: r.name, description: r.description, isSystem: r.isSystem })
        .onConflictDoNothing({ target: rolesTable.name });
    }

    // Seed core module.action permissions idempotently
    const permValues = [];
    for (const mod of RBAC_MODULES) {
      for (const act of RBAC_ACTIONS) {
        permValues.push({
          code: `${mod}.${act}`,
          name: `${mod.replace(/_/g, " ")} — ${act}`,
          module: mod,
          action: act,
          description: `Allow ${act} on ${mod}`,
        });
      }
    }
    // Batch insert permissions
    for (const pv of permValues) {
      await db
        .insert(permissionsTable)
        .values(pv)
        .onConflictDoNothing({ target: permissionsTable.code });
    }
    seeded = true;
  } catch {
    // Non-fatal if DB isn't ready during early import; next call retries
  }
}

export async function resolveUserRbacPermissions(userId: string): Promise<{
  roleNames: string[];
  granted: Set<string>;
  denied: Set<string>;
  scopes: Record<string, PermissionScope>;
}> {
  const userRoles = await db
    .select({
      roleId: userRolesTable.roleId,
      roleName: rolesTable.name,
    })
    .from(userRolesTable)
    .innerJoin(rolesTable, eq(userRolesTable.roleId, rolesTable.id))
    .where(eq(userRolesTable.userId, userId));

  const roleIds = userRoles.map((r) => r.roleId);
  const granted = new Set<string>();
  const denied = new Set<string>();
  const scopes: Record<string, PermissionScope> = {};

  if (roleIds.length > 0) {
    const rolePerms = await db
      .select({
        code: permissionsTable.code,
        scope: rolePermissionsTable.scope,
      })
      .from(rolePermissionsTable)
      .innerJoin(permissionsTable, eq(rolePermissionsTable.permissionId, permissionsTable.id))
      .where(inArray(rolePermissionsTable.roleId, roleIds));

    for (const rp of rolePerms) {
      granted.add(rp.code);
      scopes[rp.code] = (rp.scope as PermissionScope) || "ORG";
    }
  }

  const overrides = await db
    .select({
      code: permissionsTable.code,
      scope: userPermissionOverridesTable.scope,
      effect: userPermissionOverridesTable.effect,
    })
    .from(userPermissionOverridesTable)
    .innerJoin(permissionsTable, eq(userPermissionOverridesTable.permissionId, permissionsTable.id))
    .where(eq(userPermissionOverridesTable.userId, userId));

  for (const ov of overrides) {
    if (ov.effect === "DENY") {
      denied.add(ov.code);
      granted.delete(ov.code);
    } else {
      granted.add(ov.code);
      scopes[ov.code] = (ov.scope as PermissionScope) || "ORG";
    }
  }

  return {
    roleNames: userRoles.map((r) => r.roleName),
    granted,
    denied,
    scopes,
  };
}

export async function bumpUserTokenVersion(userId: string): Promise<void> {
  await db
    .update(usersTable)
    .set({ tokenVersion: sql`${usersTable.tokenVersion} + 1`, updatedAt: new Date() })
    .where(eq(usersTable.id, userId));
}

export async function bumpRoleUsersTokenVersion(roleId: string): Promise<void> {
  const members = await db
    .select({ userId: userRolesTable.userId })
    .from(userRolesTable)
    .where(eq(userRolesTable.roleId, roleId));
  if (members.length > 0) {
    await db
      .update(usersTable)
      .set({ tokenVersion: sql`${usersTable.tokenVersion} + 1`, updatedAt: new Date() })
      .where(inArray(usersTable.id, members.map((m) => m.userId)));
  }
}

export async function recordPermissionAudit(params: {
  actorId: string;
  actorName?: string;
  targetId: string;
  targetName?: string;
  action: string;
  permissionsAdded?: string[];
  permissionsRemoved?: string[];
  reason?: string;
  details: Record<string, unknown>;
}): Promise<void> {
  try {
    await db.insert(auditLogsTable).values({
      adminUserId: params.actorId,
      adminUserName: params.actorName || "Administrator",
      targetUserId: params.targetId,
      targetUserName: params.targetName || params.targetId,
      action: params.action,
      permissionsAdded: params.permissionsAdded ?? [],
      permissionsRemoved: params.permissionsRemoved ?? [],
      reason: params.reason ?? null,
      details: JSON.stringify(params.details),
    });
  } catch {
    // Non-blocking audit log fallback
  }
}
