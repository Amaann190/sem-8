/**
 * The one list of modules an administrator can grant to a user, shared by the Team dialog (pages/users.tsx)
 * and the Access panel (components/UserAccessManagement.tsx).
 *
 * Ids are the canonical module keys the server enforces (MODULE_KEYS in @workspace/permissions, used by
 * api-server middleware/moduleAccess.ts and services/rbacService.ts). `ModuleKey` makes a typo or a
 * removed key a compile error. Labels and descriptions live here only.
 */
import { normalizeModuleKey, type ModuleKey } from "@workspace/permissions";

export interface GrantableModule {
  id: ModuleKey;
  label: string;
  desc: string;
  /** Only offered when the proposals feature flag is on. */
  flag?: "proposals";
}

export const GRANTABLE_MODULES: readonly GrantableModule[] = [
  { id: "clients", label: "Clients & Leads", desc: "Manage client profiles, contacts & accounts" },
  { id: "sales", label: "Sales & Pipelines", desc: "Access deal pipelines and sales tracking" },
  { id: "projects", label: "Projects", desc: "Create, edit, and oversee client projects" },
  { id: "tasks", label: "Tasks & Workflows", desc: "Assign, update, and manage task boards" },
  { id: "meetings", label: "Meetings & Schedule", desc: "Organize client meetings and team syncs" },
  { id: "content", label: "Content Ideation", desc: "Manage social posts and creative ideation" },
  { id: "finance", label: "Finance (all)", desc: "Invoices, quotations, purchase orders, expenses & vendors" },
  { id: "invoices", label: "Invoices", desc: "Create and track invoices and payments" },
  { id: "quotations", label: "Quotations", desc: "Create and send quotations" },
  { id: "purchaseOrders", label: "Purchase Orders", desc: "Raise and receive purchase orders" },
  { id: "proposals", label: "Proposals", desc: "Draft and share client proposals", flag: "proposals" },
  { id: "expenses", label: "Expenses", desc: "Record and approve expenses" },
  { id: "vendors", label: "Vendors", desc: "Manage vendors and influencers" },
  { id: "attendance", label: "Attendance", desc: "Mark and review attendance and overtime" },
  { id: "leaves", label: "Leaves Management", desc: "Request and approve leave" },
  { id: "reports", label: "Reports & Analytics", desc: "Work reports, performance and agency reports" },
  { id: "team", label: "Team & Roles", desc: "Manage team members and access controls" },
  { id: "settings", label: "System Settings", desc: "Configure global agency settings and parameters" },
];

/** The modules to offer, honouring the proposals feature flag. */
export function grantableModules(enableProposals: boolean): GrantableModule[] {
  return GRANTABLE_MODULES.filter((m) => m.flag !== "proposals" || enableProposals);
}

/** Display label for any module id (also legacy spellings such as `purchase_orders`); the id itself if unknown. */
export function moduleLabel(id: string): string {
  const key = normalizeModuleKey(id);
  return GRANTABLE_MODULES.find((m) => m.id === key)?.label ?? id;
}

/** True when `selected` (which may hold legacy spellings) contains the module. */
export function hasSelectedModule(selected: readonly string[] | null | undefined, id: string): boolean {
  const key = normalizeModuleKey(id);
  return (selected ?? []).some((m) => normalizeModuleKey(m) === key);
}

/** Add or remove a module, dropping every spelling of it when removing. Returns a new array. */
export function toggleModule(selected: readonly string[] | null | undefined, id: string): string[] {
  const key = normalizeModuleKey(id);
  const current = [...(selected ?? [])];
  if (hasSelectedModule(current, id)) return current.filter((m) => normalizeModuleKey(m) !== key);
  return [...current, key];
}
