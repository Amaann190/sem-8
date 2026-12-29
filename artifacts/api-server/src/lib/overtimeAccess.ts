import type { NextFunction, Request, RequestHandler, Response } from "express";
import { hasPermission, isManagerRole, requirePermission } from "../middleware/auth";
import { tagGuard } from "../middleware/guardMeta";
import { isRootRequest } from "./payrollAccess";

/**
 * Who may approve or reject overtime (decisions.md, "Overtime approvers"):
 *  - the Super Admin / root,
 *  - any manager-class role (ADMIN, HR, MANAGER, FOUNDER, CEO, COO, DIRECTOR and the rest of the app's manager
 *    role set in middleware/auth.ts) or a delegated admin,
 *  - anyone holding attendance.manage (an RBAC grant, or the "attendance" module configured on their account).
 * Never their own overtime (checked on the row). The web app asks GET /api/attendance/overtime/access, which runs
 * this same function, so the Approve/Reject buttons are shown to exactly this set.
 *
 * Call it after requirePermission(...) has run (it reads the request context that middleware sets).
 */
export function canApproveOvertime(req: Request): boolean {
  const r = req as any;
  if (isRootRequest(req)) return true;
  if (r.userIsDelegatedAdmin) return true;
  if (isManagerRole(r.userSystemRole) || isManagerRole(r.userRoleText)) return true;
  if (hasPermission(req, "attendance.manage")) return true;
  const configured: unknown = r.userConfiguredModules;
  return Array.isArray(configured) && configured.some((m) => String(m).trim().toLowerCase() === "attendance");
}

const denyUnlessOvertimeApprover: RequestHandler = tagGuard((req: Request, res: Response, next: NextFunction) => {
  if (!canApproveOvertime(req)) {
    return res.status(403).json({ error: "Forbidden: only a manager (or someone with attendance manage access) can review overtime" });
  }
  return next();
}, { kind: "check", name: "overtimeApprover" });

/** Every employee holds attendance.view; the approver rule above is what actually gates the action. */
export const requireOvertimeApprover: RequestHandler[] = [requirePermission("attendance.view"), denyUnlessOvertimeApprover];
