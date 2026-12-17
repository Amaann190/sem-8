import { db } from "@workspace/db";
import {
  usersTable,
  attendanceTable,
  holidaysTable,
  leaveRequestsTable,
  agencySettingsTable,
  payrollRunsTable,
} from "@workspace/db/schema";
import { and, eq, gte, lte, inArray, isNull, or, sql } from "drizzle-orm";
import {
  calculatePayroll,
  parseMonth,
  parseWeeklyWorkingDays,
  round2,
  type PayrollCalcResult,
} from "./payroll-calc";

/** The drizzle db or a transaction handle. */
export type DbExecutor = typeof db;

/** Today's date in the agency time zone (IST), YYYY-MM-DD. */
export function todayIST(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(now);
}

export function currentMonthIST(now: Date = new Date()): string {
  return todayIST(now).slice(0, 7);
}

function previousDate(dateStr: string): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
}

export interface PayrollEmployeeRow {
  userId: string;
  name: string;
  email: string | null;
  role: string | null;
  designation: string | null;
  calc: PayrollCalcResult;
}

export interface MonthPayroll {
  month: string;
  totalDaysInMonth: number;
  workingDays: number;
  rows: PayrollEmployeeRow[];
}

/**
 * Computes payroll for a month with a fixed number of queries (settings, holidays, users, attendance,
 * leave), regardless of the number of employees.
 *  - `userIds` limits the employees. Otherwise the month includes every active, non-deleted user AND every
 *    employee who was in it even though they are inactive or removed now: anyone with a check-in or an
 *    approved leave in the month. (An employee deactivated after the month ended therefore still gets that
 *    month's payslip when it is finalized.)
 */
export async function computeMonthPayroll(
  executor: DbExecutor,
  month: string,
  opts: { userIds?: string[]; now?: Date } = {},
): Promise<MonthPayroll> {
  const info = parseMonth(month);
  if (!info) throw new Error(`Invalid month: ${month}`);

  const [settings] = await executor
    .select({ workingDays: agencySettingsTable.workingDays })
    .from(agencySettingsTable)
    .where(eq(agencySettingsTable.id, "default"))
    .limit(1);
  const weekly = parseWeeklyWorkingDays(settings?.workingDays);

  const holidayRows = await executor
    .select({ date: holidaysTable.date, isPaid: holidaysTable.isPaid })
    .from(holidaysTable)
    .where(and(gte(holidaysTable.date, info.startDate), lte(holidaysTable.date, info.endDate)));
  const holidayDates = holidayRows.map((h) => h.date);
  const unpaidHolidayDates = holidayRows.filter((h) => h.isPaid === false).map((h) => h.date);

  const userFilters = [];
  if (opts.userIds) {
    if (opts.userIds.length === 0) return { month, totalDaysInMonth: info.daysInMonth, workingDays: 0, rows: [] };
    userFilters.push(isNull(usersTable.deletedAt), inArray(usersTable.id, opts.userIds));
  } else {
    const workedInMonth = sql`${usersTable.id} IN (
      SELECT ${attendanceTable.userId} FROM ${attendanceTable}
      WHERE ${attendanceTable.date} >= ${info.startDate} AND ${attendanceTable.date} <= ${info.endDate}
        AND ${attendanceTable.checkInAt} IS NOT NULL)`;
    const onLeaveInMonth = sql`${usersTable.id} IN (
      SELECT ${leaveRequestsTable.userId} FROM ${leaveRequestsTable}
      WHERE ${leaveRequestsTable.status} = 'APPROVED'
        AND ${leaveRequestsTable.startDate} <= ${info.endDate} AND ${leaveRequestsTable.endDate} >= ${info.startDate})`;
    userFilters.push(or(and(isNull(usersTable.deletedAt), eq(usersTable.isActive, true)), workedInMonth, onLeaveInMonth)!);
  }
  const users = await executor
    .select({
      id: usersTable.id,
      name: usersTable.name,
      email: usersTable.email,
      role: usersTable.role,
      designation: usersTable.designation,
      monthlySalary: usersTable.monthlySalary,
      createdAt: usersTable.createdAt,
    })
    .from(usersTable)
    .where(and(...userFilters));

  // A user created after the month ended cannot have worked in it.
  const eligible = opts.userIds
    ? users
    : users.filter((u) => !u.createdAt || todayIST(u.createdAt) <= info.endDate);
  const ids = eligible.map((u) => u.id);

  const attendanceByUser = new Map<string, Array<typeof attendanceTable.$inferSelect>>();
  const leavesByUser = new Map<string, Array<typeof leaveRequestsTable.$inferSelect>>();
  if (ids.length > 0) {
    const attFilters = [gte(attendanceTable.date, info.startDate), lte(attendanceTable.date, info.endDate)];
    if (opts.userIds) attFilters.push(inArray(attendanceTable.userId, ids));
    const attRows = await executor.select().from(attendanceTable).where(and(...attFilters));
    for (const r of attRows) {
      const list = attendanceByUser.get(r.userId);
      if (list) list.push(r);
      else attendanceByUser.set(r.userId, [r]);
    }

    const leaveFilters = [
      eq(leaveRequestsTable.status, "APPROVED"),
      lte(leaveRequestsTable.startDate, info.endDate),
      gte(leaveRequestsTable.endDate, info.startDate),
    ];
    if (opts.userIds) leaveFilters.push(inArray(leaveRequestsTable.userId, ids));
    const leaveRows = await executor.select().from(leaveRequestsTable).where(and(...leaveFilters));
    for (const l of leaveRows) {
      const list = leavesByUser.get(l.userId);
      if (list) list.push(l);
      else leavesByUser.set(l.userId, [l]);
    }
  }

  const yesterday = previousDate(todayIST(opts.now));
  const evaluateThrough = yesterday < info.endDate ? yesterday : null;

  const rows: PayrollEmployeeRow[] = eligible.map((u) => {
    const calc = calculatePayroll({
      month,
      monthlySalary: Number(u.monthlySalary) || 0,
      weeklyWorkingDays: weekly,
      holidayDates,
      unpaidHolidayDates,
      attendance: (attendanceByUser.get(u.id) ?? []).map((a) => ({
        date: a.date,
        status: a.status,
        overtimeMin: a.overtimeMin,
        overtimeStatus: a.overtimeStatus,
        overtimeApprovedMin: a.overtimeApprovedMin,
      })),
      leaves: (leavesByUser.get(u.id) ?? []).map((l) => ({ type: l.type, startDate: l.startDate, endDate: l.endDate, status: l.status })),
      evaluateThrough,
    });
    return { userId: u.id, name: u.name, email: u.email, role: u.role, designation: u.designation, calc };
  });
  rows.sort((a, b) => a.name.localeCompare(b.name));

  return { month, totalDaysInMonth: info.daysInMonth, workingDays: rows[0]?.calc.workingDays ?? workingDaysOnly(weekly, holidayDates, month), rows };
}

function workingDaysOnly(weekly: number[], holidayDates: string[], month: string): number {
  // Same calculation as a salary-less employee; used only when there are no rows.
  return calculatePayroll({ month, monthlySalary: 0, weeklyWorkingDays: weekly, holidayDates, attendance: [], leaves: [] }).workingDays;
}

/** API shape of one payroll row (contract fields plus the legacy aliases the UI already reads). */
export function toApiRow(
  base: { userId: string; name: string; email: string | null; role: string | null; designation: string | null },
  c: Pick<
    PayrollCalcResult,
    | "monthlySalary" | "workingDays" | "totalDaysInMonth" | "presentDays" | "halfDays" | "paidLeaveDays"
    | "unpaidLeaveDays" | "absentDays" | "lopDays" | "perDayRate" | "hourlyRate" | "lopAmount"
    | "overtimeHours" | "overtimePay" | "gross" | "net"
  > & { pendingOvertimeHours?: number; payDivisorDays?: number },
  finalized: boolean,
) {
  const paidDays = round2(Math.max(0, c.workingDays - c.lopDays));
  return {
    userId: base.userId,
    name: base.name,
    userName: base.name,
    employeeName: base.name,
    email: base.email,
    designation: base.designation || base.role || "Team Member",
    role: base.role,
    monthlySalary: c.monthlySalary,
    baseSalary: c.monthlySalary,
    workingDays: c.workingDays,
    totalDays: c.workingDays,
    totalDaysInMonth: c.totalDaysInMonth,
    presentDays: c.presentDays,
    halfDays: c.halfDays,
    paidLeaveDays: c.paidLeaveDays,
    unpaidLeaveDays: c.unpaidLeaveDays,
    absentDays: c.absentDays,
    lopDays: c.lopDays,
    unpaidAbsentDays: c.absentDays,
    unpaidLeaves: round2(c.absentDays + c.unpaidLeaveDays),
    effectiveDays: paidDays,
    paidDays,
    perDayRate: c.perDayRate,
    // Days the monthly salary is divided by: working days plus paid holidays on working weekdays.
    payDivisorDays: typeof c.payDivisorDays === "number" ? c.payDivisorDays : null,
    hourlyRate: c.hourlyRate,
    overtimeHours: c.overtimeHours,
    overtimePay: c.overtimePay,
    pendingOvertimeHours: c.pendingOvertimeHours ?? 0,
    lopAmount: c.lopAmount,
    lopDeduction: c.lopAmount,
    basePayEarned: round2(c.monthlySalary - c.lopAmount),
    gross: c.gross,
    net: c.net,
    netPayable: c.net,
    netSalary: c.net,
    finalized,
  };
}

/** The payroll run row for a month, or null. */
export async function getRun(executor: DbExecutor, month: string) {
  const [run] = await executor.select().from(payrollRunsTable).where(eq(payrollRunsTable.month, month)).limit(1);
  return run ?? null;
}

/**
 * Takes a transaction-scoped lock for one payroll month. "Finalize" and "review overtime" both take it, so an
 * overtime review is either fully before the snapshot or refused as finalized, never half way (QA M7).
 */
export async function lockPayrollMonth(executor: DbExecutor, month: string): Promise<void> {
  await executor.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`payroll-month:${month}`}))`);
}

/** True when payroll for the month is finalized (used to lock overtime changes). */
export async function isMonthFinalized(executor: DbExecutor, month: string): Promise<boolean> {
  const run = await getRun(executor, month);
  return run?.status === "FINALIZED";
}
