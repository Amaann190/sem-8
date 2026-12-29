import { db } from "@workspace/db";
import {
  agencySettingsTable,
  attendanceTable,
  auditLogsTable,
  holidaysTable,
  leaveBalancesTable,
  leaveRequestsTable,
  usersTable,
  type LeaveRequest,
} from "@workspace/db/schema";
import { and, eq, gte, inArray, isNull, lte, sql } from "drizzle-orm";
import { addDays } from "../lib/ist";
import { parseWeeklyWorkingDays, workingDatesInRange } from "../lib/payroll-calc";
import { isMonthFinalized, lockPayrollMonth, type DbExecutor } from "../lib/payroll-service";
import { createError } from "../middleware/errorHandler";

/**
 * Taking days out of approved leave: cancel, cut short, and a leave day that was worked after all.
 *
 * Payroll reads a day in this order: a PRESENT / HALF_DAY attendance row, then an APPROVED leave request whose date range
 * covers the day (UNPAID = loss of pay, else paid), then the row's own status. So a day that is no longer leave must
 * leave BOTH places: its ON_LEAVE row and the date range of the request. A request therefore always covers exactly the
 * days that are still leave: a cut leave gets an earlier end date, and a leave with a worked day in the middle becomes
 * two requests, one on each side of it. `daysCharged` follows, and the balance gets the difference back.
 *
 * The days a leave covers and the days it was charged for can differ: a holiday that is deleted after the approval makes
 * one more day leave, and nobody is charged for it. So days go back only when more days are charged than leave days are
 * left: a day that was never charged is not refunded, and a charged day first pays for an uncharged one that stays leave.
 */

export const BALANCE_COLUMNS = {
  CASUAL: { used: "casualUsed", total: "casualTotal" },
  SICK: { used: "sickUsed", total: "sickTotal" },
  EARNED: { used: "earnedUsed", total: "earnedTotal" },
} as const;

/** Working days (configured weekdays, not holidays) in [start, end]. */
export async function workingDaysFor(executor: DbExecutor, start: string, end: string): Promise<string[]> {
  const [settings] = await executor
    .select({ workingDays: agencySettingsTable.workingDays })
    .from(agencySettingsTable)
    .where(eq(agencySettingsTable.id, "default"))
    .limit(1);
  const weekly = parseWeeklyWorkingDays(settings?.workingDays);
  const holidayRows = await executor
    .select({ date: holidaysTable.date })
    .from(holidaysTable)
    .where(and(gte(holidaysTable.date, start), lte(holidaysTable.date, end)));
  return workingDatesInRange(start, end, weekly, holidayRows.map((h) => h.date));
}

/**
 * Serializes everything that changes one person's leave or turns their leave day into a worked day (apply, approve,
 * cancel, check-in, correction). Take it before the payroll month locks, never after.
 */
export async function lockUserLeave(executor: DbExecutor, userId: string): Promise<void> {
  await executor.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${"leave:" + userId}))`);
}

const monthsOf = (start: string, end: string): string[] => {
  const months: string[] = [];
  for (let month = start.slice(0, 7); month <= end.slice(0, 7); month = addDays(`${month}-28`, 4).slice(0, 7)) months.push(month);
  return months;
};

/** Takes the payroll lock of every month in [start, end], in calendar order, and refuses finalized months. */
export async function lockOpenMonths(executor: DbExecutor, start: string, end: string, before: string): Promise<void> {
  for (const month of monthsOf(start, end)) {
    await lockPayrollMonth(executor, month);
    await assertMonthsOpen(executor, month, month, before);
  }
}

/** The same refusal without the locks, for an answer that changes nothing. */
export async function assertMonthsOpen(executor: DbExecutor, start: string, end: string, before: string): Promise<void> {
  for (const month of monthsOf(start, end)) {
    if (await isMonthFinalized(executor, month)) {
      throw createError(`Payroll for ${month} is finalized. A Super Admin must reopen it before ${before}.`, 409, "PAYROLL_FINALIZED");
    }
  }
}

const isWorked = (row: { status: string | null; checkInAt: Date | null }) =>
  row.status === "PRESENT" || row.status === "HALF_DAY" || row.checkInAt !== null;

/**
 * The days the leave covers, as payroll reads them: the working days of its range that were not worked, with or without
 * a row, plus the ON_LEAVE rows (a charged day stays leave when it becomes a holiday afterwards).
 */
async function leaveDaysOf(executor: DbExecutor, leave: LeaveRequest): Promise<string[]> {
  const rows = await executor
    .select({ date: attendanceTable.date, status: attendanceTable.status, checkInAt: attendanceTable.checkInAt })
    .from(attendanceTable)
    .where(and(eq(attendanceTable.userId, leave.userId), gte(attendanceTable.date, leave.startDate), lte(attendanceTable.date, leave.endDate)));
  const days = new Set(await workingDaysFor(executor, leave.startDate, leave.endDate));
  for (const row of rows) {
    if (isWorked(row)) days.delete(row.date);
    else if (row.status === "ON_LEAVE") days.add(row.date);
  }
  return [...days].sort();
}

/** Days charged (requests approved before `daysCharged` existed have none: they were charged for every day they cover). */
const chargedFor = (leave: LeaveRequest, days: string[]) => leave.daysCharged ?? days.length;

const balanceYear = (leave: LeaveRequest) => Number(leave.startDate.slice(0, 4));

/**
 * How many of `days` the balance can take back: never more than it says are used, and null when there is no balance row.
 * Both happen for old leave that runs over the new year: it was charged to the first year only, and the request does not
 * say so. Never say days went back when they did not.
 */
async function returnableDays(executor: DbExecutor, leave: LeaveRequest, days: number): Promise<number | null> {
  if (leave.type === "UNPAID" || days <= 0) return 0;
  const [balance] = await executor
    .select({ used: leaveBalancesTable[BALANCE_COLUMNS[leave.type].used] })
    .from(leaveBalancesTable)
    .where(and(eq(leaveBalancesTable.userId, leave.userId), eq(leaveBalancesTable.year, balanceYear(leave))))
    .limit(1);
  return balance ? Math.min(days, Math.max(0, balance.used ?? 0)) : null;
}

/** `days` comes from returnableDays, under the same leave lock. */
async function returnToBalance(executor: DbExecutor, leave: LeaveRequest, days: number): Promise<void> {
  if (leave.type === "UNPAID" || days <= 0) return;
  const { used } = BALANCE_COLUMNS[leave.type];
  await executor
    .update(leaveBalancesTable)
    .set({ [used]: sql`GREATEST(COALESCE(${leaveBalancesTable[used]}, 0) - ${days}, 0)`, updatedAt: new Date() })
    .where(and(eq(leaveBalancesTable.userId, leave.userId), eq(leaveBalancesTable.year, balanceYear(leave))));
}

/** Writes who changed whose leave. `leave` is the request as it was before the change. */
export async function auditLeave(executor: DbExecutor, actorId: string, action: string, leave: LeaveRequest, reason: string | null, details: Record<string, unknown> = {}) {
  const people = await executor.select({ id: usersTable.id, name: usersTable.name }).from(usersTable).where(inArray(usersTable.id, [actorId, leave.userId]));
  const nameOf = (id: string) => people.find((p) => p.id === id)?.name ?? null;
  await executor.insert(auditLogsTable).values({
    adminUserId: actorId,
    adminUserName: nameOf(actorId),
    targetUserId: leave.userId,
    targetUserName: nameOf(leave.userId),
    action,
    reason,
    details: JSON.stringify({ leaveId: leave.id, type: leave.type, from: leave.startDate, to: leave.endDate, daysCharged: leave.daysCharged, ...details }),
  });
}

export interface LeaveCut {
  /** Leave days that are freed. */
  freed: string[];
  /** Days that go back to the balance (0 for unpaid leave: it has none). */
  daysReturned: number;
  /** Nothing of the leave remains: it becomes CANCELLED. */
  whole: boolean;
  remaining: number;
}

/** What ending an approved leave before `from` frees. Days before `from` stay as they are. */
export async function planLeaveCut(executor: DbExecutor, leave: LeaveRequest, from: string): Promise<LeaveCut> {
  const days = await leaveDaysOf(executor, leave);
  const freed = days.filter((d) => d >= from);
  const kept = days.length - freed.length;
  const charged = chargedFor(leave, days);
  // Ending it before it starts always cancels it, even when a holiday left no leave day in it.
  const whole = from <= leave.startDate || (kept === 0 && freed.length > 0);
  const back = Math.max(0, charged - kept);
  const daysReturned = await returnableDays(executor, leave, back);
  if (daysReturned === null) {
    throw createError(
      `There is no leave balance for ${balanceYear(leave)}, so the days cannot go back and nothing was changed. If the person works on one of these days, they can check in as usual, or you can correct that day on the Attendance page.`,
      409,
      "LEAVE_BALANCE_MISSING",
    );
  }
  return { freed, daysReturned, whole, remaining: charged - back };
}

/** Frees every leave day from `from` on. The caller holds the leave lock and the month locks. */
export async function cutLeave(
  executor: DbExecutor,
  leave: LeaveRequest,
  from: string,
  actorId: string,
  action: "LEAVE_CANCELLED" | "LEAVE_CUT_SHORT",
  reason: string | null,
): Promise<{ leave: LeaveRequest; cut: LeaveCut }> {
  const cut = await planLeaveCut(executor, leave, from);
  if (cut.freed.length === 0 && !cut.whole) {
    throw createError("There are no unused leave days to give back from that date on.", 409, "NO_UNUSED_LEAVE");
  }
  if (cut.freed.length > 0) {
    await executor.delete(attendanceTable).where(and(
      eq(attendanceTable.userId, leave.userId),
      inArray(attendanceTable.date, cut.freed),
      eq(attendanceTable.status, "ON_LEAVE"),
      isNull(attendanceTable.checkInAt),
    ));
  }
  await returnToBalance(executor, leave, cut.daysReturned);
  const [updated] = await executor
    .update(leaveRequestsTable)
    .set(cut.whole ? { status: "CANCELLED", daysCharged: 0 } : { endDate: addDays(from, -1), daysCharged: cut.remaining })
    .where(eq(leaveRequestsTable.id, leave.id))
    .returning();
  await auditLeave(executor, actorId, action, leave, reason, { freed: cut.freed, daysReturned: cut.daysReturned });
  return { leave: updated, cut };
}

async function approvedLeaveOn(executor: DbExecutor, userId: string, date: string): Promise<LeaveRequest | undefined> {
  const [leave] = await executor
    .select()
    .from(leaveRequestsTable)
    .where(and(
      eq(leaveRequestsTable.userId, userId),
      eq(leaveRequestsTable.status, "APPROVED"),
      lte(leaveRequestsTable.startDate, date),
      gte(leaveRequestsTable.endDate, date),
    ))
    .limit(1);
  return leave;
}

/** Days that are due back when `date` stops being leave: what is charged beyond the leave days that are left. */
const backWithout = (leave: LeaveRequest, days: string[], date: string) =>
  Math.max(0, chargedFor(leave, days) - days.filter((d) => d !== date).length);

/**
 * The approved leave that makes `date` a leave day for this person, or null. A weekend inside a longer leave, and a day
 * that was worked, are not leave days. `daysReturned` is what working that day gives back to the balance.
 */
export async function findLeaveDay(executor: DbExecutor, userId: string, date: string): Promise<{ leave: LeaveRequest; days: string[]; daysReturned: number } | null> {
  const leave = await approvedLeaveOn(executor, userId, date);
  if (!leave) return null;
  const days = await leaveDaysOf(executor, leave);
  if (!days.includes(date)) return null;
  return { leave, days, daysReturned: (await returnableDays(executor, leave, backWithout(leave, days, date))) ?? 0 };
}

export interface ReturnedLeaveDay {
  type: LeaveRequest["type"];
  date: string;
  daysReturned: number;
}

/**
 * Takes one worked day out of approved leave and gives it back to the balance. Call it BEFORE writing the worked
 * attendance row, inside the caller's transaction, with the leave lock and the month lock held.
 */
export async function releaseLeaveDay(executor: DbExecutor, userId: string, date: string, actorId: string): Promise<ReturnedLeaveDay | null> {
  const found = await findLeaveDay(executor, userId, date);
  return found ? takeDayOut(executor, found.leave, found.days, date, actorId, "Checked in or corrected on a day of approved leave") : null;
}

/**
 * Takes a day that is recorded as WORKED (PRESENT / HALF_DAY) out of the range of an approved leave, for a correction
 * that marks it absent: inside the range payroll would read it as leave again. Such a day was not charged, so normally
 * nothing goes back. Null when there is no such leave, or when the day is a real leave day. Same rules for the caller as
 * releaseLeaveDay: call it before the row changes, with both locks held.
 */
export async function removeWorkedDayFromLeave(executor: DbExecutor, userId: string, date: string, actorId: string): Promise<ReturnedLeaveDay | null> {
  const leave = await approvedLeaveOn(executor, userId, date);
  if (!leave) return null;
  const [row] = await executor
    .select({ status: attendanceTable.status })
    .from(attendanceTable)
    .where(and(eq(attendanceTable.userId, userId), eq(attendanceTable.date, date)))
    .limit(1);
  if (row?.status !== "PRESENT" && row?.status !== "HALF_DAY") return null;
  return takeDayOut(executor, leave, await leaveDaysOf(executor, leave), date, actorId, "A day recorded as worked was taken out of approved leave");
}

async function takeDayOut(executor: DbExecutor, leave: LeaveRequest, days: string[], date: string, actorId: string, reason: string): Promise<ReturnedLeaveDay> {
  const back = backWithout(leave, days, date);
  const remaining = chargedFor(leave, days) - back;
  const earlier = days.filter((d) => d < date);
  const later = days.filter((d) => d > date);

  if (earlier.length === 0 && later.length === 0) {
    await executor.update(leaveRequestsTable).set({ status: "CANCELLED", daysCharged: 0 }).where(eq(leaveRequestsTable.id, leave.id));
  } else if (later.length === 0) {
    await executor.update(leaveRequestsTable).set({ endDate: addDays(date, -1), daysCharged: remaining }).where(eq(leaveRequestsTable.id, leave.id));
  } else if (earlier.length === 0) {
    await executor.update(leaveRequestsTable).set({ startDate: addDays(date, 1), daysCharged: remaining }).where(eq(leaveRequestsTable.id, leave.id));
  } else {
    // The later part keeps the id: it is the one that can still be cancelled, also from a page opened before this.
    const earlierCharged = Math.min(earlier.length, remaining);
    await executor
      .update(leaveRequestsTable)
      .set({ startDate: addDays(date, 1), daysCharged: remaining - earlierCharged })
      .where(eq(leaveRequestsTable.id, leave.id));
    const { id: _id, ...copy } = leave;
    await executor.insert(leaveRequestsTable).values({ ...copy, endDate: addDays(date, -1), daysCharged: earlierCharged });
  }

  // A balance that cannot take the day back must not keep anybody from checking in: the audit row says what is missing.
  const daysReturned = (await returnableDays(executor, leave, back)) ?? 0;
  await returnToBalance(executor, leave, daysReturned);
  const daysNotReturned = leave.type === "UNPAID" ? 0 : back - daysReturned;
  await auditLeave(
    executor,
    actorId,
    "LEAVE_DAY_WORKED",
    leave,
    daysNotReturned > 0 ? `${reason}. The day did not go back: the leave balance of ${balanceYear(leave)} is missing or shows no used days` : reason,
    { worked: date, daysReturned, ...(daysNotReturned > 0 ? { daysNotReturned } : {}) },
  );
  return { type: leave.type, date, daysReturned };
}
