import { db } from "@workspace/db";
import {
  agencySettingsTable,
  attendanceCorrectionsTable,
  attendanceTable,
  holidaysTable,
  leaveRequestsTable,
  userPermissionOverridesTable,
  userRolesTable,
  usersTable,
  type Attendance,
  type AttendanceCorrection,
  type AttendanceDayValues,
} from "@workspace/db/schema";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { getModulePermissions, isManagerRole } from "@workspace/permissions";
import { breakAtCheckOut, checkInOutcome, overtimeClaim, overtimeMinutes, parseAgencyDateTime } from "../lib/attendanceRules";
import { addDays, todayIST } from "../lib/ist";
import { isValidDateString, parseWeeklyWorkingDays, workingDatesInRange } from "../lib/payroll-calc";
import { isMonthFinalized, type DbExecutor } from "../lib/payroll-service";
import { createError, type AppError } from "../middleware/errorHandler";
import { findLeaveDay, lockOpenMonths, lockUserLeave, releaseLeaveDay, removeWorkedDayFromLeave, workingDaysFor, type ReturnedLeaveDay } from "./leaveDays";
import { resolveUserRbacPermissions } from "./rbacService";

const STATUSES = ["PRESENT", "HALF_DAY", "ABSENT"] as const;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const MAX_SHIFT_MS = 18 * 3_600_000; // the same limit check-out has for a shift that runs past midnight

export type CorrectionAsk = Pick<AttendanceCorrection, "date" | "requestedCheckInAt" | "requestedCheckOutAt" | "requestedStatus">;

/** Reads and checks the body of a correction (a request, or a direct one). Times are India time. */
export function parseCorrection(body: any): CorrectionAsk & { reason: string } {
  const { date, checkIn, checkOut, checkOutNextDay, status, reason } = body && typeof body === "object" ? body : ({} as any);
  if (!isValidDateString(date)) throw createError("date must be a real date as YYYY-MM-DD", 400, undefined, "date");
  if (date > todayIST()) throw createError("A future day cannot be corrected", 400, "FUTURE_DATE", "date");
  if (typeof reason !== "string" || !reason.trim()) throw createError("Please give a reason", 400, undefined, "reason");
  if (reason.trim().length > 500) throw createError("reason is too long (max 500 characters)", 400, undefined, "reason");

  const time = (value: unknown, field: string, day: string): Date | null => {
    if (value === undefined || value === null || value === "") return null;
    if (typeof value !== "string" || !TIME_RE.test(value)) throw createError(`${field} must be a time as HH:MM (24 hours)`, 400, undefined, field);
    const at = parseAgencyDateTime(day, value);
    if (at.getTime() > Date.now()) throw createError("The time is still in the future", 400, "FUTURE_DATE", field);
    return at;
  };
  const requestedCheckInAt = time(checkIn, "checkIn", date);
  const requestedCheckOutAt = time(checkOut, "checkOut", checkOutNextDay === true ? addDays(date, 1) : date);
  const requestedStatus = status === undefined || status === null || status === "" ? null : status;
  if (requestedStatus !== null && !STATUSES.includes(requestedStatus)) {
    throw createError("status must be PRESENT, HALF_DAY or ABSENT", 400, undefined, "status");
  }
  if (!requestedCheckInAt && !requestedCheckOutAt && !requestedStatus) {
    throw createError("Say what is wrong: a check-in time, a check-out time or a status", 400, undefined, "checkIn");
  }
  if (requestedStatus === "ABSENT" && (requestedCheckInAt || requestedCheckOutAt)) {
    throw createError("An absent day has no check-in or check-out time", 400, undefined, "status");
  }
  return { date, requestedCheckInAt, requestedCheckOutAt, requestedStatus, reason: reason.trim() };
}

export const dayValues = (row: Attendance): AttendanceDayValues => ({
  status: row.status,
  checkInAt: row.checkInAt?.toISOString() ?? null,
  checkOutAt: row.checkOutAt?.toISOString() ?? null,
  isLate: row.isLate,
  overtimeMin: row.overtimeMin,
  overtimeStatus: row.overtimeStatus,
});

/**
 * What a correction does to overtime that was already approved: other minutes need a NEW review, no minutes left means
 * it is REMOVED. Null when no approved overtime is touched.
 */
export function overtimeReviewAfter(before: AttendanceDayValues | null, after: AttendanceDayValues | null): "NEEDED" | "REMOVED" | null {
  if (before?.overtimeStatus !== "APPROVED" || !after || after.overtimeStatus === "APPROVED") return null;
  return after.overtimeMin > 0 ? "NEEDED" : "REMOVED";
}

const loadSettings = async (executor: DbExecutor) =>
  (await executor.select().from(agencySettingsTable).where(eq(agencySettingsTable.id, "default")).limit(1))[0];

interface DayFacts {
  workingDay: boolean;
  /** The day is approved leave now (a worked day inside the dates of a leave is not). */
  leaveDay: boolean;
  settings: Awaited<ReturnType<typeof loadSettings>> | undefined;
}

/** The row fields after the correction. Throws when the result would not be a day the app itself could record. */
function correctedDay(ask: CorrectionAsk, row: Attendance | undefined, { workingDay, leaveDay, settings }: DayFacts) {
  if (!workingDay && ask.requestedStatus) {
    throw createError("This is a weekend or a holiday: give the check-in time, the status follows from it", 400, "NOT_A_WORKING_DAY", "status");
  }

  if (ask.requestedStatus === "ABSENT") {
    if (leaveDay) throw createError("This day is inside an approved leave, so it cannot be marked absent", 409, "ON_APPROVED_LEAVE", "status");
    return {
      status: "ABSENT", isLate: false, checkInAt: null as Date | null, checkOutAt: null as Date | null,
      breakStartAt: null as Date | null, breakEndAt: null as Date | null, breakDurationMin: 0, breakStatus: "IDLE",
      overtimeCheckInAt: null as Date | null, overtimeCheckOutAt: null as Date | null, ...overtimeClaim(0),
    };
  }

  const checkInAt = ask.requestedCheckInAt ?? row?.checkInAt ?? null;
  const checkOutAt = ask.requestedCheckOutAt ?? row?.checkOutAt ?? null;
  if (!checkInAt && (checkOutAt || !workingDay || ask.date === todayIST())) {
    throw createError("Please give the check-in time as well", 400, "CHECK_IN_REQUIRED", "checkIn");
  }
  if (checkInAt && checkOutAt && checkOutAt <= checkInAt) {
    throw createError("Check-out must be after check-in. For a shift that ended after midnight, say that it ended the next day.", 400, undefined, "checkOut");
  }
  if (checkInAt && checkOutAt && checkOutAt.getTime() - checkInAt.getTime() > MAX_SHIFT_MS) {
    throw createError("A shift can be at most 18 hours long", 400, undefined, "checkOut");
  }

  // The check-in rules decide, unless a day that already counts as worked keeps its check-in time.
  const worked = row?.status === "PRESENT" || row?.status === "HALF_DAY";
  const byRule = checkInAt && (ask.requestedCheckInAt || !worked) ? checkInOutcome(ask.date, checkInAt, settings) : null;
  const day = {
    status: ask.requestedStatus ?? byRule?.status ?? row!.status,
    isLate: byRule?.isLate ?? row?.isLate ?? false,
    checkInAt,
    checkOutAt,
    ...(row && checkOutAt ? breakAtCheckOut(row, checkOutAt) : {}),
  };
  // Overtime follows from the times. A review that was already made stands only while the minutes stay the same.
  const timesChanged = checkInAt?.getTime() !== row?.checkInAt?.getTime() || checkOutAt?.getTime() !== row?.checkOutAt?.getTime();
  if (!timesChanged) return day;
  const minutes = overtimeMinutes({
    date: ask.date, checkInAt, checkOutAt, overtimeCheckInAt: row?.overtimeCheckInAt ?? null, overtimeCheckOutAt: row?.overtimeCheckOutAt ?? null,
  }, settings);
  return minutes === (row?.overtimeMin ?? 0) ? day : { ...day, ...overtimeClaim(minutes) };
}

async function loadDay(executor: DbExecutor, userId: string, date: string): Promise<Attendance | undefined> {
  const [row] = await executor
    .select()
    .from(attendanceTable)
    .where(and(eq(attendanceTable.userId, userId), eq(attendanceTable.date, date)))
    .limit(1);
  return row;
}

/** Locks the person's leave and the day's payroll month (refused when finalized), then checks that the correction makes sense. */
export async function checkCorrection(executor: DbExecutor, userId: string, ask: CorrectionAsk) {
  await lockUserLeave(executor, userId);
  await lockOpenMonths(executor, ask.date, ask.date, "attendance can change");
  const row = await loadDay(executor, userId, ask.date);
  const facts: DayFacts = {
    workingDay: (await workingDaysFor(executor, ask.date, ask.date)).length > 0,
    leaveDay: (await findLeaveDay(executor, userId, ask.date)) !== null,
    settings: await loadSettings(executor),
  };
  return { row, day: correctedDay(ask, row, facts) };
}

/**
 * Writes the corrected day. A leave day that becomes a worked day goes back to the balance. A worked day inside the dates
 * of an approved leave that becomes absent is taken out of that leave first, or payroll would read it as leave.
 */
export async function applyCorrection(
  executor: DbExecutor,
  userId: string,
  ask: CorrectionAsk,
  actorId: string,
): Promise<{ before: AttendanceDayValues | null; after: AttendanceDayValues; returnedLeave: ReturnedLeaveDay | null }> {
  const { row, day } = await checkCorrection(executor, userId, ask);
  let returnedLeave: ReturnedLeaveDay | null;
  if (day.status === "ABSENT") {
    const removed = await removeWorkedDayFromLeave(executor, userId, ask.date, actorId);
    returnedLeave = removed && removed.daysReturned > 0 ? removed : null;
  } else {
    returnedLeave = await releaseLeaveDay(executor, userId, ask.date, actorId);
  }
  const [saved] = await executor
    .insert(attendanceTable)
    .values({ userId, date: ask.date, ...day })
    .onConflictDoUpdate({ target: [attendanceTable.userId, attendanceTable.date], set: day })
    .returning();
  return { before: row ? dayValues(row) : null, after: dayValues(saved), returnedLeave };
}

export const EMPLOYEE_LEFT = "This person's account was deleted, so the day can no longer be changed. You can reject the request.";

export interface CorrectionPreview {
  /** Why approving would be refused right now, in words for the user. Null when it would work. */
  blocked: string | null;
  /** The day as it will be after approving; null when blocked. */
  after: AttendanceDayValues | null;
  overtimeReview: "NEEDED" | "REMOVED" | null;
  /** The approved leave day that approving turns into a worked day, and how many days go back to the balance. */
  returnedLeave: ReturnedLeaveDay | null;
}

/** What approving each pending request would do now. Writes nothing; approving calculates it again under the locks. */
export async function previewCorrections(
  executor: DbExecutor,
  pending: { correction: AttendanceCorrection; day: Attendance | null; employeeLeft: boolean }[],
): Promise<Map<string, CorrectionPreview>> {
  const previews = new Map<string, CorrectionPreview>();
  if (pending.length === 0) return previews;
  const dates = [...new Set(pending.map((p) => p.correction.date))];
  const userIds = [...new Set(pending.map((p) => p.correction.userId))];
  const settings = await loadSettings(executor);
  const weekly = parseWeeklyWorkingDays(settings?.workingDays);
  const holidays = (await executor.select({ date: holidaysTable.date }).from(holidaysTable).where(inArray(holidaysTable.date, dates))).map((h) => h.date);
  const leaves = await executor
    .select({ userId: leaveRequestsTable.userId, startDate: leaveRequestsTable.startDate, endDate: leaveRequestsTable.endDate })
    .from(leaveRequestsTable)
    .where(and(inArray(leaveRequestsTable.userId, userIds), eq(leaveRequestsTable.status, "APPROVED")));
  const lockedMonths = new Set<string>();
  for (const month of new Set(dates.map((d) => d.slice(0, 7)))) {
    if (await isMonthFinalized(executor, month)) lockedMonths.add(month);
  }

  for (const { correction: c, day: row, employeeLeft } of pending) {
    const month = c.date.slice(0, 7);
    let blocked: string | null = null;
    if (employeeLeft) blocked = EMPLOYEE_LEFT;
    else if (lockedMonths.has(month)) blocked = `Payroll for ${month} is finalized. A Super Admin must reopen it before attendance can change.`;
    if (blocked) {
      previews.set(c.id, { blocked, after: null, overtimeReview: null, returnedLeave: null });
      continue;
    }
    // Few requests are about a day inside approved leave, so only those cost a look at the leave itself.
    const covered = leaves.some((l) => l.userId === c.userId && l.startDate <= c.date && l.endDate >= c.date);
    const leave = covered ? await findLeaveDay(executor, c.userId, c.date) : null;
    try {
      const day = correctedDay(c, row ?? undefined, {
        workingDay: workingDatesInRange(c.date, c.date, weekly, holidays).length > 0,
        leaveDay: leave !== null,
        settings,
      });
      const before = row ? dayValues(row) : null;
      const after: AttendanceDayValues = {
        status: day.status,
        checkInAt: day.checkInAt?.toISOString() ?? null,
        checkOutAt: day.checkOutAt?.toISOString() ?? null,
        isLate: day.isLate,
        overtimeMin: "overtimeMin" in day ? day.overtimeMin : before?.overtimeMin ?? 0,
        overtimeStatus: "overtimeStatus" in day ? day.overtimeStatus : before?.overtimeStatus ?? null,
      };
      previews.set(c.id, {
        blocked: null,
        after,
        overtimeReview: overtimeReviewAfter(before, after),
        returnedLeave: leave ? { type: leave.leave.type, date: c.date, daysReturned: leave.daysReturned } : null,
      });
    } catch (e) {
      // The day changed after the request was made, so it no longer fits (for example leave was approved since).
      if (!(e as AppError).statusCode) throw e;
      previews.set(c.id, { blocked: (e as AppError).message, after: null, overtimeReview: null, returnedLeave: null });
    }
  }
  return previews;
}

export function correctionToApi(c: AttendanceCorrection) {
  return {
    ...c,
    requestedCheckInAt: c.requestedCheckInAt?.toISOString() ?? null,
    requestedCheckOutAt: c.requestedCheckOutAt?.toISOString() ?? null,
    decidedAt: c.decidedAt?.toISOString() ?? null,
    createdAt: c.createdAt.toISOString(),
  };
}

/**
 * Everyone who hears about a correction request: exactly the active accounts that hold attendance.manage, by the same
 * rule as the permission check in middleware/auth.ts (role and modules, then RBAC roles and personal overrides).
 */
export async function getCorrectionApproverIds(): Promise<string[]> {
  const accounts = await db
    .select({ id: usersTable.id, systemRole: usersTable.systemRole, role: usersTable.role, isDelegatedAdmin: usersTable.isDelegatedAdmin, allowedModules: usersTable.allowedModules })
    .from(usersTable)
    .where(and(eq(usersTable.isActive, true), isNull(usersTable.deletedAt)));
  // Most accounts have neither an RBAC role nor an override; only the others need the extra lookup.
  const special = new Set([
    ...(await db.selectDistinct({ id: userRolesTable.userId }).from(userRolesTable)),
    ...(await db.selectDistinct({ id: userPermissionOverridesTable.userId }).from(userPermissionOverridesTable)),
  ].map((r) => r.id));
  const ids: string[] = [];
  for (const u of accounts) {
    if (u.systemRole === "SUPER_ADMIN" || u.role === "SUPER_ADMIN") {
      ids.push(u.id);
      continue;
    }
    const manager = isManagerRole(u.systemRole) || isManagerRole(u.role) || Boolean(u.isDelegatedAdmin);
    let holds = manager && getModulePermissions(u.allowedModules, { includeManage: true }).includes("attendance.manage");
    if (special.has(u.id)) {
      const rbac = await resolveUserRbacPermissions(u.id);
      holds = !rbac.denied.has("attendance.manage") && (holds || rbac.granted.has("attendance.manage"));
    }
    if (holds) ids.push(u.id);
  }
  return ids;
}
