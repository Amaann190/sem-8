/**
 * @workspace/permissions: the ONE permission registry (decisions.md, "Phase 5 decisions").
 *
 * The API server (middleware/auth.ts, middleware/moduleAccess.ts, routes/roles.ts, services/rbacService.ts)
 * and the web app (src/lib/permissions.ts, src/lib/access.ts) both import everything below, so a permission
 * key, a module bundle or a role default is defined exactly once.
 *
 * Two vocabularies exist on purpose, and this file is the only place that maps between them:
 *
 *  1. MODULES   are the on-off switches stored in `users.allowed_modules` and shown in the sidebar
 *               (`leaves`, `purchaseOrders`, `team`, `finance`, ...). A module switch grants a bundle of permissions.
 *  2. PERMISSIONS are `<resource>.<action>` keys checked by `requirePermission()` and stored in the RBAC tables
 *               (`leave.approve`, `purchase_orders.edit`, `users.manage`, ...).
 *
 * Old spellings that exist in stored data (`leave`, `purchase_orders`, `users`, `userManagement` as module names;
 * `leaves.*`, `purchaseOrders.*`, `team.*` as permission prefixes) are accepted on read through
 * `normalizeModuleKey()` / `normalizePermissionKey()` and always turned into the canonical spelling.
 */

// ---------------------------------------------------------------------------
// Permissions
// ---------------------------------------------------------------------------

export const PERMISSION_KEYS = [
  "users.manage",
  "users.view",
  "settings.view",
  "settings.update",
  "leave.approve",
  "leave.apply",
  "leave.view",
  "attendance.view",
  "attendance.record",
  "attendance.manage",
  "payroll.view",
  "payroll.manage",
  "time.log",
  "time.view",
  "meetings.create",
  "meetings.edit",
  "meetings.delete",
  "meetings.view",
  "attachments.upload",
  "attachments.view",
  "projects.create",
  "projects.edit",
  "projects.delete",
  "projects.view",
  "tasks.create",
  "tasks.edit",
  "tasks.delete",
  "tasks.view",
  "content.create",
  "content.edit",
  "content.delete",
  "content.view",
  "invoices.create",
  "invoices.edit",
  "invoices.delete",
  "invoices.view",
  "quotations.create",
  "quotations.edit",
  "quotations.delete",
  "quotations.view",
  "proposals.create",
  "proposals.edit",
  "proposals.delete",
  "proposals.view",
  "purchase_orders.create",
  "purchase_orders.edit",
  "purchase_orders.delete",
  "purchase_orders.view",
  "sales.create",
  "sales.edit",
  "sales.delete",
  "sales.view",
  "clients.create",
  "clients.edit",
  "clients.delete",
  "clients.view",
  "reports.view",
  "reports.approve",
  "expenses.view",
  "expenses.manage",
  "approvals.view",
  "approvals.approve",
  "approvals.reject",
  "approvals.manage",
  "ideation.view",
  "ideation.create",
  "ideation.edit",
  "ideation.approve",
  "publishing.view",
  "publishing.publish",
  "publishing.manage",
] as const;

export type Permission = (typeof PERMISSION_KEYS)[number];

const PERMISSION_SET: ReadonlySet<string> = new Set(PERMISSION_KEYS);

export function isPermissionKey(value: unknown): value is Permission {
  return typeof value === "string" && PERMISSION_SET.has(value);
}

/**
 * Permission prefixes that older code or data used instead of the canonical one (module-toggle spellings).
 * Applied to RBAC grants, denials and overrides when they are read from the database.
 */
export const PERMISSION_PREFIX_ALIASES: Readonly<Record<string, string>> = {
  leaves: "leave",
  purchaseOrders: "purchase_orders",
  "purchase-orders": "purchase_orders",
  purchase_order: "purchase_orders",
  team: "users",
  userManagement: "users",
  user: "users",
};

/** Whole-key renames for older actions. */
export const PERMISSION_KEY_ALIASES: Readonly<Record<string, string>> = {
  "users.edit": "users.manage",
  "users.create": "users.manage",
  "users.delete": "users.manage",
  "leave.manage": "leave.approve",
  "leaves.manage": "leave.approve",
  "attendance.edit": "attendance.manage",
};

/** Turns any stored or legacy spelling into the canonical key ("leaves.approve" becomes "leave.approve"). */
export function normalizePermissionKey(code: string): string {
  const trimmed = String(code ?? "").trim();
  if (!trimmed) return trimmed;
  const dot = trimmed.indexOf(".");
  if (dot <= 0) return trimmed;
  const prefix = trimmed.slice(0, dot);
  const action = trimmed.slice(dot + 1);
  const canonicalPrefix = PERMISSION_PREFIX_ALIASES[prefix] ?? prefix;
  const key = `${canonicalPrefix}.${action}`;
  return PERMISSION_KEY_ALIASES[key] ?? key;
}

/** The permission prefix (resource) of a key: "purchase_orders.edit" is "purchase_orders". */
export function permissionResource(code: string): string {
  const dot = code.indexOf(".");
  return dot > 0 ? code.slice(0, dot) : code;
}

/** Resources shown as rows in the RBAC matrix: every prefix of the registry, in first-seen order. */
export const RBAC_MODULES: readonly string[] = [...new Set(PERMISSION_KEYS.map(permissionResource))];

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

/**
 * The 15 resources the RBAC matrix was originally seeded with (every action for each). They stay seeded so
 * existing role rows keep their ids; all other registry keys are seeded one by one.
 */
export const RBAC_LEGACY_MATRIX_MODULES = [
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

// ---------------------------------------------------------------------------
// Modules and bundles
// ---------------------------------------------------------------------------

export const MODULE_KEYS = [
  "dashboard",
  "clients",
  "sales",
  "projects",
  "tasks",
  "meetings",
  "time",
  "content",
  "ideation",
  "finance",
  "invoices",
  "quotations",
  "proposals",
  "purchaseOrders",
  "expenses",
  "vendors",
  "excelReports",
  "attendance",
  "leaves",
  "reports",
  "team",
  "approvals",
  "settings",
  "attachments",
  "hr",
  "automation",
] as const;

export type ModuleKey = (typeof MODULE_KEYS)[number];

/** Module spellings found in stored `allowed_modules` and old code, mapped to the canonical key. */
export const MODULE_ALIASES: Readonly<Record<string, string>> = {
  purchase_orders: "purchaseOrders",
  leave: "leaves",
  users: "team",
  userManagement: "team",
};

export function normalizeModuleKey(module: string): string {
  const trimmed = String(module ?? "").trim();
  return MODULE_ALIASES[trimmed] ?? trimmed;
}

export const FINANCE_SUBMODULES = [
  "invoices",
  "quotations",
  "proposals",
  "purchaseOrders",
  "expenses",
  "vendors",
  "excelReports",
] as const;

export const ATTACHMENT_MODULES: ReadonlySet<string> = new Set([
  "clients",
  "projects",
  "tasks",
  "content",
  "finance",
  ...FINANCE_SUBMODULES,
]);

/** The modules every employee has without being granted them. */
export const DEFAULT_EMPLOYEE_MODULES = ["tasks", "attendance", "leaves", "reports"] as const;

/** Module bundles: switching a module on grants these permissions. */
export const MODULE_PERMISSIONS: Readonly<Record<string, readonly Permission[]>> = {
  clients: ["clients.view", "clients.create", "clients.edit", "clients.delete"],
  sales: ["sales.view", "sales.create", "sales.edit", "sales.delete"],
  projects: ["projects.view", "projects.create", "projects.edit", "projects.delete"],
  tasks: ["tasks.view", "tasks.create", "tasks.edit", "tasks.delete"],
  meetings: ["meetings.view", "meetings.create", "meetings.edit", "meetings.delete"],
  time: ["time.view", "time.log"],
  content: ["content.view", "content.create", "content.edit", "content.delete", "ideation.view", "ideation.create", "ideation.edit", "clients.view"],
  ideation: ["ideation.view", "ideation.create", "ideation.edit", "ideation.approve", "clients.view"],
  finance: [
    "invoices.view", "invoices.create", "invoices.edit", "invoices.delete",
    "quotations.view", "quotations.create", "quotations.edit", "quotations.delete",
    "proposals.view", "proposals.create", "proposals.edit", "proposals.delete",
    "purchase_orders.view", "purchase_orders.create", "purchase_orders.edit", "purchase_orders.delete",
    "expenses.view", "expenses.manage",
    "clients.view",
  ],
  invoices: ["invoices.view", "invoices.create", "invoices.edit", "invoices.delete", "expenses.view", "expenses.manage", "clients.view"],
  quotations: ["quotations.view", "quotations.create", "quotations.edit", "quotations.delete", "clients.view"],
  proposals: ["proposals.view", "proposals.create", "proposals.edit", "proposals.delete", "clients.view"],
  purchaseOrders: ["purchase_orders.view", "purchase_orders.create", "purchase_orders.edit", "purchase_orders.delete", "clients.view"],
  // Expenses has its own permissions: it must not grant invoices.edit / invoices.delete.
  expenses: ["invoices.view", "expenses.view", "expenses.manage", "clients.view"],
  vendors: ["purchase_orders.view", "purchase_orders.create", "purchase_orders.edit", "purchase_orders.delete", "clients.view"],
  excelReports: ["reports.view", "invoices.view", "clients.view"],
  attendance: ["attendance.view", "attendance.record"],
  leaves: ["leave.view", "leave.apply"],
  reports: ["reports.view"],
  team: ["users.view", "users.manage"],
  approvals: ["approvals.view", "approvals.approve", "approvals.reject", "approvals.manage"],
  settings: ["settings.view", "settings.update"],
  attachments: ["attachments.view", "attachments.upload"],
};

/**
 * "Manage" permissions that a module switch only grants to manager-class accounts (managers, HR, delegated
 * admins). Switching Leaves or Attendance on for an ordinary employee must not let them approve leave or
 * edit company holidays.
 */
export const MODULE_MANAGE_PERMISSIONS: Readonly<Record<string, readonly Permission[]>> = {
  attendance: ["attendance.manage"],
  leaves: ["leave.approve"],
  reports: ["reports.approve"],
};

// ---------------------------------------------------------------------------
// Role defaults
// ---------------------------------------------------------------------------

/** Held by every employee, whatever modules are configured. */
export const DEFAULT_EMPLOYEE_PERMISSIONS: readonly Permission[] = [
  "tasks.view",
  "tasks.create",
  "tasks.edit",
  "attachments.view",
  "attachments.upload",
  "attendance.view",
  "attendance.record",
  "leave.view",
  "leave.apply",
  "reports.view",
  "approvals.view",
];

/** Added on top of the module bundles for manager-class accounts. */
export const MANAGER_DEFAULT_PERMISSIONS: readonly Permission[] = [
  "projects.create",
  "projects.edit",
  "projects.view",
  "projects.delete",
  "tasks.create",
  "tasks.edit",
  "tasks.view",
  "tasks.delete",
  "content.create",
  "content.edit",
  "content.view",
  // Same as the Content module bundle: the ideation page belongs to the content workspace.
  "ideation.view",
  "ideation.create",
  "ideation.edit",
  "clients.create",
  "clients.edit",
  "clients.view",
  "meetings.create",
  "meetings.edit",
  "meetings.view",
  "time.view",
  "time.log",
  "attendance.view",
  "attendance.record",
  "reports.view",
  "reports.approve",
  "attachments.view",
  "attachments.upload",
  "users.view",
  "approvals.view",
  "approvals.approve",
  "approvals.reject",
];

/** The Super Admin (root) base grant. Roles are free text, so this is keyed by "who is root", not by role name. */
export const SUPER_ADMIN_PERMISSIONS: readonly Permission[] = [
  "users.manage",
  "users.view",
  "settings.view",
  "settings.update",
  "leave.approve",
  "leave.apply",
  "leave.view",
  "attendance.view",
  "attendance.record",
  "attendance.manage",
  "payroll.view",
  "payroll.manage",
  "time.log",
  "time.view",
  "meetings.create",
  "meetings.edit",
  "meetings.delete",
  "meetings.view",
  "attachments.upload",
  "attachments.view",
  "projects.create",
  "projects.edit",
  "projects.delete",
  "projects.view",
  "tasks.create",
  "tasks.edit",
  "tasks.delete",
  "tasks.view",
  "content.create",
  "content.edit",
  "content.delete",
  "content.view",
  "invoices.create",
  "invoices.edit",
  "invoices.delete",
  "invoices.view",
  "quotations.create",
  "quotations.edit",
  "quotations.delete",
  "quotations.view",
  "proposals.create",
  "proposals.edit",
  "proposals.delete",
  "proposals.view",
  "purchase_orders.create",
  "purchase_orders.edit",
  "purchase_orders.delete",
  "purchase_orders.view",
  "sales.create",
  "sales.edit",
  "sales.delete",
  "sales.view",
  "clients.create",
  "clients.edit",
  "clients.delete",
  "clients.view",
  "expenses.view",
  "expenses.manage",
  "reports.view",
  "reports.approve",
  "approvals.view",
  "approvals.approve",
  "approvals.reject",
  "approvals.manage",
  "ideation.view",
  "ideation.create",
  "ideation.edit",
  "ideation.approve",
  "publishing.view",
  "publishing.publish",
  "publishing.manage",
];

/**
 * The modules that suit a `systemRole`. Manager-class roles use it as their sidebar when nothing is configured; for
 * the other roles it is only what the Team form preselects. It never grants a permission by itself.
 */
export const ROLE_MODULES: Readonly<Record<string, readonly string[]>> = {
  SUPER_ADMIN: [
    "dashboard", "clients", "sales", "projects", "tasks", "time", "finance", "content", "hr",
    "team", "reports", "attendance", "leaves", "settings", "automation",
  ],
  MANAGER: ["dashboard", "clients", "projects", "tasks", "time", "content", "reports", "attendance"],
  ACCOUNT_MANAGER: ["dashboard", "clients", "projects", "reports"],
  DESIGNER: ["dashboard", "tasks", "content", "time"],
  SALES_EXECUTIVE: ["dashboard", "sales", "clients"],
  DEVELOPER: ["dashboard", "projects", "tasks", "time"],
  FINANCE_EXECUTIVE: ["dashboard", "finance", "reports"],
  HR: ["dashboard", "hr", "attendance", "reports"],
  CUSTOM: ["dashboard"],
};

// ---------------------------------------------------------------------------
// Manager roles
// ---------------------------------------------------------------------------

/**
 * Roles are free text, so compare against an exact allow-list. Substring matching would promote unrelated
 * roles (for example "THREE_D_ARTIST" contains "HR").
 */
export const MANAGER_ROLES: ReadonlySet<string> = new Set([
  "SUPER_ADMIN",
  "ADMIN",
  "MANAGER",
  "PROJECT_MANAGER",
  "ACCOUNT_MANAGER",
  "DIRECTOR",
  "LEAD",
  "PRODUCTION_COORDINATOR",
  "PROJECT_COORDINATOR",
  "COORDINATOR",
  "PC",
  "CREATIVE_DIRECTOR",
  "CONTENT_LEAD",
  "HEAD_OF_CONTENT",
  "OPERATIONS",
  "FOUNDER",
  "CEO",
  "COO",
  "HR",
]);

/** Roles that may see everyone's salary, bank and PAN and finalize payroll (plus delegated admins). */
export const PAYROLL_MANAGER_ROLES: ReadonlySet<string> = new Set([
  "SUPER_ADMIN",
  "ADMIN",
  "HR",
  "FOUNDER",
  "CEO",
  "COO",
  "DIRECTOR",
]);

/** "account manager" -> "ACCOUNT_MANAGER". */
export function normalizeRoleKey(value: unknown): string {
  return String(value ?? "").trim().toUpperCase().replace(/[\s-]+/g, "_");
}

export function isManagerRole(role?: string | null): boolean {
  if (!role) return false;
  return MANAGER_ROLES.has(normalizeRoleKey(role));
}

export function isSuperAdminRole(role?: string | null): boolean {
  return role === "SUPER_ADMIN";
}

// ---------------------------------------------------------------------------
// Pure module helpers (no I/O): used by the server and the web app
// ---------------------------------------------------------------------------

/** Accepts an array, a JSON array string or an old comma-separated string. */
export function parseConfiguredModules(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map(String).map((module) => module.trim()).filter(Boolean);
  }
  if (typeof value !== "string" || !value.trim()) return [];

  try {
    const parsed: unknown = JSON.parse(value);
    if (Array.isArray(parsed)) {
      return parsed.map(String).map((module) => module.trim()).filter(Boolean);
    }
  } catch {
    // Older records may store a comma-separated module list.
  }

  return value.split(",").map((module) => module.trim()).filter(Boolean);
}

export function getNormalizedModuleSet(value: unknown): Set<string> {
  return new Set(parseConfiguredModules(value).map(normalizeModuleKey));
}

/** Modules every account holds whatever is configured on it: its own tasks, attendance and leaves. */
export const CORE_EMPLOYEE_MODULES = ["tasks", "attendance", "leaves"] as const;

/**
 * THE one function that decides which modules an account holds. The API server (auth middleware, dashboard)
 * and the web app (`getUserModules` in agency-os `lib/permissions.ts`) both call it, so they can never drift.
 *
 *   - modules configured on the account, or (when none) the employee defaults;
 *   - always plus the core employee modules (tasks, attendance, leaves), even when the account has explicit
 *     `allowedModules`.
 *
 * `role` is only for the web app's sidebar: when nothing is configured and a manager-class role has an entry in
 * ROLE_MODULES, that entry replaces the employee defaults, because the server gives those roles
 * MANAGER_DEFAULT_PERMISSIONS. For any other role the server grants only the employee defaults (it never passes a
 * role here), so its ROLE_MODULES entry is just the suggestion the Team form fills in.
 */
export function getEffectiveModules(value: unknown, role?: string): string[] {
  const configured = parseConfiguredModules(value);
  const roleDefaults = role && isManagerRole(role) ? ROLE_MODULES[role] : undefined;
  const base: readonly string[] =
    configured.length > 0 ? configured : roleDefaults ? roleDefaults : DEFAULT_EMPLOYEE_MODULES;
  return [...new Set<string>([...base, ...CORE_EMPLOYEE_MODULES])];
}

/** The permissions a set of configured modules grants (employee defaults included). */
export function getModulePermissions(value: unknown, options: { includeManage?: boolean } = {}): string[] {
  const configured = parseConfiguredModules(value);
  const permissions = new Set<string>(DEFAULT_EMPLOYEE_PERMISSIONS);
  let grantsAttachments = false;

  for (const rawModule of configured) {
    const canonical = normalizeModuleKey(rawModule);
    for (const permission of MODULE_PERMISSIONS[canonical] ?? []) {
      permissions.add(permission);
    }
    if (options.includeManage) {
      for (const permission of MODULE_MANAGE_PERMISSIONS[canonical] ?? []) {
        permissions.add(permission);
      }
    }
    if (ATTACHMENT_MODULES.has(canonical)) {
      grantsAttachments = true;
    }
  }

  if (grantsAttachments) {
    permissions.add("attachments.view");
    permissions.add("attachments.upload");
  }
  return [...permissions];
}

export function hasConfiguredModule(value: unknown, module: string): boolean {
  return getNormalizedModuleSet(value).has(normalizeModuleKey(module));
}

export function canManageModuleSection(
  systemRole: string | null | undefined,
  module: string,
  configuredModules: unknown,
): boolean {
  if (systemRole === "SUPER_ADMIN") return true;

  const normalizedSet = getNormalizedModuleSet(configuredModules);
  const target = normalizeModuleKey(module);
  if (normalizedSet.has(target)) return true;

  if (target === "finance") {
    return FINANCE_SUBMODULES.some((sub) => normalizedSet.has(sub));
  }
  if ((FINANCE_SUBMODULES as readonly string[]).includes(target)) {
    return normalizedSet.has("finance");
  }
  return false;
}

export function canManageTaskWorkspace(
  systemRole: string | null | undefined,
  configuredModules: unknown,
): boolean {
  if (systemRole === "SUPER_ADMIN") return true;
  const normalizedSet = getNormalizedModuleSet(configuredModules);
  return normalizedSet.has("projects") && normalizedSet.has("tasks");
}

/** Every spelling of a module the account holds, so a check written with either spelling passes. */
export function expandModuleAliases(configured: readonly string[]): string[] {
  const modules = new Set<string>(configured);
  const hasAny = (...names: string[]) => names.some((n) => modules.has(n));

  // Finance grants every sub-module. A sub-module grants only itself: the API answers the others with 403.
  if (configured.includes("finance")) {
    for (const sub of FINANCE_SUBMODULES) modules.add(sub);
  }
  if (hasAny("purchaseOrders", "purchase_orders")) {
    modules.add("purchaseOrders");
    modules.add("purchase_orders");
  }
  if (hasAny("leaves", "leave")) {
    modules.add("leaves");
    modules.add("leave");
  }
  if (hasAny("team", "users", "userManagement")) {
    modules.add("team");
    modules.add("users");
    modules.add("userManagement");
  }
  return [...modules];
}
