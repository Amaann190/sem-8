import { Router, type Request } from "express";
import { db } from "@workspace/db";
import { usersTable, auditLogsTable } from "@workspace/db/schema";
import { and, eq, desc, inArray, isNull, sql } from "drizzle-orm";
import { hash } from "bcryptjs";
import crypto from "node:crypto";
import { asyncHandler } from "../lib/asyncHandler";
import { createError } from "../middleware/errorHandler";
import { sanitizeAndValidate, isValidUUID } from "../lib/validation";
import { hasPermission, isManagerRole, requireAnyPermission, requirePermission, type Permission } from "../middleware/auth";
import { normalizeModuleKey, parseConfiguredModules } from "@workspace/permissions";
import { syncUserEmployeeAndRole } from "../services/userService";
import { parsePagination, setTotalCount, MAX_PAGE_SIZE } from "../lib/pagination";
import { isRootUser, countOtherActiveRoots, normalizeRoleName, ROLE_NAME_PATTERN, isElevatedRoleName, isProtectedAccount } from "../lib/userGuards";
import { assertMayGiveRole, assertWithinCallerAccess } from "../lib/accessLimits";
import { validateBody } from "../middleware/validate";
import { CreateUserBody, UpdateUserBody } from "@workspace/api-zod";
import { canManagePayroll } from "../lib/payrollAccess";
import { redactPayAudit, toPayDetails, writePayAudit } from "../lib/payDetails";

const router = Router();

function sanitizeUser(body: any, isUpdate = false) {
  const result = sanitizeAndValidate(body, {
    enums: {
      portalMode: ["MODE_1", "MODE_2"],
    },
  });
  for (const key of ["systemRole", "role"] as const) {
    if (result[key] !== undefined && result[key] !== null) {
      if (typeof result[key] !== "string") {
        throw createError("Role name must be a string", 400, undefined, key);
      }
      const normalizedRole = normalizeRoleName(result[key]);
      if (!ROLE_NAME_PATTERN.test(normalizedRole)) {
        throw createError("Role name must contain 2-64 letters, numbers, or underscores", 400, undefined, key);
      }
      result[key] = normalizedRole;
    }
  }
  return result;
}

const USER_SAFE_COLS = {
  id: usersTable.id,
  name: usersTable.name,
  email: usersTable.email,
  role: usersTable.role,
  systemRole: usersTable.systemRole,
  department: usersTable.department,
  isActive: usersTable.isActive,
  allowedModules: usersTable.allowedModules,
  isDelegatedAdmin: usersTable.isDelegatedAdmin,
  portalMode: usersTable.portalMode,
  viewAllClients: usersTable.viewAllClients,
};

function parseModules(row: any) {
  let mods: string[] = [];
  if (Array.isArray(row.allowedModules)) {
    mods = row.allowedModules as string[];
  } else if (typeof row.allowedModules === "string" && row.allowedModules) {
    try {
      mods = JSON.parse(row.allowedModules);
    } catch {
      mods = row.allowedModules.split(",").map((s: string) => s.trim()).filter(Boolean);
    }
  }
  return {
    ...row,
    allowedModules: mods,
    isDelegatedAdmin: Boolean(row.isDelegatedAdmin),
    portalMode: row.portalMode || "MODE_1",
    viewAllClients: Boolean(row.viewAllClients),
  };
}

type AuditRow = typeof auditLogsTable.$inferSelect;

/** Who sees other people's leave: the same rule as GET /leaves (routes/leaves.ts). */
function canSeeAllLeave(req: Request): boolean {
  const r = req as any;
  return hasPermission(req, "leave.view") &&
    (isManagerRole(r.userSystemRole) || Boolean(r.userIsDelegatedAdmin) || hasPermission(req, "leave.approve"));
}

/** Leave rows hold the leave type, dates and reason. Without leave rights only who, whom and what was done remain. */
const redactLeaveAudit = (row: AuditRow): AuditRow =>
  row.action.startsWith("LEAVE_") ? { ...row, reason: null, details: null } : row;

/** Some audit rows were stored with ids only. Their names are looked up here; removed accounts keep theirs. */
async function withAuditNames(rows: AuditRow[]): Promise<AuditRow[]> {
  const ids = new Set<string>();
  for (const row of rows) {
    if (!row.adminUserName) ids.add(row.adminUserId);
    if (!row.targetUserName) ids.add(row.targetUserId);
  }
  if (ids.size === 0) return rows;
  const people = await db.select({ id: usersTable.id, name: usersTable.name }).from(usersTable).where(inArray(usersTable.id, [...ids]));
  const names = new Map(people.map((p) => [p.id, p.name]));
  return rows.map((row) => ({
    ...row,
    adminUserName: row.adminUserName || names.get(row.adminUserId) || null,
    targetUserName: row.targetUserName || names.get(row.targetUserId) || null,
  }));
}

router.get("/audit-logs", requirePermission("users.view"), asyncHandler(async (req, res) => {
  // Newest first. Default page is 100 rows (as before), `limit` is capped at 500, `offset` pages further back,
  // and `X-Total-Count` carries the number of audit rows.
  const page = parsePagination(req, { defaultLimit: 100, maxLimit: MAX_PAGE_SIZE });
  const [logs, [{ total }]] = await Promise.all([
    db.select().from(auditLogsTable).orderBy(desc(auditLogsTable.createdAt), desc(auditLogsTable.id)).limit(page.limit).offset(page.offset),
    db.select({ total: sql<number>`count(*)::int` }).from(auditLogsTable),
  ]);
  setTotalCount(res, Number(total) || 0);
  // Two separate checks: a payroll manager does not automatically see leave, nor the other way round.
  let rows = await withAuditNames(logs);
  if (!canManagePayroll(req)) rows = rows.map(redactPayAudit);
  if (!canSeeAllLeave(req)) rows = rows.map(redactLeaveAudit);
  return res.json(rows);
}));

router.get("/", requirePermission("users.view"), asyncHandler(async (req, res) => {
  // Salary is included only for a Super Admin, the only one the Team form lets set it.
  const columns = (req as any).userSystemRole === "SUPER_ADMIN"
    ? { ...USER_SAFE_COLS, monthlySalary: usersTable.monthlySalary }
    : USER_SAFE_COLS;
  const rows = await db.select(columns).from(usersTable).where(isNull(usersTable.deletedAt));
  return res.json(rows.map(parseModules));
}));

// Active team members to pick from when assigning work. The full team list above needs users.view, which the Projects,
// Content and Ideation modules do not grant, so this returns only what an assignee picker shows. Someone who may correct
// attendance needs the same people for "Correct a Day", and gets ids and names without the role.
const ASSIGN_PERMISSIONS: Permission[] = ["projects.create", "projects.edit", "content.view", "ideation.view"];
router.get("/assignees", requireAnyPermission(...ASSIGN_PERMISSIONS, "attendance.manage"), asyncHandler(async (req, res) => {
  const names = { id: usersTable.id, name: usersTable.name };
  const canAssign = ASSIGN_PERMISSIONS.some((p) => hasPermission(req, p));
  const rows = await db
    .select(canAssign ? { ...names, systemRole: usersTable.systemRole } : names)
    .from(usersTable)
    .where(and(isNull(usersTable.deletedAt), eq(usersTable.isActive, true)))
    .orderBy(usersTable.name, usersTable.id);
  return res.json(rows);
}));

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD_LENGTH = 8;

function normalizeEmail(value: unknown): string {
  if (typeof value !== "string") throw createError("A valid email address is required", 400, undefined, "email");
  const email = value.trim().toLowerCase();
  if (!EMAIL_PATTERN.test(email) || email.length > 254) {
    throw createError("A valid email address is required", 400, undefined, "email");
  }
  return email;
}

router.post("/", requirePermission("users.manage"), validateBody(CreateUserBody), asyncHandler(async (req, res) => {
  const { name, email: rawEmail, password, systemRole, role, department, isActive, allowedModules, isDelegatedAdmin, portalMode, viewAllClients } = req.body || {};
  if (!name || !rawEmail) throw createError("Name and email are required", 400);
  if (typeof name !== "string") throw createError("Name must be a string", 400, undefined, "name");
  const email = normalizeEmail(rawEmail);
  if (password !== undefined && password !== null && password !== "") {
    if (typeof password !== "string" || password.length < MIN_PASSWORD_LENGTH) {
      throw createError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters`, 400, undefined, "password");
    }
  }

  const isRootAdmin = (req as any).userSystemRole === "SUPER_ADMIN";
  const sanitized = sanitizeUser({ systemRole: systemRole ?? role, department, isActive, portalMode }, false);
  if (!isRootAdmin && sanitized.systemRole === "SUPER_ADMIN") {
    throw createError("Only a Super Admin can create another Super Admin account", 403);
  }
  // A users.manage holder must not mint manager-class accounts (FOUNDER, CEO, DIRECTOR, ...).
  // Both aliases are checked, whichever one was sent.
  if (!isRootAdmin && [systemRole, role, sanitized.systemRole].some(isElevatedRoleName)) {
    throw createError("Only a Super Admin can create an account with a manager-level role", 403);
  }
  // Non-root callers never get an implicit manager-class role.
  const newRole: string = sanitized.systemRole || (isRootAdmin ? "ACCOUNT_MANAGER" : "TEAM_MEMBER");
  await assertMayGiveRole(req, newRole);

  const [existing] = await db
    .select({ id: usersTable.id })
    .from(usersTable)
    .where(eq(sql`lower(${usersTable.email})`, email));
  if (existing) throw createError("User with this email already exists", 409);

  const passwordHash = password ? await hash(password, 12) : null;

  const [row] = await db
    .insert(usersTable)
    .values({
      name,
      email,
      password: passwordHash,
      systemRole: newRole,
      role: newRole,
      department: sanitized.department || null,
      isActive: sanitized.isActive !== undefined ? sanitized.isActive : true,
      allowedModules: isRootAdmin && Array.isArray(allowedModules) ? allowedModules : [],
      isDelegatedAdmin: isRootAdmin && Boolean(isDelegatedAdmin),
      portalMode: isRootAdmin ? sanitized.portalMode || "MODE_1" : "MODE_1",
      viewAllClients: isRootAdmin && Boolean(viewAllClients),
      createdBy: (req as any).userId,
    })
    .returning(USER_SAFE_COLS);

  await syncUserEmployeeAndRole(row);

  const [adminUser] = await db
    .select({ name: usersTable.name })
    .from(usersTable)
    .where(eq(usersTable.id, (req as any).userId));
  await db.insert(auditLogsTable).values({
    adminUserId: (req as any).userId,
    adminUserName: adminUser?.name || "Administrator",
    targetUserId: row.id,
    targetUserName: row.name,
    action: "USER_ACCESS_CREATED",
    permissionsAdded: Array.isArray(row.allowedModules) ? row.allowedModules : [],
    permissionsRemoved: [],
    reason: "Team member created with initial role and access",
    details: JSON.stringify({
      role: row.systemRole,
      allowedModules: row.allowedModules || [],
      isActive: row.isActive,
    }),
  });

  return res.status(201).json(parseModules(row));
}));

// Fields a users.manage holder may change on another account. Anything not listed here
// (password, tokenVersion, salary/bank columns, ids, audit columns...) is ignored.
const MANAGER_EDITABLE_FIELDS = [
  "name",
  "email",
  "department",
  "designation",
  "managerId",
  "capacityHoursPerWeek",
  "isActive",
  "systemRole",
] as const;

// Fields only a Super Admin may change.
const ROOT_ONLY_FIELDS = [
  "allowedModules",
  "isDelegatedAdmin",
  "portalMode",
  "viewAllClients",
  "hourlyCostRate",
  "monthlySalary",
] as const;

router.patch("/:id", requirePermission("users.manage"), validateBody(UpdateUserBody), asyncHandler(async (req, res) => {
  const incoming = req.body && typeof req.body === "object" ? req.body : {};
  const auditReason = typeof incoming.auditReason === "string" ? incoming.auditReason.slice(0, 500) : undefined;

  const targetId = req.params.id as string;
  if (!isValidUUID(targetId)) throw createError("Invalid user ID format", 400);
  const currentUserId = (req as any).userId;
  const performingUserRole = (req as any).userSystemRole;
  const isRootAdmin = performingUserRole === "SUPER_ADMIN";

  // "role" is an alias of "systemRole": both columns are kept in sync, so both are validated
  // and both are subject to the same root-only rule.
  const body: Record<string, unknown> = {};
  for (const key of [...MANAGER_EDITABLE_FIELDS, ...ROOT_ONLY_FIELDS] as string[]) {
    if (incoming[key] !== undefined) body[key] = incoming[key];
  }
  if (incoming.role !== undefined && body.systemRole === undefined) body.systemRole = incoming.role;

  if (!isRootAdmin && ROOT_ONLY_FIELDS.some((f) => body[f] !== undefined)) {
    throw createError("Forbidden: Only a Super Admin can change module, delegated access or pay rates.", 403);
  }

  if (targetId === currentUserId && body.isActive === false) {
    throw createError("You cannot deactivate your own account.", 400);
  }

  // Retrieve old user for audit logging
  const [oldUser] = await db
    .select()
    .from(usersTable)
    .where(and(eq(usersTable.id, targetId), isNull(usersTable.deletedAt)));
  if (!oldUser) throw createError("User not found", 404);

  const targetIsRoot = isRootUser(oldUser);
  if (targetIsRoot && !isRootAdmin) {
    throw createError("Forbidden: Only a Super Admin can modify a Super Admin account.", 403);
  }

  if (body.email !== undefined) {
    body.email = normalizeEmail(body.email);
    const [conflict] = await db
      .select({ id: usersTable.id })
      .from(usersTable)
      .where(eq(sql`lower(${usersTable.email})`, body.email as string));
    if (conflict && conflict.id !== targetId) {
      throw createError("Email is already in use by another account", 409);
    }
  }

  if (typeof body.monthlySalary === "number" && body.monthlySalary < 0) {
    throw createError("Monthly salary cannot be negative", 400, undefined, "monthlySalary");
  }
  if (body.name !== undefined && (typeof body.name !== "string" || !body.name.trim())) {
    throw createError("Name cannot be empty", 400, undefined, "name");
  }
  if (body.managerId !== undefined && body.managerId !== null && body.managerId !== "") {
    if (body.managerId === targetId) throw createError("A user cannot be their own manager", 400, undefined, "managerId");
  }

  const sanitized = sanitizeAndValidate(
    sanitizeUser(body, true),
    { uuids: ["managerId"], numbers: ["capacityHoursPerWeek", "hourlyCostRate", "monthlySalary"] },
  );
  if (sanitized.isActive !== undefined && sanitized.isActive !== null && typeof sanitized.isActive !== "boolean") {
    throw createError("isActive must be true or false", 400, undefined, "isActive");
  }
  if (!isRootAdmin && sanitized.systemRole === "SUPER_ADMIN") {
    throw createError("Only a Super Admin can assign the Super Admin role", 403);
  }
  // Only a root may promote anyone (including themself) to a manager-class role. Re-saving the
  // role a user already has is not a promotion.
  if (
    !isRootAdmin &&
    isElevatedRoleName(sanitized.systemRole) &&
    normalizeRoleName(sanitized.systemRole) !== normalizeRoleName(oldUser.systemRole)
  ) {
    throw createError("Only a Super Admin can assign a manager-level role", 403);
  }

  // Never leave the system without an active Super Admin.
  const demotes = targetIsRoot && sanitized.systemRole !== undefined && sanitized.systemRole !== "SUPER_ADMIN";
  const deactivates = targetIsRoot && sanitized.isActive === false;
  if ((demotes || deactivates) && (await countOtherActiveRoots(targetId)) === 0) {
    throw createError("Cannot demote or deactivate the last active Super Admin.", 409);
  }

  const updateData: Record<string, unknown> = { ...sanitized, updatedAt: new Date(), updatedBy: currentUserId };
  delete updateData.role;
  if (sanitized.systemRole) updateData.role = sanitized.systemRole;
  if (body.allowedModules !== undefined) updateData.allowedModules = Array.isArray(body.allowedModules) ? body.allowedModules : [];
  if (body.isDelegatedAdmin !== undefined) updateData.isDelegatedAdmin = Boolean(body.isDelegatedAdmin);
  if (body.portalMode !== undefined) updateData.portalMode = body.portalMode;
  if (body.viewAllClients !== undefined) updateData.viewAllClients = Boolean(body.viewAllClients);

  // The edit form re-sends every field, so only a value that really differs counts as an access change
  // (which signs the member out, is audited, and is never allowed on your own account).
  const moduleSet = (value: unknown) => [...new Set(parseConfiguredModules(value).map(normalizeModuleKey))].sort().join(",");
  const changed: Record<string, boolean> = {
    isActive: typeof updateData.isActive === "boolean" && updateData.isActive !== oldUser.isActive,
    systemRole: Boolean(sanitized.systemRole) && sanitized.systemRole !== normalizeRoleName(oldUser.systemRole),
    isDelegatedAdmin: updateData.isDelegatedAdmin !== undefined && updateData.isDelegatedAdmin !== Boolean(oldUser.isDelegatedAdmin),
    portalMode: Boolean(updateData.portalMode) && updateData.portalMode !== (oldUser.portalMode || "MODE_1"),
    viewAllClients: updateData.viewAllClients !== undefined && updateData.viewAllClients !== Boolean(oldUser.viewAllClients),
    allowedModules: updateData.allowedModules !== undefined && moduleSet(updateData.allowedModules) !== moduleSet(oldUser.allowedModules),
  };
  const accessChanged = Object.values(changed).some(Boolean);
  for (const key of Object.keys(changed)) if (!changed[key]) delete updateData[key];
  if (!changed.systemRole) delete updateData.role;

  // A users.manage holder may not demote, deactivate or re-address an administrator account (and then reset it).
  const emailChanged = sanitized.email !== undefined && sanitized.email !== String(oldUser.email).toLowerCase();
  if (!isRootAdmin && targetId !== currentUserId && isProtectedAccount(oldUser) && (changed.systemRole || changed.isActive || emailChanged)) {
    throw createError("Forbidden: Only a Super Admin can change the role, email or status of an administrator account.", 403);
  }
  if (changed.systemRole) await assertMayGiveRole(req, sanitized.systemRole as string, targetId);
  if (emailChanged && targetId !== currentUserId) await assertWithinCallerAccess(req, targetId, "change their email address");

  if (accessChanged && targetId === currentUserId) {
    throw createError("Forbidden: Users cannot modify their own roles or permissions", 403);
  }
  if (accessChanged) {
    updateData.tokenVersion = sql`${usersTable.tokenVersion} + 1`;
  }

  const row = await db.transaction(async (tx) => {
    const PAY_COLS = {
      monthlySalary: usersTable.monthlySalary, bankAccountNo: usersTable.bankAccountNo,
      bankIfsc: usersTable.bankIfsc, panNumber: usersTable.panNumber,
    };
    const target = and(eq(usersTable.id, targetId), isNull(usersTable.deletedAt));
    const setsSalary = updateData.monthlySalary !== undefined;
    const [payBefore] = setsSalary ? await tx.select(PAY_COLS).from(usersTable).where(target).for("update") : [];
    const [updated] = await tx.update(usersTable).set(updateData).where(target).returning(USER_SAFE_COLS);
    // A salary set on the Team page is audited like one set on the payroll register.
    if (updated && payBefore) {
      const [payAfter] = await tx.select(PAY_COLS).from(usersTable).where(target);
      const [before, after] = [toPayDetails(payBefore), toPayDetails(payAfter)];
      if (before.monthlySalary !== after.monthlySalary) {
        await writePayAudit(tx, currentUserId, updated, before, after, ["monthlySalary"]);
      }
    }
    return updated;
  });

  if (!row) throw createError("User not found", 404);

  // Pass the old system role so a demoted user does not keep the previous role's RBAC row. Without a role change, only a
  // Super Admin restores a role row that is missing.
  await syncUserEmployeeAndRole(row, { previousSystemRole: oldUser.systemRole, keepRoles: !isRootAdmin && !changed.systemRole });

  // Record every access-related change so an administrator can identify the
  // actor, target, exact module delta, and before/after state.
  const oldMods: string[] = Array.isArray(oldUser.allowedModules) ? (oldUser.allowedModules as string[]) : [];
  const newMods: string[] = Array.isArray(updateData.allowedModules) ? (updateData.allowedModules as string[]) : oldMods;
  const addedMods = newMods.filter(m => !oldMods.includes(m));
  const removedMods = oldMods.filter(m => !newMods.includes(m));

  if (accessChanged) {
    const isRevocation = body.isDelegatedAdmin === false && oldUser.isDelegatedAdmin === true;
    const [adminUser] = await db.select({ name: usersTable.name }).from(usersTable).where(eq(usersTable.id, currentUserId));

    await db.insert(auditLogsTable).values({
      adminUserId: currentUserId,
      adminUserName: adminUser?.name || "Administrator",
      targetUserId: targetId,
      targetUserName: oldUser.name,
      action: isRevocation ? "DELEGATED_ACCESS_REVOKED" : "USER_ACCESS_UPDATED",
      permissionsAdded: addedMods,
      permissionsRemoved: removedMods,
      reason: auditReason || (isRevocation ? "Delegated administrative access revoked" : "Delegated access & module permissions updated"),
      details: JSON.stringify({
        changedFields: Object.keys(changed).filter((key) => changed[key]),
        before: {
          role: oldUser.systemRole,
          allowedModules: oldMods,
          isActive: oldUser.isActive,
          isDelegatedAdmin: oldUser.isDelegatedAdmin,
          portalMode: oldUser.portalMode,
          viewAllClients: oldUser.viewAllClients,
        },
        after: {
          role: row.systemRole,
          allowedModules: parseModules(row).allowedModules,
          isActive: row.isActive,
          isDelegatedAdmin: row.isDelegatedAdmin,
          portalMode: row.portalMode,
          viewAllClients: row.viewAllClients,
        },
        isDelegatedAdmin: updateData.isDelegatedAdmin ?? oldUser.isDelegatedAdmin,
        portalMode: updateData.portalMode ?? oldUser.portalMode,
        viewAllClients: updateData.viewAllClients ?? oldUser.viewAllClients,
      }),
    });
  }

  return res.json(parseModules(row));
}));

router.delete("/:id", requirePermission("users.manage"), asyncHandler(async (req, res) => {
  const targetId = req.params.id as string;
  if (!isValidUUID(targetId)) throw createError("Invalid user ID format", 400);
  const actorId = (req as any).userId;
  const isRootAdmin = (req as any).userSystemRole === "SUPER_ADMIN";

  if (targetId === actorId) {
    throw createError("You cannot delete your own account.", 400);
  }

  const [target] = await db
    .select({
      id: usersTable.id,
      name: usersTable.name,
      systemRole: usersTable.systemRole,
      role: usersTable.role,
      allowedModules: usersTable.allowedModules,
      isDelegatedAdmin: usersTable.isDelegatedAdmin,
    })
    .from(usersTable)
    .where(and(eq(usersTable.id, targetId), isNull(usersTable.deletedAt)));
  if (!target) throw createError("User not found", 404);
  if (!isRootAdmin && isProtectedAccount(target)) {
    throw createError("Forbidden: Only a Super Admin can delete an administrator account.", 403);
  }

  if (isRootUser(target)) {
    if (!isRootAdmin) {
      throw createError("Forbidden: Only a Super Admin can delete a Super Admin account.", 403);
    }
    if ((await countOtherActiveRoots(targetId)) === 0) {
      throw createError("Cannot delete the last active Super Admin.", 409);
    }
  }

  const [adminUser] = await db
    .select({ name: usersTable.name })
    .from(usersTable)
    .where(eq(usersTable.id, actorId));

  // Soft delete: the account is deactivated and hidden, and every issued token is revoked
  // (tokenVersion bump). Related history (attendance, leave, reports) is preserved.
  await db
    .update(usersTable)
    .set({
      isActive: false,
      deletedAt: new Date(),
      updatedAt: new Date(),
      updatedBy: actorId,
      tokenVersion: sql`${usersTable.tokenVersion} + 1`,
    })
    .where(eq(usersTable.id, targetId));

  await db.insert(auditLogsTable).values({
    adminUserId: actorId,
    adminUserName: adminUser?.name || "Administrator",
    targetUserId: target.id,
    targetUserName: target.name,
    action: "USER_ACCESS_DELETED",
    permissionsAdded: [],
    permissionsRemoved: Array.isArray(target.allowedModules) ? target.allowedModules : [],
    reason: "Team member deactivated and soft-deleted",
    details: JSON.stringify({ role: target.systemRole, allowedModules: target.allowedModules || [], softDelete: true }),
  });
  return res.status(204).send();
}));

// 5.7-7: admin-initiated password reset (there is no email flow). Sets a random temporary password, shows it ONCE in
// this response, signs the user out everywhere (tokenVersion bump + refresh sessions cleared) and flags the account
// so the person must pick a new password. Needs users.manage; only a Super Admin may reset a Super Admin, an
// admin-class account, a delegated admin or anyone whose access goes beyond the caller's (otherwise users.manage would
// be an account takeover).
const TEMP_PASSWORD_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
export function generateTemporaryPassword(length = 14): string {
  let out = "";
  for (let i = 0; i < length; i++) out += TEMP_PASSWORD_ALPHABET[crypto.randomInt(TEMP_PASSWORD_ALPHABET.length)];
  return out;
}

router.post("/:id/reset-password", requirePermission("users.manage"), asyncHandler(async (req, res) => {
  const targetId = req.params.id as string;
  if (!isValidUUID(targetId)) throw createError("Invalid user ID format", 400);
  const actorId = (req as any).userId as string;
  const isRootAdmin = (req as any).userSystemRole === "SUPER_ADMIN";

  if (targetId === actorId) {
    throw createError("Use Change password for your own account.", 400);
  }

  const [target] = await db
    .select({
      id: usersTable.id,
      name: usersTable.name,
      systemRole: usersTable.systemRole,
      role: usersTable.role,
      isDelegatedAdmin: usersTable.isDelegatedAdmin,
    })
    .from(usersTable)
    .where(and(eq(usersTable.id, targetId), isNull(usersTable.deletedAt)));
  if (!target) throw createError("User not found", 404);

  if (!isRootAdmin && isProtectedAccount(target)) {
    throw createError("Forbidden: Only a Super Admin can reset the password of an administrator account.", 403);
  }
  await assertWithinCallerAccess(req, targetId, "reset their password");

  const temporaryPassword = generateTemporaryPassword();
  const passwordHash = await hash(temporaryPassword, 12);
  const [actor] = await db.select({ name: usersTable.name }).from(usersTable).where(eq(usersTable.id, actorId));

  await db.transaction(async (tx) => {
    await tx
      .update(usersTable)
      .set({
        password: passwordHash,
        mustChangePassword: true,
        tokenVersion: sql`${usersTable.tokenVersion} + 1`,
        refreshSessions: [],
        updatedAt: new Date(),
        updatedBy: actorId,
      })
      .where(eq(usersTable.id, targetId));
    // The password itself is never written to the audit log.
    await tx.insert(auditLogsTable).values({
      adminUserId: actorId,
      adminUserName: actor?.name || "Administrator",
      targetUserId: target.id,
      targetUserName: target.name,
      action: "USER_PASSWORD_RESET",
      permissionsAdded: [],
      permissionsRemoved: [],
      reason: "Administrator reset the password; the user must choose a new one at next sign-in",
      details: JSON.stringify({ sessionsRevoked: true, mustChangePassword: true }),
    });
  });

  res.setHeader("Cache-Control", "no-store");
  return res.json({ userId: targetId, temporaryPassword, mustChangePassword: true });
}));

export default router;
