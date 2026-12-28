import { getModulePermissions, isSuperAdminRole, MANAGER_DEFAULT_PERMISSIONS, type Permission } from "@workspace/permissions";
import { isManagerOrAdminRole } from "@/lib/permissions";

/**
 * Whether the account holds an API permission, worked out from its role and modules the way the server does it.
 * A page opened through a sibling module (Expenses can read invoices, not write them) hides what would answer 403.
 */
export function can(user: unknown, permission: Permission): boolean {
  const account = user as { systemRole?: string; role?: string; allowedModules?: unknown } | null | undefined;
  if (!account) return false;
  if (isSuperAdminRole(account.systemRole) || isSuperAdminRole(account.role)) return true;
  const manager = isManagerOrAdminRole(account);
  if (manager && (MANAGER_DEFAULT_PERMISSIONS as readonly string[]).includes(permission)) return true;
  return getModulePermissions(account.allowedModules, { includeManage: manager }).includes(permission);
}
