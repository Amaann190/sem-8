import {
  MANAGER_DEFAULT_PERMISSIONS,
  SUPER_ADMIN_PERMISSIONS,
  getEffectiveModules,
  getModulePermissions,
  isManagerRole,
  parseConfiguredModules,
} from "@workspace/permissions";

/** The columns of an account that decide what it may do. */
export interface AccessRow {
  systemRole: string | null;
  role: string | null;
  allowedModules: unknown;
  isDelegatedAdmin: boolean | null;
  portalMode: string | null;
  viewAllClients: boolean | null;
}

/** What an account may do, under the names that the permission middleware puts on the request. */
export interface AccessProfile {
  userPermissions: Set<string>;
  userRole: "ADMIN" | "EMPLOYEE";
  userSystemRole: string | null;
  userRoleText: string | null;
  userIsDelegatedAdmin: boolean;
  userPortalMode: string;
  userViewAllClients: boolean;
  userAllowedModules: string[];
  userConfiguredModules: string[];
}

export const isSuperAdminRow = (user: Pick<AccessRow, "systemRole" | "role">): boolean =>
  user.systemRole === "SUPER_ADMIN" || user.role === "SUPER_ADMIN";

/**
 * The one place that works out what an account may do: its role, its modules and `rbac`, the result of
 * resolveUserRbacPermissions (null for a Super Admin, whose access RBAC rows cannot change). The permission middleware
 * uses it for the caller, lib/accessLimits.ts for the account that the caller wants to change.
 */
export function buildAccessProfile(
  user: AccessRow,
  rbac: { granted: Iterable<string>; denied: Iterable<string> } | null,
): AccessProfile {
  const isSuperAdmin = isSuperAdminRow(user);
  const isDelegated = Boolean(user.isDelegatedAdmin);
  const isManager = isManagerRole(user.systemRole) || isManagerRole(user.role) || isDelegated;

  const permissions = new Set<string>(
    isSuperAdmin ? SUPER_ADMIN_PERMISSIONS : getModulePermissions(user.allowedModules, { includeManage: isManager }),
  );
  if (isManager) for (const p of MANAGER_DEFAULT_PERMISSIONS) permissions.add(p);
  if (!isSuperAdmin && rbac) {
    for (const p of rbac.granted) permissions.add(p);
    for (const p of rbac.denied) permissions.delete(p);
  }

  return {
    userPermissions: permissions,
    userRole: isSuperAdmin || isManager ? "ADMIN" : "EMPLOYEE",
    userSystemRole: user.systemRole,
    userRoleText: user.role,
    userIsDelegatedAdmin: isDelegated,
    userPortalMode: user.portalMode || "MODE_1",
    userViewAllClients: Boolean(user.viewAllClients) || isSuperAdmin || isManager,
    userAllowedModules: getEffectiveModules(user.allowedModules),
    userConfiguredModules: parseConfiguredModules(user.allowedModules),
  };
}
