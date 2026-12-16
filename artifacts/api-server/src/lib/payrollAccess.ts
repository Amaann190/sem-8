import type { NextFunction, Request, RequestHandler, Response } from "express";
import { hasPermission, requirePermission, type Permission } from "../middleware/auth";

/**
 * "Payroll manage": the only people who may see everyone's salary, bank and PAN details, finalize payroll
 * and approve overtime pay. Everyone else sees only their own payroll data.
 *
 * Granted to: Super Admin, delegated admins, the ADMIN / HR / finance-leadership roles below, or anyone
 * given the RBAC permission `payroll.manage`. Other manager-class roles (project managers, leads, account
 * managers) are NOT payroll managers; the old behaviour of letting them (and any `finance` module holder)
 * see salary, IFSC and PAN was review finding 5.1-17 / B-29.
 */
const PAYROLL_MANAGER_ROLES: ReadonlySet<string> = new Set([
  "SUPER_ADMIN",
  "ADMIN",
  "HR",
  "FOUNDER",
  "CEO",
  "COO",
  "DIRECTOR",
]);

function norm(v: unknown): string {
  return String(v ?? "").trim().toUpperCase().replace(/[\s-]+/g, "_");
}

/** True when the request (already passed through requirePermission) belongs to a payroll manager. */
export function canManagePayroll(req: Request): boolean {
  const r = req as any;
  if (r.userIsDelegatedAdmin) return true;
  if (PAYROLL_MANAGER_ROLES.has(norm(r.userSystemRole)) || PAYROLL_MANAGER_ROLES.has(norm(r.userRoleText))) return true;
  return hasPermission(req, "payroll.manage" as Permission);
}

/** Salary, bank, PAN and IFSC are visible to payroll managers and to the employee themself. */
export function canSeeSensitivePay(req: Request, rowUserId: string): boolean {
  return rowUserId === (req as any).userId || canManagePayroll(req);
}

/** Only a Super Admin may reopen a finalized payroll month. */
export function isRootRequest(req: Request): boolean {
  const r = req as any;
  return norm(r.userSystemRole) === "SUPER_ADMIN" || norm(r.userRoleText) === "SUPER_ADMIN";
}

const denyUnlessPayrollManager: RequestHandler = (req: Request, res: Response, next: NextFunction) => {
  if (!canManagePayroll(req)) {
    return res.status(403).json({ error: "Forbidden: payroll manage access is required" });
  }
  return next();
};

/**
 * Base permission for payroll read access. Every employee holds attendance.view; what they can actually
 * see is decided per row (own data, or everything for payroll managers).
 */
export const PAYROLL_BASE_PERMISSION: Permission = "attendance.view";

/** Middleware chain: signed-in user (loads the role context) who is a payroll manager. */
export const requirePayrollManage: RequestHandler[] = [requirePermission(PAYROLL_BASE_PERMISSION), denyUnlessPayrollManager];

const denyUnlessRoot: RequestHandler = (req: Request, res: Response, next: NextFunction) => {
  if (!isRootRequest(req)) {
    return res.status(403).json({ error: "Forbidden: only a Super Admin can do this" });
  }
  return next();
};

export const requireRootOnly: RequestHandler[] = [requirePermission(PAYROLL_BASE_PERMISSION), denyUnlessRoot];

/** Keeps the last four characters: "••••1234". */
export function maskTail(value: unknown): string {
  const s = String(value ?? "");
  return s ? `••••${s.slice(-4)}` : "";
}
