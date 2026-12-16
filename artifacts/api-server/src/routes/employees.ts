import { Router } from "express";
import { db } from "@workspace/db";
import { employeesTable, usersTable } from "@workspace/db/schema";
import { eq } from "drizzle-orm";
import { asyncHandler } from "../lib/asyncHandler";
import { createError } from "../middleware/errorHandler";
import { requirePermission } from "../middleware/auth";
import { canSeeSensitivePay } from "../lib/payrollAccess";

const router = Router();

/**
 * Salary and emergency contact are HR data: only payroll managers or the employee themself may see them
 * (review 5.1-17 / B-29). Everyone else gets null for those fields.
 */
function redactEmployee<T extends { userId: string; salary?: unknown; emergencyContact?: unknown }>(req: any, row: T): T {
  if (canSeeSensitivePay(req, row.userId)) return { ...row, salary: salaryOrNull(row.salary) };
  return { ...row, salary: null, emergencyContact: null };
}

/**
 * users.monthly_salary defaults to 0, so 0 (or no value) means "no salary recorded". The API used to answer null for
 * those employees and clients check `salary == null`, so a missing salary is null again, never a made-up 0.
 */
export function salaryOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

// `salary` is served from users.monthly_salary, the single salary source payroll uses.
// employees.salary is deprecated and never written.
const employeeSelect = {
  id: employeesTable.id,
  userId: employeesTable.userId,
  employeeCode: employeesTable.employeeCode,
  designation: employeesTable.designation,
  joiningDate: employeesTable.joiningDate,
  salary: usersTable.monthlySalary,
  managerId: employeesTable.managerId,
  emergencyContact: employeesTable.emergencyContact,
  createdAt: employeesTable.createdAt,
  updatedAt: employeesTable.updatedAt,
  userName: usersTable.name,
  userEmail: usersTable.email,
  userRole: usersTable.role,
  userSystemRole: usersTable.systemRole,
  userDepartment: usersTable.department,
  userIsActive: usersTable.isActive,
};

/**
 * GET /api/employees
 * Returns all employee records joined with their corresponding user details.
 */
router.get("/", requirePermission("users.view"), asyncHandler(async (req, res) => {
  const rows = await db
    .select(employeeSelect)
    .from(employeesTable)
    .innerJoin(usersTable, eq(employeesTable.userId, usersTable.id));

  return res.json(rows.map((row) => redactEmployee(req, row)));
}));

/**
 * GET /api/employees/:id
 * Returns a specific employee record by ID or userId.
 */
router.get("/:id", requirePermission("users.view"), asyncHandler(async (req, res) => {
  const targetId = req.params.id as string;

  const [byId] = await db
    .select(employeeSelect)
    .from(employeesTable)
    .innerJoin(usersTable, eq(employeesTable.userId, usersTable.id))
    .where(eq(employeesTable.id, targetId));

  if (byId) return res.json(redactEmployee(req, byId));

  // Fall back to searching by userId
  const [byUserId] = await db
    .select(employeeSelect)
    .from(employeesTable)
    .innerJoin(usersTable, eq(employeesTable.userId, usersTable.id))
    .where(eq(employeesTable.userId, targetId));

  if (!byUserId) throw createError("Employee not found", 404);
  return res.json(redactEmployee(req, byUserId));
}));

export default router;
