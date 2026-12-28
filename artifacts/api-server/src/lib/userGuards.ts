import { db } from "@workspace/db";
import { usersTable } from "@workspace/db/schema";
import { and, eq, isNull, ne, or, sql } from "drizzle-orm";
import { isManagerRole } from "../middleware/auth";

/** A "root" account is a Super Admin (by role or systemRole). */
export function isRootUser(user: { systemRole?: string | null; role?: string | null } | null | undefined): boolean {
  if (!user) return false;
  return user.systemRole === "SUPER_ADMIN" || user.role === "SUPER_ADMIN";
}

/** Number of active, not-deleted Super Admins other than `excludeUserId`. */
export async function countOtherActiveRoots(excludeUserId: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(usersTable)
    .where(
      and(
        ne(usersTable.id, excludeUserId),
        eq(usersTable.isActive, true),
        isNull(usersTable.deletedAt),
        or(eq(usersTable.systemRole, "SUPER_ADMIN"), eq(usersTable.role, "SUPER_ADMIN")),
      ),
    );
  return Number(row?.n ?? 0);
}

/** Normalises a free-text role name: "account manager" -> "ACCOUNT_MANAGER". */
export function normalizeRoleName(value: unknown): string {
  return String(value).trim().toUpperCase().replace(/[\s-]+/g, "_");
}

export const ROLE_NAME_PATTERN = /^[A-Z][A-Z0-9_]{1,63}$/;

// Role names that carry owner / admin / manager style power even when they are not in the
// manager allow-list (custom roles and RBAC roles such as OWNER or HR_MANAGER).
const ELEVATED_ROLE_TOKENS = /(^|_)(SUPER|OWNER|ADMIN|ADMINISTRATOR|MANAGER|DIRECTOR|HEAD|FOUNDER|CEO|COO|CTO|CFO|HR|LEAD)(_|$)/;

/**
 * True for SUPER_ADMIN and every manager-class role (FOUNDER, CEO, DIRECTOR, ADMIN, MANAGER, ...).
 * Only a root (Super Admin) may create an account with, or promote anyone to, such a role.
 */
export function isElevatedRoleName(value: unknown): boolean {
  if (typeof value !== "string" || !value.trim()) return false;
  const normalized = normalizeRoleName(value);
  return isManagerRole(normalized) || ELEVATED_ROLE_TOKENS.test(normalized);
}

/**
 * An account only a Super Admin may administer: root, a delegated admin or a manager-class role. Without this a
 * users.manage holder could demote such an account and then reset its password.
 */
export function isProtectedAccount(user: { systemRole?: string | null; role?: string | null; isDelegatedAdmin?: boolean | null }): boolean {
  return isRootUser(user) || Boolean(user.isDelegatedAdmin) || isElevatedRoleName(user.systemRole) || isElevatedRoleName(user.role);
}
