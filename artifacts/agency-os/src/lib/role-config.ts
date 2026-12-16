/** Display labels and badge colours for system roles, shared by the Team page and the Access panel. */
export const ROLE_CONFIG: Record<string, { label: string; className: string }> = {
  SUPER_ADMIN: { label: "Super Admin", className: "bg-violet-100 text-violet-700 dark:bg-violet-500/15 dark:text-violet-300" },
  MANAGER: { label: "Manager", className: "bg-blue-100 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300" },
  ACCOUNT_MANAGER: { label: "Account Manager", className: "bg-indigo-100 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300" },
  DESIGNER: { label: "Designer", className: "bg-pink-100 text-pink-700 dark:bg-pink-500/15 dark:text-pink-300" },
  SALES_EXECUTIVE: { label: "Sales Executive", className: "bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300" },
  DEVELOPER: { label: "Developer", className: "bg-cyan-100 text-cyan-700 dark:bg-cyan-500/15 dark:text-cyan-300" },
  FINANCE_EXECUTIVE: { label: "Finance", className: "bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300" },
  HR: { label: "HR", className: "bg-orange-100 text-orange-700 dark:bg-orange-500/15 dark:text-orange-300" },
  ADMIN: { label: "Admin", className: "bg-violet-100 text-violet-700 dark:bg-violet-500/15 dark:text-violet-300" },
  CREATIVE_STRATEGIST: { label: "Creative Strategist", className: "bg-fuchsia-100 text-fuchsia-700 dark:bg-fuchsia-500/15 dark:text-fuchsia-300" },
  CONTENT_CREATOR: { label: "Content Creator", className: "bg-rose-100 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300" },
  EMPLOYEE: { label: "Employee", className: "bg-slate-100 text-slate-700 dark:bg-slate-500/15 dark:text-slate-300" },
  CLIENT: { label: "Client", className: "bg-slate-100 text-slate-700 dark:bg-slate-500/15 dark:text-slate-300" },
};

/** The role a new team member starts with: no manager-level powers until an admin grants them. */
export const DEFAULT_NEW_USER_ROLE = "EMPLOYEE";

/** Roles shown in the "Managers & admins" count. */
export const MANAGER_ADMIN_ROLES: readonly string[] = ["SUPER_ADMIN", "ADMIN", "MANAGER"];

/** "PROJECT_COORDINATOR" -> "Project Coordinator" for roles without a configured label. */
export function titleCaseRole(role: string): string {
  return role.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

export function roleLabelFor(role: string | null | undefined): string {
  if (!role) return ROLE_CONFIG[DEFAULT_NEW_USER_ROLE].label;
  return ROLE_CONFIG[role]?.label ?? titleCaseRole(role);
}
