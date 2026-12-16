/** Display labels and badge colours for system roles, shared by the Team page and the Access panel. */
export const ROLE_CONFIG: Record<string, { label: string; className: string }> = {
  SUPER_ADMIN: { label: "Super Admin", className: "bg-violet-100 text-violet-700" },
  MANAGER: { label: "Manager", className: "bg-blue-100 text-blue-700" },
  ACCOUNT_MANAGER: { label: "Account Manager", className: "bg-indigo-100 text-indigo-700" },
  DESIGNER: { label: "Designer", className: "bg-pink-100 text-pink-700" },
  SALES_EXECUTIVE: { label: "Sales Executive", className: "bg-emerald-100 text-emerald-700" },
  DEVELOPER: { label: "Developer", className: "bg-cyan-100 text-cyan-700" },
  FINANCE_EXECUTIVE: { label: "Finance", className: "bg-amber-100 text-amber-700" },
  HR: { label: "HR", className: "bg-orange-100 text-orange-700" },
  ADMIN: { label: "Admin", className: "bg-violet-100 text-violet-700" },
  CREATIVE_STRATEGIST: { label: "Creative Strategist", className: "bg-fuchsia-100 text-fuchsia-700" },
  CONTENT_CREATOR: { label: "Content Creator", className: "bg-rose-100 text-rose-700" },
  EMPLOYEE: { label: "Employee", className: "bg-slate-100 text-slate-700" },
  CLIENT: { label: "Client", className: "bg-slate-100 text-slate-700" },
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
