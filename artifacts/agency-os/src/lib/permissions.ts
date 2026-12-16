// Module names, bundles, role defaults and the manager-role list come from the one shared registry
// (@workspace/permissions, lib/permissions/src/index.ts), the same file the API server imports.
// This file keeps the exported names the pages already use and adds the web app's own convenience checks.
import {
  DEFAULT_EMPLOYEE_MODULES as REGISTRY_DEFAULT_EMPLOYEE_MODULES,
  FINANCE_SUBMODULES,
  ROLE_MODULES,
  expandModuleAliases,
  getEffectiveModules,
  isManagerRole,
  isSuperAdminRole,
  normalizeModuleKey,
  parseConfiguredModules,
  type ModuleKey,
} from "@workspace/permissions";

export type { ModuleKey };
export { isSuperAdminRole };

export type PermissionAction = "view" | "create" | "edit" | "delete";

type ModulePermissions = Partial<Record<PermissionAction, boolean>>;

export const DEFAULT_EMPLOYEE_MODULES: ModuleKey[] = [...REGISTRY_DEFAULT_EMPLOYEE_MODULES];

/** Modules written on the account (array, JSON or comma-separated string). Empty when none are configured. */
export function getExplicitUserModules(allowedModules?: unknown): string[] {
  return parseConfiguredModules(allowedModules);
}

/**
 * The modules an account holds. Uses the same registry function as the server (`getEffectiveModules`), so an
 * account with explicit `allowedModules` still gets tasks, attendance and leaves exactly as the API grants them.
 * The only addition here is expanding alternate spellings of a module (leave/leaves, users/team, ...).
 */
export function getUserModules(allowedModules?: unknown, role?: string): string[] {
  return expandModuleAliases(getEffectiveModules(allowedModules, role));
}

export function hasModuleAccess(userOrAllowedModules: unknown, module: string, roleParam?: string): boolean {
  let allowedModules = userOrAllowedModules;
  let role = roleParam;

  if (userOrAllowedModules && typeof userOrAllowedModules === "object" && !Array.isArray(userOrAllowedModules)) {
    allowedModules = (userOrAllowedModules as any).allowedModules;
    role = (userOrAllowedModules as any).systemRole || (userOrAllowedModules as any).role || role;
  }

  if (isSuperAdminRole(role)) return true;

  const userMods = getUserModules(allowedModules, role);
  if (userMods.includes(module)) return true;
  return holdsViaAlias(userMods, module);
}

export function hasExplicitModuleAccess(allowedModules: unknown, module: string): boolean {
  const explicit = getExplicitUserModules(allowedModules);
  if (explicit.includes(module)) return true;
  return holdsViaAlias(expandModuleAliases(explicit), module);
}

/** Finance and its sub-modules grant each other; old and new spellings of a module are equivalent. */
function holdsViaAlias(modules: readonly string[], module: string): boolean {
  const target = normalizeModuleKey(module);
  const set = new Set(modules.map(normalizeModuleKey));
  if (set.has(target)) return true;
  if (target === "finance") return FINANCE_SUBMODULES.some((sub) => set.has(sub));
  if ((FINANCE_SUBMODULES as readonly string[]).includes(target)) return set.has("finance");
  return false;
}

/** A manager-class account (exact role match, as on the server) or a delegated admin. */
export function isManagerOrAdminRole(user: any): boolean {
  if (!user) return false;
  if (user.isDelegatedAdmin) return true;
  return isManagerRole(String(user.systemRole || user.role || ""));
}

export function canManageModule(user: any, module: string): boolean {
  const role = user?.systemRole ?? user?.role;
  if (isSuperAdminRole(role)) return true;
  if (isManagerOrAdminRole(user)) {
    if (["projects", "tasks", "content", "clients", "meetings", "reports", "team"].includes(module)) {
      return true;
    }
  }
  // Core personal modules: every employee can access their own tasks, attendance, leaves, and reports
  if (["tasks", "attendance", "leaves", "reports"].includes(module)) {
    return true;
  }
  return hasExplicitModuleAccess(user?.allowedModules, module);
}

export function canManageTaskWorkspaceForUser(user: any): boolean {
  if (isSuperAdminRole(user?.systemRole ?? user?.role) || isManagerOrAdminRole(user)) {
    return true;
  }
  return (
    hasExplicitModuleAccess(user?.allowedModules, "projects") &&
    hasExplicitModuleAccess(user?.allowedModules, "tasks")
  );
}

export function canAccessModule(
  role: string,
  module: ModuleKey,
  allowedModules?: unknown,
): boolean {
  return module === "dashboard" ||
    isSuperAdminRole(role) ||
    getUserModules(allowedModules).includes(module);
}

export function getAccessibleModules(role: string, allowedModules?: unknown): ModuleKey[] {
  if (isSuperAdminRole(role)) return [...ROLE_MODULES.SUPER_ADMIN] as ModuleKey[];
  return [...new Set(["dashboard", ...getUserModules(allowedModules)])] as ModuleKey[];
}

export function isAdmin(role: string): boolean {
  return role === "SUPER_ADMIN";
}

export function parseCustomPermissions(
  permissions: unknown
): Record<string, ModulePermissions> {
  if (!permissions || typeof permissions !== "object") return {};
  return permissions as Record<string, ModulePermissions>;
}
