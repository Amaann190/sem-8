/**
 * The ONE route registry of the signed-in app (Phase 5, 5.6-2).
 *
 * Before this file, route access lived in three tables that disagreed with each other (App.tsx
 * `ROUTE_MODULES`, the admin layout's `PATH_MODULE_MAP` and the employee layout's nav list). Now every
 * signed-in page is declared once here: its path, label, icon, who may open it, and where it shows up in the
 * sidebar and the command palette. `App.tsx` builds its routes and guards from `ROUTES`; `AppShell` and the
 * palette build their menus from `buildNav()`.
 *
 * This file is pure data and pure functions (no React, no DOM) so it is unit-tested directly
 * (tests/unit/route-registry.test.ts). Modules come from the shared permission registry through
 * `@/lib/permissions`; the manager rule is the same exact-role list the server uses.
 */
import { isManagerRole } from "@workspace/permissions";
import { hasModuleAccess, isSuperAdminRole } from "@/lib/permissions";
import { ENABLE_HAWAN_HUB, ENABLE_PROPOSALS } from "@/lib/constants";

// ─── Types ──────────────────────────────────────────────────────────────

/** Name of a sidebar icon. `components/layout/nav-icons.tsx` maps each key to a lucide component. */
export type NavIconKey =
  | "dashboard" | "sparkles" | "report" | "users" | "trending" | "folder" | "check" | "calendarDays" | "calendar"
  | "flame" | "receipt" | "file" | "cart" | "wallet" | "clipboard" | "sheet" | "clock" | "umbrella" | "shield"
  | "userCog" | "settings" | "bell" | "user" | "lightbulb" | "fileCheck";

export type PortalMode = "admin" | "employee";

export type FeatureFlagKey = "hawanHub" | "proposals";
export type FeatureFlags = Readonly<Record<FeatureFlagKey, boolean>>;
export const FEATURE_FLAGS: FeatureFlags = { hawanHub: ENABLE_HAWAN_HUB, proposals: ENABLE_PROPOSALS };

export type NavGroupId = "overview" | "operations" | "finance" | "people" | "configuration" | "account";

export const NAV_GROUP_LABELS: Readonly<Record<NavGroupId, string>> = {
  overview: "Overview",
  operations: "Operations & CRM",
  finance: "Finance & Docs",
  people: "People & HR",
  configuration: "Configuration",
  account: "Account",
};

const NAV_GROUP_ORDER: readonly NavGroupId[] = ["overview", "operations", "finance", "people", "configuration", "account"];

export interface RouteAccess {
  /** Open to anyone holding ANY of these modules (the Super Admin always passes). Omit: every signed-in user. */
  modules?: readonly string[];
  /** Modules that open the route only for a manager-class `systemRole`: the API lets those in without `modules`. */
  managerModules?: readonly string[];
  /** Manager-class accounts only (the server's exact role list), plus the Super Admin. */
  manager?: boolean;
  /** The Super Admin only. */
  superAdmin?: boolean;
  /** Feature flag. When the flag is off the route is treated as absent. */
  flag?: FeatureFlagKey;
}

export interface NavPlacement {
  group: NavGroupId;
  /** Sidebar text; defaults to the route label. */
  label?: string;
  /** Tailwind class for the icon; defaults to the route's `iconClass`. */
  iconClass?: string;
}

export interface RouteEntry {
  /** Stable id; `App.tsx` maps it to the page component. */
  id: string;
  /** wouter pattern (`:param` segments allowed). */
  path: string;
  label: string;
  icon: NavIconKey;
  iconClass?: string;
  access: RouteAccess;
  /** Where the route appears in the sidebar and command palette, per portal. Omit: not in a menu. */
  nav?: Partial<Record<PortalMode, NavPlacement>>;
}

/** The slice of the signed-in user the access rules read. `AppUser` satisfies it. */
export interface AccessUser {
  systemRole?: string | null;
  role?: string | null;
  allowedModules?: unknown;
  isDelegatedAdmin?: boolean | null;
  portalMode?: string | null;
}

// ─── The registry ───────────────────────────────────────────────────────
// Array order is the sidebar order inside each group (admin and employee menus are filtered subsets).

const FINANCE = "finance";
const REPORT_MODULES = ["reports", "attendance", "tasks"] as const;

export const ROUTES = [
  // Overview
  { id: "dashboard", path: "/dashboard", label: "Dashboard", icon: "dashboard", access: {}, nav: { admin: { group: "overview" } } },
  { id: "employee-dashboard", path: "/employee/dashboard", label: "Dashboard", icon: "dashboard", access: {}, nav: { employee: { group: "overview" } } },
  { id: "ai-command-centre", path: "/ai-command-centre", label: "AI Command Centre", icon: "sparkles", iconClass: "text-violet-600 dark:text-violet-400", access: { manager: true }, nav: { admin: { group: "overview" } } },
  { id: "daily-ops", path: "/daily-ops", label: "Daily Ops Report", icon: "report", iconClass: "text-primary", access: { manager: true }, nav: { admin: { group: "overview" } } },
  { id: "delivery-truth", path: "/delivery-truth", label: "Delivery Truth", icon: "fileCheck", iconClass: "text-emerald-700 dark:text-emerald-400", access: { modules: ["reports", "content", "projects"] }, nav: { admin: { group: "overview" } } },

  // Operations & CRM
  { id: "clients", path: "/clients", label: "Clients", icon: "users", access: { modules: ["clients"] }, nav: { admin: { group: "operations" } } },
  { id: "client-detail", path: "/clients/:id", label: "Client", icon: "users", access: { modules: ["clients"] } },
  { id: "employee-clients", path: "/employee/clients", label: "My Clients", icon: "users", access: { modules: ["clients"] }, nav: { employee: { group: "operations" } } },
  { id: "sales", path: "/sales", label: "Sales Funnel", icon: "trending", access: { modules: ["sales"] }, nav: { admin: { group: "operations" }, employee: { group: "operations" } } },
  { id: "employee-leads", path: "/employee/leads", label: "Sales Funnel", icon: "trending", access: { modules: ["sales"] } },
  { id: "projects", path: "/projects", label: "Projects", icon: "folder", access: { modules: ["projects"] }, nav: { admin: { group: "operations" } } },
  // Old links to one project (stored notifications, bookmarks); redirects to the list with that project open.
  { id: "project-detail", path: "/projects/:id", label: "Project", icon: "folder", access: {} },
  { id: "employee-projects", path: "/employee/projects", label: "My Projects", icon: "folder", access: { modules: ["projects"] }, nav: { employee: { group: "operations" } } },
  { id: "tasks", path: "/tasks", label: "Tasks", icon: "check", access: { modules: ["tasks"] }, nav: { admin: { group: "operations" } } },
  { id: "employee-tasks", path: "/employee/tasks", label: "My Tasks", icon: "check", access: { modules: ["tasks"] }, nav: { employee: { group: "operations" } } },
  { id: "workload", path: "/workload", label: "Team Workload", icon: "users", iconClass: "text-sky-700 dark:text-sky-400", access: { modules: ["tasks", "projects", "team"] }, nav: { admin: { group: "operations" } } },
  { id: "meetings", path: "/meetings", label: "Meetings", icon: "calendarDays", iconClass: "text-blue-600 dark:text-blue-400", access: { modules: ["meetings"], managerModules: ["time"] }, nav: { admin: { group: "operations" } } },
  { id: "employee-meetings", path: "/employee/meetings", label: "Meetings", icon: "calendarDays", iconClass: "text-blue-600 dark:text-blue-400", access: { modules: ["meetings"], managerModules: ["time"] }, nav: { employee: { group: "operations" } } },
  { id: "content", path: "/content", label: "Content Calendar", icon: "calendar", access: { modules: ["content"] }, nav: { admin: { group: "operations" } } },
  { id: "employee-content", path: "/employee/content-calendar", label: "Content Calendar", icon: "calendar", access: { modules: ["content"] }, nav: { employee: { group: "operations" } } },
  { id: "ideation", path: "/ideation", label: "Content Ideation", icon: "lightbulb", iconClass: "text-amber-700 dark:text-amber-400", access: { modules: ["ideation", "content"] }, nav: { admin: { group: "operations" }, employee: { group: "operations" } } },
  { id: "hawan", path: "/hawan", label: "Hawan Hub", icon: "flame", iconClass: "text-orange-700 dark:text-orange-400", access: { modules: ["content"], flag: "hawanHub" }, nav: { admin: { group: "operations" } } },

  // Finance & Docs
  { id: "invoices", path: "/invoices", label: "Invoices", icon: "receipt", access: { modules: ["invoices", "expenses", FINANCE] }, nav: { admin: { group: "finance" }, employee: { group: "finance", iconClass: "text-emerald-700 dark:text-emerald-400" } } },
  { id: "quotations", path: "/quotations", label: "Quotations", icon: "file", access: { modules: ["quotations", FINANCE] }, nav: { admin: { group: "finance" }, employee: { group: "finance", iconClass: "text-sky-700 dark:text-sky-400" } } },
  { id: "purchase-orders", path: "/purchase-orders", label: "Purchase Orders", icon: "cart", access: { modules: ["purchaseOrders", "purchase_orders", "vendors", FINANCE] }, nav: { admin: { group: "finance" }, employee: { group: "finance", iconClass: "text-violet-600 dark:text-violet-400" } } },
  { id: "expenses", path: "/expenses", label: "Expenses & Spends", icon: "wallet", iconClass: "text-amber-700 dark:text-amber-400", access: { modules: ["expenses", "invoices", FINANCE] }, nav: { admin: { group: "finance" }, employee: { group: "finance" } } },
  { id: "vendors", path: "/vendors", label: "Vendors & Creators", icon: "users", iconClass: "text-indigo-400", access: { modules: ["vendors", "purchaseOrders", "purchase_orders", FINANCE] }, nav: { admin: { group: "finance" }, employee: { group: "finance" } } },
  { id: "proposals", path: "/proposals", label: "Proposals", icon: "clipboard", access: { modules: ["proposals", FINANCE], flag: "proposals" }, nav: { admin: { group: "finance" }, employee: { group: "finance" } } },
  { id: "excel-reports", path: "/excel-reports", label: "Excel Reports", icon: "sheet", iconClass: "text-green-700 dark:text-green-400", access: { modules: ["excelReports", "reports", FINANCE] }, nav: { admin: { group: "finance" }, employee: { group: "finance" } } },

  // People & HR
  { id: "performance-report", path: "/performance-report", label: "Performance Report", icon: "report", iconClass: "text-violet-600 dark:text-violet-400", access: { modules: REPORT_MODULES }, nav: { admin: { group: "people" } } },
  { id: "employee-performance-report", path: "/employee/performance-report", label: "Performance Report", icon: "report", iconClass: "text-violet-600 dark:text-violet-400", access: { modules: REPORT_MODULES }, nav: { employee: { group: "people" } } },
  { id: "work-reports", path: "/work-reports", label: "Work Reports", icon: "clipboard", iconClass: "text-primary", access: { modules: REPORT_MODULES }, nav: { admin: { group: "people" } } },
  { id: "employee-work-reports", path: "/employee/work-reports", label: "Work Reports", icon: "clipboard", iconClass: "text-primary", access: { modules: REPORT_MODULES }, nav: { employee: { group: "people" } } },
  { id: "attendance", path: "/attendance", label: "Attendance", icon: "clock", access: { modules: ["attendance"] }, nav: { admin: { group: "people" } } },
  { id: "employee-attendance", path: "/employee/attendance", label: "Attendance", icon: "clock", access: { modules: ["attendance"] }, nav: { employee: { group: "people" } } },
  { id: "payroll", path: "/payroll", label: "Payroll & Salaries", icon: "wallet", iconClass: "text-teal-700 dark:text-teal-400", access: { modules: ["payroll", "attendance", FINANCE] }, nav: { admin: { group: "people" }, employee: { group: "people", label: "My Payslips" } } },
  { id: "leaves", path: "/leaves", label: "Leave Management", icon: "umbrella", access: { modules: ["leaves", "leave"] }, nav: { admin: { group: "people" } } },
  { id: "employee-leave", path: "/employee/leave", label: "Leave Management", icon: "umbrella", access: { modules: ["leaves", "leave"] }, nav: { employee: { group: "people" } } },
  { id: "approvals", path: "/approvals", label: "Approval Centre", icon: "shield", iconClass: "text-primary", access: {}, nav: { admin: { group: "people" } } },
  { id: "users", path: "/users", label: "Team & Roles", icon: "userCog", access: { modules: ["team", "users"] }, nav: { admin: { group: "people" }, employee: { group: "people" } } },

  // Configuration
  { id: "settings", path: "/settings", label: "Settings", icon: "settings", access: { modules: ["settings"] }, nav: { admin: { group: "configuration" }, employee: { group: "configuration" } } },

  // Account
  { id: "notifications", path: "/notifications", label: "Notifications", icon: "bell", access: {} },
  { id: "employee-notifications", path: "/employee/notifications", label: "Notifications", icon: "bell", access: {}, nav: { employee: { group: "account" } } },
  { id: "employee-profile", path: "/employee/profile", label: "Profile Settings", icon: "user", access: {}, nav: { employee: { group: "account", label: "Profile" } } },
] as const satisfies readonly RouteEntry[];

/** Every route id; `App.tsx` must provide a page for each. */
export type RouteId = (typeof ROUTES)[number]["id"];

// ─── Matching ───────────────────────────────────────────────────────────

export interface RouteMatch {
  entry: RouteEntry;
  params: Record<string, string>;
}

function splitPath(path: string): string[] {
  return path.split("?")[0].split("#")[0].split("/").filter(Boolean);
}

/** Find the registry entry for a location (exact path; `:param` segments capture). A trailing slash is ignored. */
export function matchRoute(location: string, routes: readonly RouteEntry[] = ROUTES): RouteMatch | null {
  const parts = splitPath(location);
  for (const entry of routes) {
    const pattern = splitPath(entry.path);
    if (pattern.length !== parts.length) continue;
    const params: Record<string, string> = {};
    let ok = true;
    for (let i = 0; i < pattern.length; i++) {
      if (pattern[i].startsWith(":")) {
        try {
          params[pattern[i].slice(1)] = decodeURIComponent(parts[i]);
        } catch {
          params[pattern[i].slice(1)] = parts[i];
        }
      } else if (pattern[i] !== parts[i]) {
        ok = false;
        break;
      }
    }
    if (ok) return { entry, params };
  }
  return null;
}

// ─── Access ─────────────────────────────────────────────────────────────

/** Roles that sign in to the full (admin) portal; everyone else gets the employee portal. Same list as the login page. */
const ADMIN_PORTAL_ROLES: ReadonlySet<string> = new Set(["SUPER_ADMIN", "ADMIN", "MANAGER", "ACCOUNT_MANAGER", "FINANCE_EXECUTIVE"]);

function roleOf(user: AccessUser | null | undefined): string {
  return String(user?.systemRole || user?.role || "");
}

/** True for the accounts that land on the admin portal after sign-in. */
export function isAdminPortalUser(user: AccessUser | null | undefined): boolean {
  if (!user) return false;
  if (ADMIN_PORTAL_ROLES.has(roleOf(user))) return true;
  return Boolean(user.isDelegatedAdmin) && user.portalMode === "MODE_2";
}

/** The sidebar the user sees at `location`: employee pages always use the employee menu, other pages follow the account. */
export function shellMode(user: AccessUser | null | undefined, location: string): PortalMode {
  if (location === "/employee" || location.startsWith("/employee/")) return "employee";
  return isAdminPortalUser(user) ? "admin" : "employee";
}

/** Where "home" is for the account. */
export function homePath(user: AccessUser | null | undefined): string {
  return isAdminPortalUser(user) ? "/dashboard" : "/employee/dashboard";
}

/** Exact-role manager check, the same rule the daily-ops and AI-ops routes apply on the server. */
export function isManagerClass(user: AccessUser | null | undefined): boolean {
  if (!user) return false;
  return isSuperAdminRole(user.systemRole) || isSuperAdminRole(user.role) ||
    isManagerRole(user.systemRole) || isManagerRole(user.role);
}

/** Is the route switched on (feature flag)? */
export function isRouteEnabled(entry: RouteEntry, flags: FeatureFlags = FEATURE_FLAGS): boolean {
  return !entry.access.flag || flags[entry.access.flag];
}

/**
 * May this user open this route? `user` null means signed out, which never has access.
 * Order: feature flag, Super-Admin-only, Super Admin passes, manager-only, then module grants.
 */
export function canAccessRoute(
  user: AccessUser | null | undefined,
  entry: RouteEntry,
  flags: FeatureFlags = FEATURE_FLAGS,
): boolean {
  if (!user) return false;
  if (!isRouteEnabled(entry, flags)) return false;
  const { access } = entry;
  const superAdmin = isSuperAdminRole(user.systemRole ?? user.role);
  if (access.superAdmin) return superAdmin;
  if (superAdmin) return true;
  if (access.manager && !isManagerClass(user)) return false;
  if (!access.modules || access.modules.length === 0) return true;
  if (access.modules.some((module) => hasModuleAccess(user, module))) return true;
  return isManagerRole(user.systemRole) && (access.managerModules ?? []).some((module) => hasModuleAccess(user, module));
}

// ─── Navigation ─────────────────────────────────────────────────────────

export interface NavItem {
  path: string;
  label: string;
  icon: NavIconKey;
  iconClass?: string;
  group: NavGroupId;
}

export interface NavGroup {
  id: NavGroupId;
  label: string;
  items: NavItem[];
}

/** Sidebar groups for a portal: only routes the user may open, empty groups dropped. */
export function buildNav(
  user: AccessUser | null | undefined,
  mode: PortalMode,
  flags: FeatureFlags = FEATURE_FLAGS,
  routes: readonly RouteEntry[] = ROUTES,
): NavGroup[] {
  const byGroup = new Map<NavGroupId, NavItem[]>();
  for (const entry of routes) {
    const placement = entry.nav?.[mode];
    if (!placement || !canAccessRoute(user, entry, flags)) continue;
    const items = byGroup.get(placement.group) ?? [];
    items.push({
      path: entry.path,
      label: placement.label ?? entry.label,
      icon: entry.icon,
      iconClass: placement.iconClass ?? entry.iconClass,
      group: placement.group,
    });
    byGroup.set(placement.group, items);
  }
  return NAV_GROUP_ORDER.filter((id) => byGroup.has(id)).map((id) => ({
    id,
    label: NAV_GROUP_LABELS[id],
    items: byGroup.get(id)!,
  }));
}

/** Heading for the top bar: the registry label of the page, or "Dashboard" for an unknown path. */
export function pageLabel(location: string): string {
  return matchRoute(location)?.entry.label ?? "Dashboard";
}

// ─── Deep links ─────────────────────────────────────────────────────────

/** The parts of a stored notification that say what it is about. */
export interface NotificationRef {
  type?: string | null;
  referenceType?: string | null;
  referenceId?: string | null;
  actionUrl?: string | null;
}

/** The page (and record) a notification opens, or null when it is not about anything that has a page. */
export function notificationTarget(item: NotificationRef, user: AccessUser | null | undefined): string | null {
  const kind = String(item.referenceType || item.type || "").toUpperCase();
  const staff = !isAdminPortalUser(user);
  const open = (path: string, param = "id") =>
    item.referenceId ? `${path}?${param}=${encodeURIComponent(item.referenceId)}` : path;
  // Approval notices carry the type of the thing to approve, but are dealt with in the Approval Centre.
  if (item.actionUrl === "/approvals") return "/approvals";
  if (kind.includes("WORK_REPORT")) return open(staff ? "/employee/work-reports" : "/work-reports", "reportId");
  if (kind.includes("DAILY_OPS")) return "/daily-ops";
  if (kind.includes("ATTENDANCE_CORRECTION")) return open(staff ? "/employee/attendance" : "/attendance", "correction");
  if (kind.includes("OVERTIME")) return staff ? "/employee/attendance" : "/attendance";
  if (kind.includes("TASK")) return open(staff && !isManagerClass(user) ? "/employee/tasks" : "/tasks");
  if (kind.includes("PROJECT")) return open(staff ? "/employee/projects" : "/projects");
  if (kind.includes("MEETING")) return open(staff ? "/employee/meetings" : "/meetings");
  if (kind.includes("LEAVE")) return open(staff ? "/employee/leave" : "/leaves");
  if (kind.includes("CONTENT")) return open("/content", "postId");
  if (kind.includes("IDEATION")) return "/ideation";
  return item.actionUrl && matchRoute(item.actionUrl) ? item.actionUrl : null;
}

/** A link to one meeting: open to every signed-in user, because the server shows it to its invitees only. */
export function invitedMeetingId(path: string): string | null {
  const [pathname, search = ""] = path.split("?");
  const entry = matchRoute(pathname)?.entry.id;
  if (entry !== "meetings" && entry !== "employee-meetings") return null;
  return new URLSearchParams(search).get("id");
}

/** May the user open this in-app link? */
export function canOpenPath(user: AccessUser | null | undefined, path: string): boolean {
  const match = matchRoute(path);
  if (!match || !user) return false;
  return canAccessRoute(user, match.entry) || invitedMeetingId(path) !== null;
}

/**
 * Where to go after signing in: the page the person asked for, or null to stay on their home page. Only in-app
 * paths the user may open are accepted (never an external URL).
 */
export function returnPathAfterLogin(next: string | null | undefined, user: AccessUser | null | undefined): string | null {
  if (!next || !next.startsWith("/") || next.startsWith("//") || next.includes("\\")) return null;
  const pathname = next.split("?")[0];
  if (pathname === "/dashboard" || pathname === "/employee/dashboard") return null;
  return canOpenPath(user, next) ? next : null;
}
