import { Router, type Request } from "express";
import { db } from "@workspace/db";
import {
  usersTable,
  attendanceCorrectionsTable,
  agencySettingsTable,
  payrollRunsTable,
  payslipsTable,
  auditLogsTable,
} from "@workspace/db/schema";
import { and, count, desc, eq, inArray, like } from "drizzle-orm";
import { escapeHtml, sendSandboxedHtml } from "../lib/htmlSafety";
import { isValidUUID } from "../lib/validation";
import { asyncHandler } from "../lib/asyncHandler";
import { createError } from "../middleware/errorHandler";
import { requirePermission } from "../middleware/auth";
import { logger } from "../lib/logger";
import { parseMonth, PAYROLL_NOTES, round2 } from "../lib/payroll-calc";
import {
  computeMonthPayroll,
  currentMonthIST,
  getRun,
  lockPayrollMonth,
  todayIST,
  toApiRow,
  type PayrollEmployeeRow,
} from "../lib/payroll-service";
import {
  canManagePayroll,
  canSeeSensitivePay,
  isRootRequest,
  maskTail,
  PAYROLL_BASE_PERMISSION,
  requirePayrollManage,
  requireRootOnly,
} from "../lib/payrollAccess";
import { parsePayDetailsInput, toPayDetails, writePayAudit, type PayDetails, type PayDetailsField } from "../lib/payDetails";
import { isProtectedAccount } from "../lib/userGuards";
import { validateBody } from "../middleware/validate";
import { ReopenPayrollRunBody, UpdatePayDetailsBody } from "@workspace/api-zod";

const router = Router();

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** Reads and validates ?month=YYYY-MM (defaults to the current IST month). */
function readMonth(value: unknown): string {
  const month = value === undefined || value === null || value === "" ? currentMonthIST() : value;
  if (typeof month !== "string" || !parseMonth(month)) {
    throw createError("Invalid month format. Expected YYYY-MM", 400, undefined, "month");
  }
  return month;
}

function runToApi(run: typeof payrollRunsTable.$inferSelect | null, month: string) {
  if (!run) return { month, status: "NONE", finalized: false, run: null as null };
  return {
    month: run.month,
    status: run.status,
    finalized: run.status === "FINALIZED",
    finalizedBy: run.finalizedBy,
    finalizedAt: run.finalizedAt?.toISOString() ?? null,
    reopenedBy: run.reopenedBy,
    reopenedAt: run.reopenedAt?.toISOString() ?? null,
    reopenReason: run.reopenReason,
    employeeCount: run.employeeCount,
    workingDays: run.workingDays,
    totalGross: run.totalGross,
    totalNet: run.totalNet,
    run: {
      id: run.id,
      month: run.month,
      status: run.status,
      finalizedBy: run.finalizedBy,
      finalizedAt: run.finalizedAt?.toISOString() ?? null,
      reopenedBy: run.reopenedBy,
      reopenedAt: run.reopenedAt?.toISOString() ?? null,
    },
  };
}

function snapshotDivisor(detail: unknown): number | undefined {
  const v = detail && typeof detail === "object" ? (detail as Record<string, unknown>).payDivisorDays : undefined;
  return typeof v === "number" ? v : undefined;
}

function snapshotToApiRow(p: typeof payslipsTable.$inferSelect) {
  return toApiRow(
    { userId: p.userId, name: p.employeeName, email: p.employeeEmail, role: null, designation: p.designation },
    {
      monthlySalary: p.monthlySalary,
      workingDays: p.workingDays,
      totalDaysInMonth: p.totalDaysInMonth,
      presentDays: p.presentDays,
      halfDays: p.halfDays,
      paidLeaveDays: p.paidLeaveDays,
      unpaidLeaveDays: p.unpaidLeaveDays,
      absentDays: p.absentDays,
      lopDays: p.lopDays,
      perDayRate: p.perDayRate,
      payDivisorDays: snapshotDivisor(p.detail),
      hourlyRate: p.hourlyRate,
      lopAmount: p.lopAmount,
      overtimeHours: p.overtimeHours,
      overtimePay: p.overtimePay,
      gross: p.gross,
      net: p.net,
    },
    true,
  );
}

function liveToApiRow(r: PayrollEmployeeRow, totalDaysInMonth: number) {
  return toApiRow(r, { ...r.calc, totalDaysInMonth }, false);
}

interface Identifiers {
  bankAccountNo: string | null;
  bankIfsc: string | null;
  panNumber: string | null;
}

async function loadIdentifiers(userIds: string[], executor: typeof db = db): Promise<Map<string, Identifiers>> {
  const map = new Map<string, Identifiers>();
  if (userIds.length === 0) return map;
  const rows = await executor
    .select({
      id: usersTable.id,
      bankAccountNo: usersTable.bankAccountNo,
      bankIfsc: usersTable.bankIfsc,
      panNumber: usersTable.panNumber,
    })
    .from(usersTable)
    .where(inArray(usersTable.id, userIds));
  for (const r of rows) map.set(r.id, r);
  return map;
}

/**
 * Where a finalized payslip was paid to, saved in its `detail` (account already masked). Later changes to the
 * employee's bank or PAN must not alter it. Null for payslips finalized before this was saved.
 */
function snapshotIdentifiers(detail: unknown): Identifiers | null {
  const v = detail && typeof detail === "object" ? (detail as Record<string, unknown>).identifiers : undefined;
  return v && typeof v === "object" ? (v as Identifiers) : null;
}

/** Bank account is always masked; IFSC and PAN only for payroll managers or the employee themself. */
function withIdentifiers<T extends { userId: string }>(req: Request, row: T, ids: Identifiers | undefined) {
  const full = canSeeSensitivePay(req, row.userId);
  return {
    ...row,
    bankAccountNo: ids?.bankAccountNo ? maskTail(ids.bankAccountNo) : "Not provided",
    bankIfsc: ids?.bankIfsc ? (full ? ids.bankIfsc : maskTail(ids.bankIfsc)) : "N/A",
    panNumber: ids?.panNumber ? (full ? ids.panNumber : maskTail(ids.panNumber)) : "N/A",
  };
}

/** Attendance corrections of the month nobody has decided yet: they cannot be approved once it is finalized. */
async function countPendingCorrections(month: string): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(attendanceCorrectionsTable)
    .where(and(eq(attendanceCorrectionsTable.status, "PENDING"), like(attendanceCorrectionsTable.date, `${month}-%`)));
  return row.n;
}

async function writeAudit(actorId: string, action: string, month: string, reason: string | null, details: Record<string, unknown>) {
  try {
    const [actor] = await db.select({ name: usersTable.name }).from(usersTable).where(eq(usersTable.id, actorId));
    await db.insert(auditLogsTable).values({
      adminUserId: actorId,
      adminUserName: actor?.name ?? null,
      targetUserId: actorId,
      targetUserName: actor?.name ?? null,
      action,
      reason,
      details: JSON.stringify({ month, ...details }),
    });
  } catch (err) {
    logger.error({ err, action, month }, "Failed to write payroll audit log");
  }
}

// GET /api/payroll/summary?month=YYYY-MM — monthly payroll register.
// A finalized month returns the saved snapshot; otherwise it is computed live.
router.get("/summary", requirePermission(PAYROLL_BASE_PERMISSION), asyncHandler(async (req, res) => {
  const month = readMonth(req.query.month);
  const info = parseMonth(month)!;
  const requesterId = (req as any).userId as string;
  const manager = canManagePayroll(req);

  const run = await getRun(db, month);
  let employees: ReturnType<typeof toApiRow>[];
  let workingDays: number;
  const savedIds = new Map<string, Identifiers>();

  if (run?.status === "FINALIZED") {
    const filters = [eq(payslipsTable.runId, run.id)];
    if (!manager) filters.push(eq(payslipsTable.userId, requesterId));
    const slips = await db.select().from(payslipsTable).where(and(...filters));
    slips.sort((a, b) => a.employeeName.localeCompare(b.employeeName));
    employees = slips.map(snapshotToApiRow);
    for (const s of slips) {
      const ids = snapshotIdentifiers(s.detail);
      if (ids) savedIds.set(s.userId, ids);
    }
    workingDays = run.workingDays ?? slips[0]?.workingDays ?? 0;
  } else {
    const live = await computeMonthPayroll(db, month, manager ? {} : { userIds: [requesterId] });
    employees = live.rows.map((r) => liveToApiRow(r, live.totalDaysInMonth));
    workingDays = live.workingDays;
  }

  const idMap = await loadIdentifiers(employees.map((e) => e.userId));
  const withIds = employees.map((e) => withIdentifiers(req, e, savedIds.get(e.userId) ?? idMap.get(e.userId)));
  const sum = (pick: (e: (typeof withIds)[number]) => number) => round2(withIds.reduce((acc, e) => acc + pick(e), 0));

  return res.json({
    month,
    canManage: manager,
    finalized: run?.status === "FINALIZED",
    runStatus: run?.status ?? "NONE",
    finalizedAt: run?.finalizedAt?.toISOString() ?? null,
    workingDaysInMonth: workingDays,
    totalDaysInMonth: info.daysInMonth,
    employeeCount: withIds.length,
    // Payroll managers only: the page warns about these before the month is finalized.
    ...(manager ? { pendingCorrections: await countPendingCorrections(month) } : {}),
    totalOutflow: sum((e) => e.net),
    totalGrossPayout: sum((e) => e.gross),
    totalLopAmount: sum((e) => e.lopAmount),
    totalOvertimePay: sum((e) => e.overtimePay),
    notes: [...PAYROLL_NOTES],
    employees: withIds,
  });
}));

// GET /api/payroll/runs?month=YYYY-MM — run status for a month, or the list of runs
router.get("/runs", requirePayrollManage, asyncHandler(async (req, res) => {
  if (req.query.month !== undefined && req.query.month !== "") {
    const month = readMonth(req.query.month);
    return res.json(runToApi(await getRun(db, month), month));
  }
  const runs = await db.select().from(payrollRunsTable).orderBy(desc(payrollRunsTable.month)).limit(60);
  return res.json({ runs: runs.map((r) => runToApi(r, r.month)) });
}));

// POST /api/payroll/runs/:month/finalize — save the month's payslips (payroll manage)
router.post("/runs/:month/finalize", requirePayrollManage, asyncHandler(async (req, res) => {
  const month = readMonth(req.params.month);
  const info = parseMonth(month)!;
  if (todayIST() <= info.endDate) {
    throw createError(`${month} has not ended yet; payroll can be finalized after ${info.endDate}`, 400, "MONTH_NOT_ENDED", "month");
  }
  const actorId = (req as any).userId as string;

  const result = await db.transaction(async (tx) => {
    const executor = tx as unknown as typeof db;
    await lockPayrollMonth(executor, month);
    // The unique month index makes concurrent finalizes serialize on this row.
    await executor.insert(payrollRunsTable).values({ month }).onConflictDoNothing({ target: payrollRunsTable.month });
    const [run] = await executor.select().from(payrollRunsTable).where(eq(payrollRunsTable.month, month)).for("update");
    if (run.status === "FINALIZED") {
      throw createError(`Payroll for ${month} is already finalized. A Super Admin must reopen it first.`, 409, "ALREADY_FINALIZED");
    }

    const calc = await computeMonthPayroll(executor, month);
    if (calc.rows.length === 0) {
      // Nothing to pay: finalizing would lock overtime approvals for the month for no payslips.
      throw createError(`There are no employees to pay for ${month}, so it cannot be finalized`, 400, "NO_PAYROLL_ROWS", "month");
    }
    const idMap = await loadIdentifiers(calc.rows.map((r) => r.userId), executor);
    const identifiersOf = (userId: string): Identifiers => {
      const ids = idMap.get(userId);
      return {
        bankAccountNo: ids?.bankAccountNo ? maskTail(ids.bankAccountNo) : null,
        bankIfsc: ids?.bankIfsc ?? null,
        panNumber: ids?.panNumber ?? null,
      };
    };
    await executor.delete(payslipsTable).where(eq(payslipsTable.runId, run.id));
    if (calc.rows.length > 0) {
      await executor.insert(payslipsTable).values(
        calc.rows.map((r) => ({
          runId: run.id,
          month,
          userId: r.userId,
          employeeName: r.name,
          employeeEmail: r.email,
          designation: r.designation || r.role || null,
          monthlySalary: r.calc.monthlySalary,
          workingDays: r.calc.workingDays,
          totalDaysInMonth: r.calc.totalDaysInMonth,
          presentDays: r.calc.presentDays,
          halfDays: r.calc.halfDays,
          paidLeaveDays: r.calc.paidLeaveDays,
          unpaidLeaveDays: r.calc.unpaidLeaveDays,
          absentDays: r.calc.absentDays,
          lopDays: r.calc.lopDays,
          perDayRate: r.calc.perDayRate,
          hourlyRate: r.calc.hourlyRate,
          lopAmount: r.calc.lopAmount,
          overtimeHours: r.calc.overtimeHours,
          overtimePay: r.calc.overtimePay,
          gross: r.calc.gross,
          net: r.calc.net,
          detail: { ...r.calc.detail, pendingOvertimeHours: r.calc.pendingOvertimeHours, payDivisorDays: r.calc.payDivisorDays, identifiers: identifiersOf(r.userId) } as Record<string, unknown>,
        })),
      );
    }
    const totalGross = round2(calc.rows.reduce((a, r) => a + r.calc.gross, 0));
    const totalNet = round2(calc.rows.reduce((a, r) => a + r.calc.net, 0));
    const now = new Date();
    const [updated] = await executor
      .update(payrollRunsTable)
      .set({
        status: "FINALIZED",
        workingDays: calc.workingDays,
        employeeCount: calc.rows.length,
        totalGross,
        totalNet,
        finalizedBy: actorId,
        finalizedAt: now,
        updatedAt: now,
      })
      .where(eq(payrollRunsTable.id, run.id))
      .returning();
    return updated;
  });

  await writeAudit(actorId, "PAYROLL_FINALIZED", month, null, {
    employeeCount: result.employeeCount,
    totalNet: result.totalNet,
  });
  return res.json(runToApi(result, month));
}));

// POST /api/payroll/runs/:month/reopen — root only; the month becomes a live DRAFT again
router.post("/runs/:month/reopen", requireRootOnly, validateBody(ReopenPayrollRunBody), asyncHandler(async (req, res) => {
  const month = readMonth(req.params.month);
  const actorId = (req as any).userId as string;
  const reason = typeof req.body?.reason === "string" ? req.body.reason.trim().slice(0, 500) || null : null;

  const run = await getRun(db, month);
  if (!run) throw createError(`No payroll run exists for ${month}`, 404);
  if (run.status !== "FINALIZED") throw createError(`Payroll for ${month} is not finalized`, 409);

  const now = new Date();
  const [updated] = await db
    .update(payrollRunsTable)
    .set({ status: "DRAFT", reopenedBy: actorId, reopenedAt: now, reopenReason: reason, updatedAt: now })
    .where(and(eq(payrollRunsTable.id, run.id), eq(payrollRunsTable.status, "FINALIZED")))
    .returning();
  if (!updated) throw createError(`Payroll for ${month} is not finalized`, 409);

  await writeAudit(actorId, "PAYROLL_REOPENED", month, reason, {
    previousFinalizedBy: run.finalizedBy,
    previousFinalizedAt: run.finalizedAt?.toISOString() ?? null,
    previousTotalNet: run.totalNet,
  });
  logger.warn({ month, actorId }, "Payroll month reopened");
  return res.json(runToApi(updated, month));
}));

const PAY_COLUMNS = {
  id: usersTable.id,
  name: usersTable.name,
  systemRole: usersTable.systemRole,
  role: usersTable.role,
  isDelegatedAdmin: usersTable.isDelegatedAdmin,
  monthlySalary: usersTable.monthlySalary,
  bankAccountNo: usersTable.bankAccountNo,
  bankIfsc: usersTable.bankIfsc,
  panNumber: usersTable.panNumber,
};

type PayRow = { id: string; name: string; systemRole: string | null; role: string | null; isDelegatedAdmin: boolean | null } & {
  [K in keyof PayDetails]: PayDetails[K] | null;
};

/**
 * Same rule as routes/users.ts: only a Super Admin administers a protected account (Super Admin, delegated admin or
 * manager-level role). Your own bank and PAN are yours to keep up to date. The salary is Super Admin only for everyone.
 */
function canSetBankOf(req: Request, row: PayRow): boolean {
  return isRootRequest(req) || row.id === (req as any).userId || !isProtectedAccount(row);
}

function payDetailsToApi(req: Request, row: PayRow) {
  return {
    userId: row.id,
    name: row.name,
    monthlySalary: Number(row.monthlySalary) || 0,
    // Masked like everywhere else in payroll; IFSC and PAN are shown to payroll managers.
    bankAccountNo: row.bankAccountNo ? maskTail(row.bankAccountNo) : null,
    bankIfsc: row.bankIfsc || null,
    panNumber: row.panNumber || null,
    canEditSalary: isRootRequest(req),
    canEditBank: canSetBankOf(req, row),
  };
}

// GET /api/payroll/:userId/pay-details — salary, bank and PAN of one employee (payroll manage).
// Inactive and removed employees are included: they stay on the register of a month they worked in.
router.get("/:userId/pay-details", requirePayrollManage, asyncHandler(async (req, res) => {
  const userId = req.params.userId as string;
  if (!isValidUUID(userId)) throw createError("Invalid user ID format", 400);
  const [row] = await db.select(PAY_COLUMNS).from(usersTable).where(eq(usersTable.id, userId));
  if (!row) throw createError("Employee not found", 404);
  return res.json(payDetailsToApi(req, row));
}));

// PATCH /api/payroll/:userId/pay-details — set them (payroll manage; salary Super Admin only). Finalized months are snapshots and do not change.
router.patch("/:userId/pay-details", requirePayrollManage, validateBody(UpdatePayDetailsBody), asyncHandler(async (req, res) => {
  const userId = req.params.userId as string;
  if (!isValidUUID(userId)) throw createError("Invalid user ID format", 400);
  const actorId = (req as any).userId as string;
  const patch = parsePayDetailsInput(req.body);

  const saved = await db.transaction(async (tx) => {
    const [row] = await tx.select(PAY_COLUMNS).from(usersTable).where(eq(usersTable.id, userId)).for("update");
    if (!row) throw createError("Employee not found", 404);
    if (!canSetBankOf(req, row)) {
      throw createError("This person has a manager-level role or admin access. Only a Super Admin can change their pay details.", 403, "PROTECTED_ACCOUNT");
    }
    const before = toPayDetails(row);
    const after: PayDetails = { ...before, ...patch };
    const changedFields = (Object.keys(patch) as PayDetailsField[]).filter((f) => after[f] !== before[f]);
    if (changedFields.includes("monthlySalary") && !isRootRequest(req)) {
      throw createError("Only a Super Admin can change a salary.", 403, "SALARY_SUPER_ADMIN_ONLY", "monthlySalary");
    }
    if (changedFields.length === 0) return row;

    await tx.update(usersTable).set({ ...after, updatedAt: new Date(), updatedBy: actorId }).where(eq(usersTable.id, userId));
    await writePayAudit(tx, actorId, row, before, after, changedFields);
    return { ...row, ...after };
  });
  return res.json(payDetailsToApi(req, saved));
}));

interface PayslipView {
  month: string;
  finalized: boolean;
  row: ReturnType<typeof toApiRow>;
  detail: Record<string, unknown>;
  /** Saved bank and PAN of a finalized payslip; null means "read the current ones". */
  identifiers: Identifiers | null;
}

async function loadPayslip(userId: string, month: string): Promise<PayslipView> {
  const run = await getRun(db, month);
  if (run?.status === "FINALIZED") {
    const [slip] = await db
      .select()
      .from(payslipsTable)
      .where(and(eq(payslipsTable.runId, run.id), eq(payslipsTable.userId, userId)))
      .limit(1);
    if (!slip) throw createError("No payslip exists for this employee in the finalized month", 404);
    return { month, finalized: true, row: snapshotToApiRow(slip), detail: slip.detail ?? {}, identifiers: snapshotIdentifiers(slip.detail) };
  }
  const live = await computeMonthPayroll(db, month, { userIds: [userId] });
  const r = live.rows[0];
  if (!r) throw createError("Employee not found", 404);
  return {
    month,
    finalized: false,
    row: liveToApiRow(r, live.totalDaysInMonth),
    detail: { ...r.calc.detail, pendingOvertimeHours: r.calc.pendingOvertimeHours },
    identifiers: null,
  };
}

function assertCanViewPayslip(req: Request, userId: string) {
  if (!isValidUUID(userId)) throw createError("Invalid user ID format", 400);
  if (!canSeeSensitivePay(req, userId)) {
    throw createError("Forbidden: You can only view your own payslip", 403);
  }
}

// GET /api/payroll/:userId/payslip?month=YYYY-MM — payslip as JSON (snapshot when finalized)
router.get("/:userId/payslip", requirePermission(PAYROLL_BASE_PERMISSION), asyncHandler(async (req, res) => {
  const userId = req.params.userId as string;
  assertCanViewPayslip(req, userId);
  const month = readMonth(req.query.month);
  const view = await loadPayslip(userId, month);
  const ids = view.identifiers ?? (await loadIdentifiers([userId])).get(userId);
  return res.json({
    month,
    finalized: view.finalized,
    payslip: withIdentifiers(req, view.row, ids),
    detail: view.detail,
    notes: [...PAYROLL_NOTES],
  });
}));

const inr = (n: number) =>
  `₹${Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// GET /api/payroll/:userId/payslip-pdf?month=YYYY-MM — printable salary slip view
router.get("/:userId/payslip-pdf", requirePermission(PAYROLL_BASE_PERMISSION), asyncHandler(async (req, res) => {
  const userId = req.params.userId as string;
  assertCanViewPayslip(req, userId);
  const month = readMonth(req.query.month);
  const info = parseMonth(month)!;

  const view = await loadPayslip(userId, month);
  const ids = view.identifiers ?? (await loadIdentifiers([userId])).get(userId);
  const e = withIdentifiers(req, view.row, ids);
  const [settings] = await db
    .select({ agencyName: agencySettingsTable.agencyName })
    .from(agencySettingsTable)
    .where(eq(agencySettingsTable.id, "default"))
    .limit(1);
  const companyName = settings?.agencyName || "Agency OS";
  const monthName = `${MONTH_NAMES[info.monthNumber - 1]} ${info.year}`;
  const esc = (s: unknown) => escapeHtml(String(s ?? ""));
  // Pay is computed from the exact hourly rate; show it to 3 decimals (older snapshots only have the rounded one).
  const exactHourly = Number((view.detail as { hourlyRateExact?: unknown }).hourlyRateExact);
  const hourlyLabel = Number.isFinite(exactHourly) && exactHourly > 0
    ? `₹${exactHourly.toLocaleString("en-IN", { minimumFractionDigits: 3, maximumFractionDigits: 3 })}`
    : `${inr(e.hourlyRate)} (rounded)`;

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>Payslip — ${esc(e.name)} (${esc(monthName)})</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #1e293b; margin: 0; padding: 40px; background: #fff; }
    .header { border-bottom: 2px solid #e2e8f0; padding-bottom: 20px; display: flex; justify-content: space-between; align-items: flex-start; }
    h1 { margin: 0 0 4px 0; font-size: 22px; color: #0f172a; }
    .subtitle { color: #64748b; font-size: 13px; font-weight: 500; }
    .draft { color: #b45309; font-weight: 700; }
    .employee-box { display: grid; grid-template-columns: repeat(3, 1fr); gap: 16px; margin: 24px 0; background: #f8fafc; padding: 16px; border-radius: 8px; border: 1px solid #e2e8f0; }
    .field label { display: block; font-size: 11px; text-transform: uppercase; color: #64748b; font-weight: 600; margin-bottom: 2px; }
    .field span { font-size: 13px; font-weight: 600; color: #1e293b; }
    .tables-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 24px; margin-top: 24px; }
    table { width: 100%; border-collapse: collapse; }
    th { text-align: left; font-size: 11px; text-transform: uppercase; color: #64748b; background: #f1f5f9; padding: 8px 12px; border: 1px solid #e2e8f0; }
    td { font-size: 13px; padding: 8px 12px; border: 1px solid #e2e8f0; }
    .text-right { text-align: right; }
    .net-pay-banner { margin-top: 32px; background: #f5f3ff; border: 2px solid #ddd6fe; border-radius: 8px; padding: 16px 24px; display: flex; justify-content: space-between; align-items: center; }
    .net-pay-amount { font-size: 24px; font-weight: 800; color: #6d28d9; }
    .footer { margin-top: 48px; border-top: 1px dashed #cbd5e1; padding-top: 16px; font-size: 11px; color: #94a3b8; text-align: center; }
    @media print { body { padding: 0; } .no-print { display: none; } }
  </style>
</head>
<body>
  <div class="header">
    <div>
      <div style="font-size: 12px; font-weight: 700; color: #7c3aed; letter-spacing: 0.1em; text-transform: uppercase;">${esc(companyName)}</div>
      <h1>Salary Slip &bull; ${esc(monthName)}</h1>
      <div class="subtitle">Confidential${view.finalized ? "" : ' &bull; <span class="draft">DRAFT - payroll for this month is not finalized</span>'}</div>
    </div>
    <div style="text-align: right;">
      <div style="font-weight: 700; font-size: 14px; color: #0f172a;">Pay Period: ${esc(month)}</div>
      <div class="subtitle">Working Days: ${esc(e.workingDays)}</div>
    </div>
  </div>

  <div class="employee-box">
    <div class="field"><label>Employee Name</label><span>${esc(e.name)}</span></div>
    <div class="field"><label>Designation</label><span>${esc(e.designation)}</span></div>
    <div class="field"><label>Email</label><span>${esc(e.email)}</span></div>
    <div class="field"><label>Bank Account</label><span>${esc(e.bankAccountNo)}</span></div>
    <div class="field"><label>Bank IFSC</label><span>${esc(e.bankIfsc)}</span></div>
    <div class="field"><label>PAN Number</label><span>${esc(e.panNumber)}</span></div>
  </div>

  <div style="display: grid; grid-template-columns: repeat(5, 1fr); gap: 12px; margin-bottom: 24px; background: #fff; border: 1px solid #e2e8f0; border-radius: 6px; padding: 12px;">
    <div><span style="font-size: 11px; color: #64748b;">Present:</span> <strong>${esc(e.presentDays)}</strong></div>
    <div><span style="font-size: 11px; color: #64748b;">Half Days:</span> <strong>${esc(e.halfDays)}</strong></div>
    <div><span style="font-size: 11px; color: #64748b;">Paid Leave:</span> <strong>${esc(e.paidLeaveDays)}</strong></div>
    <div><span style="font-size: 11px; color: #64748b;">Unpaid Leave:</span> <strong>${esc(e.unpaidLeaveDays)}</strong></div>
    <div><span style="font-size: 11px; color: #64748b;">Absent:</span> <strong>${esc(e.absentDays)}</strong></div>
  </div>

  <div class="tables-grid">
    <div>
      <table>
        <thead><tr><th>Earnings</th><th class="text-right">Amount</th></tr></thead>
        <tbody>
          <tr><td>Basic Monthly Salary</td><td class="text-right">${esc(inr(e.monthlySalary))}</td></tr>
          <tr><td>Overtime Pay (${esc(e.overtimeHours)}h approved)</td><td class="text-right">${esc(inr(e.overtimePay))}</td></tr>
          <tr style="font-weight: 700; background: #f8fafc;"><td>Gross Earnings</td><td class="text-right">${esc(inr(e.gross))}</td></tr>
        </tbody>
      </table>
    </div>
    <div>
      <table>
        <thead><tr><th>Deductions</th><th class="text-right">Amount</th></tr></thead>
        <tbody>
          <tr><td>Loss of Pay (${esc(e.lopDays)} days)</td><td class="text-right">${esc(inr(e.lopAmount))}</td></tr>
          <tr style="font-weight: 700; background: #f8fafc;"><td>Total Deductions</td><td class="text-right">${esc(inr(e.lopAmount))}</td></tr>
        </tbody>
      </table>
    </div>
  </div>

  <div class="net-pay-banner">
    <div>
      <div style="font-size: 12px; font-weight: 600; text-transform: uppercase; color: #6d28d9;">Net Take-Home Salary</div>
      <div style="font-size: 12px; color: #64748b;">Per-day rate ${esc(inr(e.perDayRate))}${typeof e.payDivisorDays === "number" ? ` (monthly salary &divide; ${esc(e.payDivisorDays)} paid days)` : ""} &bull; Overtime hourly rate ${esc(hourlyLabel)} x 1.5</div>
    </div>
    <div class="net-pay-amount">${esc(inr(e.net))}</div>
  </div>

  <div class="notes" style="margin-top: 16px; font-size: 12px; color: #475569;">
    ${PAYROLL_NOTES.map((note) => `<div>Note: ${esc(note)}</div>`).join("")}
  </div>

  <div class="footer">
    This is a system-generated document and does not require a physical signature. &bull; ${esc(companyName)}
  </div>
</body>
</html>`;

  return sendSandboxedHtml(res, html);
}));

export default router;
