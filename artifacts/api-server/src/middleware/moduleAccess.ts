export const DEFAULT_EMPLOYEE_MODULES = ["tasks", "attendance", "leaves", "reports"] as const;

const MODULE_ALIASES: Record<string, string> = {
  purchase_orders: "purchaseOrders",
  leave: "leaves",
  users: "team",
  userManagement: "team",
};

const FINANCE_SUBMODULES = [
  "invoices",
  "quotations",
  "proposals",
  "purchaseOrders",
  "expenses",
  "vendors",
  "excelReports",
] as const;

const ATTACHMENT_MODULES = new Set([
  "clients",
  "projects",
  "tasks",
  "content",
  "finance",
  ...FINANCE_SUBMODULES,
]);

export function normalizeModuleKey(module: string): string {
  const trimmed = module.trim();
  return MODULE_ALIASES[trimmed] ?? trimmed;
}

const MODULE_PERMISSIONS: Record<string, string[]> = {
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
  attendance: ["attendance.view"],
  leaves: ["leave.view", "leave.apply"],
  reports: ["reports.view"],
  team: ["users.view", "users.manage"],
  approvals: ["approvals.view", "approvals.approve", "approvals.reject", "approvals.manage"],
  settings: ["settings.view", "settings.update"],
  attachments: ["attachments.view", "attachments.upload"],
};

// "Manage" permissions that a module toggle only grants to manager-class accounts
// (managers, HR, delegated admins). Toggling Leaves or Attendance on an ordinary
// employee must not let them approve leave or edit company holidays.
const MODULE_MANAGE_PERMISSIONS: Record<string, string[]> = {
  attendance: ["attendance.manage"],
  leaves: ["leave.approve"],
};

const DEFAULT_EMPLOYEE_PERMISSIONS = [
  "tasks.view",
  "tasks.create",
  "tasks.edit",
  "attachments.view",
  "attachments.upload",
  "attendance.view",
  "leave.view",
  "leave.apply",
  "reports.view",
  "approvals.view",
];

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

function getNormalizedModuleSet(value: unknown): Set<string> {
  return new Set(parseConfiguredModules(value).map(normalizeModuleKey));
}

export function getEffectiveModules(value: unknown): string[] {
  const configured = parseConfiguredModules(value);
  const modules = new Set<string>(configured.length > 0 ? configured : [...DEFAULT_EMPLOYEE_MODULES]);
  // Core employee modules: every employee can access their own tasks, attendance, and leaves
  modules.add("tasks");
  modules.add("attendance");
  modules.add("leaves");
  return [...modules];
}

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