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
import { unionAll } from "drizzle-orm/pg-core";
import {
  PERMISSION_KEYS,
  RBAC_ACTIONS,
  RBAC_LEGACY_MATRIX_MODULES,
  RBAC_MODULES,
  normalizePermissionKey,
  permissionResource,
} from "@workspace/permissions";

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

// The matrix vocabulary (modules, actions, permission keys) is defined once in @workspace/permissions.
export { RBAC_MODULES, RBAC_ACTIONS };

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

    // Seed permissions idempotently: the original resource x action matrix, plus every registry key
    // (meetings, time, attachments, proposals, sales, expenses, payroll... were missing from the matrix before).
    const codes = new Map<string, { module: string; action: string }>();
    for (const mod of RBAC_LEGACY_MATRIX_MODULES) {
      for (const act of RBAC_ACTIONS) codes.set(`${mod}.${act}`, { module: mod, action: act });
    }
    for (const key of PERMISSION_KEYS) {
      codes.set(key, { module: permissionResource(key), action: key.slice(key.indexOf(".") + 1) });
    }
    for (const [code, { module: mod, action: act }] of codes) {
      await db
        .insert(permissionsTable)
        .values({
          code,
          name: `${mod.replace(/_/g, " ")} — ${act}`,
          module: mod,
          action: act,
          description: `Allow ${act} on ${mod}`,
        })
        .onConflictDoNothing({ target: permissionsTable.code });
    }
    seeded = true;
  } catch {
    // Non-fatal if DB isn't ready during early import; next call retries
  }
}

/**
 * The user's roles, the permissions of those roles and the personal overrides, read in one query.
 * Not cached (decision B-33), and errors must reach the caller: the permission middleware then answers 503.
 */
export async function resolveUserRbacPermissions(userId: string): Promise<{
  roleNames: string[];
  granted: Set<string>;
  denied: Set<string>;
  scopes: Record<string, PermissionScope>;
}> {
  // One row per role permission. The left joins keep a role without permissions, as one row with a null code.
  const roleRows = db
    .select({
      source: sql<string>`'role'::text`.as("source"),
      roleId: sql<string | null>`${userRolesTable.roleId}`.as("role_id"),
      roleName: sql<string | null>`${rolesTable.name}`.as("role_name"),
      code: sql<string | null>`${permissionsTable.code}`.as("code"),
      scope: sql<string | null>`${rolePermissionsTable.scope}`.as("scope"),
      effect: sql<string | null>`null::text`.as("effect"),
    })
    .from(userRolesTable)
    .innerJoin(rolesTable, eq(userRolesTable.roleId, rolesTable.id))
    .leftJoin(rolePermissionsTable, eq(rolePermissionsTable.roleId, rolesTable.id))
    .leftJoin(permissionsTable, eq(rolePermissionsTable.permissionId, permissionsTable.id))
    .where(eq(userRolesTable.userId, userId));

  const overrideRows = db
    .select({
      source: sql<string>`'override'::text`.as("source"),
      roleId: sql<string | null>`null::text`.as("role_id"),
      roleName: sql<string | null>`null::text`.as("role_name"),
      code: sql<string | null>`${permissionsTable.code}`.as("code"),
      scope: sql<string | null>`${userPermissionOverridesTable.scope}`.as("scope"),
      effect: sql<string | null>`${userPermissionOverridesTable.effect}`.as("effect"),
    })
    .from(userPermissionOverridesTable)
    .innerJoin(permissionsTable, eq(userPermissionOverridesTable.permissionId, permissionsTable.id))
    .where(eq(userPermissionOverridesTable.userId, userId));

  // The order only settles which scope is kept when two roles give one permission different scopes.
  const rows = await unionAll(roleRows, overrideRows).orderBy(sql`role_id`, sql`code`);

  const roleNames = new Map<string, string>();
  const granted = new Set<string>();
  const denied = new Set<string>();
  const scopes: Record<string, PermissionScope> = {};

  for (const row of rows) {
    if (row.source !== "role") continue;
    if (row.roleId !== null && row.roleName !== null) roleNames.set(row.roleId, row.roleName);
    if (row.code === null) continue;
    // Stored codes may use an old spelling ("leaves.approve"); the registry maps them to the canonical key.
    const code = normalizePermissionKey(row.code);
    granted.add(code);
    scopes[code] = (row.scope as PermissionScope) || "ORG";
  }

  // Overrides come second, whatever order the rows arrived in: a DENY must also remove what a role grants.
  for (const row of rows) {
    if (row.source !== "override" || row.code === null) continue;
    const code = normalizePermissionKey(row.code);
    if (row.effect === "DENY") {
      denied.add(code);
      granted.delete(code);
    } else {
      granted.add(code);
      scopes[code] = (row.scope as PermissionScope) || "ORG";
    }
  }

  return {
    roleNames: [...roleNames.values()],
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
