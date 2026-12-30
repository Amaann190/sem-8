import { Router } from "express";
import { db } from "@workspace/db";
import { attendance, attendanceCorrectionsTable, users, leaveRequests, agencySettings, holidaysTable, timeEntriesTable } from "@workspace/db/schema";
import { eq, and, sql, isNull, gte, lte, desc, inArray } from "drizzle-orm";
import { requirePermission, hasPermission, isManagerRole } from "../middleware/auth";
import { canApproveOvertime, requireOvertimeApprover } from "../lib/overtimeAccess";
import { asyncHandler } from "../lib/asyncHandler";
import { createError } from "../middleware/errorHandler";
import { isValidUUID } from "../lib/validation";
import { isValidDateString, parseMonth, round2, PAYROLL_RULES } from "../lib/payroll-calc";
import { isMonthFinalized, lockPayrollMonth } from "../lib/payroll-service";
import { breakAtCheckOut, checkInOutcome, overtimeClaim, overtimeMinutes, parseAgencyDateTime } from "../lib/attendanceRules";
import { findLeaveDay, lockOpenMonths, lockUserLeave, releaseLeaveDay, workingDaysFor } from "../services/leaveDays";
import {
  applyCorrection, checkCorrection, correctionToApi, dayValues, EMPLOYEE_LEFT, getCorrectionApproverIds, overtimeReviewAfter, parseCorrection,
  previewCorrections,
} from "../services/attendanceCorrections";
import { NotificationService } from "../services/notificationService";
import { notificationLogger } from "../lib/logger";
import { todayIST, istDate, addDays } from "../lib/ist";
import { validateBody } from "../middleware/validate";
import { parseOptInPage, setTotalCount } from "../lib/pagination";
import {
  ApproveAttendanceCorrectionBody, ApproveOvertimeBody, CorrectAttendanceDayBody, ProcessAbsentBody, RejectAttendanceCorrectionBody, RejectOvertimeBody,
  RequestAttendanceCorrectionBody,
} from "@workspace/api-zod";

const router = Router();

function getTodayDateStr(): string {
  return todayIST();
}

export { parseAgencyDateTime };

export async function processAutomaticAbsentMarking(targetDateStr?: string) {
  const today = getTodayDateStr();
  const targetDate = targetDateStr || today;

  if (targetDateStr && !isValidDateString(targetDateStr)) {
    return {
      skipped: true,
      reason: `Invalid target date: ${targetDateStr}. Expected a real calendar date as YYYY-MM-DD.`,
      date: targetDate,
    };
  }

  if (targetDate > today) {
    return {
      skipped: true,
      reason: `Date ${targetDate} is in the future; absence can only be processed for today or earlier.`,
      date: targetDate,
    };
  }

  const settings = await db.query.agencySettings.findFirst({
    where: eq(agencySettings.id, "default"),
  });

  const workingDaysConfig = settings?.workingDays || "1,2,3,4,5";
  const validWorkingDays = workingDaysConfig.split(",").map((d) => Number(d.trim()));
  const absentCutoffTime = settings?.absentCutoffTime || "11:00";

  if (targetDate === today) {
    const now = new Date();
    const cutoffDate = parseAgencyDateTime(targetDate, absentCutoffTime);

    if (now < cutoffDate) {
      const istTimeStr = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", timeStyle: "short" }).format(now);
      return {
        skipped: true,
        reason: `Attendance cutoff time (${absentCutoffTime} IST) for today has not passed yet. Current time is ${istTimeStr} IST.`,
        date: targetDate,
      };
    }
  }

  // Determine day of week in India timezone
  const middayIST = new Date(`${targetDate}T12:00:00+05:30`);
  const dayOfWeek = middayIST.getUTCDay();

  if (!validWorkingDays.includes(dayOfWeek)) {
    return {
      skipped: true,
      reason: `Date ${targetDate} is not a configured working day.`,
      date: targetDate,
    };
  }

  // Check if targetDate is a configured company or national holiday
  const [holiday] = await db
    .select()
    .from(holidaysTable)
    .where(eq(holidaysTable.date, targetDate));

  if (holiday) {
    return {
      skipped: true,
      reason: `Date ${targetDate} is a company holiday (${holiday.name}).`,
      date: targetDate,
    };
  }

  const allActiveUsers = await db.select({ id: users.id, name: users.name, createdAt: users.createdAt })
    .from(users)
    .where(and(eq(users.isActive, true), isNull(users.deletedAt)));
  // Users who joined after the target date cannot have been absent on it.
  const activeUsers = allActiveUsers.filter(
    (u) => !u.createdAt || istDate(u.createdAt) <= targetDate,
  );

  if (activeUsers.length === 0) {
    return { success: true, processedDate: targetDate, markedAbsentCount: 0, markedLeaveCount: 0 };
  }

  const approvedLeaves = await db.select()
    .from(leaveRequests)
    .where(and(
      eq(leaveRequests.status, "APPROVED"),
      sql`start_date <= ${targetDate} AND end_date >= ${targetDate}`
    ));

  const leaveUserIds = new Set(approvedLeaves.map((l) => l.userId));

  const existingAttendance = await db.select()
    .from(attendance)
    .where(eq(attendance.date, targetDate));

  const existingUserIds = new Set(existingAttendance.map((a) => a.userId));

  let markedAbsentCount = 0;
  let markedLeaveCount = 0;

  const toInsert = activeUsers
    .filter((u) => !existingUserIds.has(u.id))
    .map((u) => ({
      id: crypto.randomUUID(),
      userId: u.id,
      checkInAt: null as Date | null,
      status: leaveUserIds.has(u.id) ? "ON_LEAVE" : "ABSENT",
      date: targetDate,
    }));
  if (toInsert.length > 0) {
    const inserted = await db.insert(attendance).values(toInsert).onConflictDoNothing().returning({ status: attendance.status });
    for (const row of inserted) {
      if (row.status === "ON_LEAVE") markedLeaveCount++;
      else markedAbsentCount++;
    }
  }

  return {
    success: true,
    processedDate: targetDate,
    markedAbsentCount,
    markedLeaveCount,
  };
}

export function isManagerOrAdmin(
  systemRole?: string | null,
  isDelegatedAdmin?: boolean,
  userRole?: string | null,
): boolean {
  // The shared manager list, the same one the web app and overtime approval use.
  return Boolean(isDelegatedAdmin) || isManagerRole(systemRole) || isManagerRole(userRole);
}

/** What the attendance page may show: the same rules the list and "mark absent" routes apply. */
function attendanceAccess(req: any) {
  const canViewAll = isManagerOrAdmin(req.userSystemRole, Boolean(req.userIsDelegatedAdmin), req.userRoleText);
  const canCorrect = hasPermission(req, "attendance.manage");
  return { canViewAll, canMarkAbsent: canViewAll && canCorrect, canCorrect };
}

/**
 * The caller's row for check-out, breaks and overtime: today's, or yesterday's when that shift (or overtime
 * session) began in the last 18 hours and is still open, so work that runs past midnight can be closed.
 */
async function currentShift(userId: string) {
  const today = getTodayDateStr();
  const rows = await db
    .select()
    .from(attendance)
    .where(and(eq(attendance.userId, userId), inArray(attendance.date, [addDays(today, -1), today])));
  const todayRow = rows.find((r) => r.date === today);
  if (todayRow?.checkInAt) return todayRow;
  const open = rows.find((r) => {
    if (r.date === today) return false;
    const since = r.overtimeCheckInAt && !r.overtimeCheckOutAt ? r.overtimeCheckInAt : r.checkInAt && !r.checkOutAt ? r.checkInAt : null;
    return Boolean(since) && Date.now() - since!.getTime() < 18 * 3_600_000;
  });
  return open ?? todayRow;
}

router.get("/attendance", requirePermission("attendance.view"), asyncHandler(async (req, res) => {
  const { userId, month } = req.query as Record<string, string>;
  const requesterId = (req as any).userId;
  // Only Managers and Admins can view other employees' attendance.
  // Regular employees can ONLY see their own attendance records.
  const { canViewAll } = attendanceAccess(req);

  const conditions = [];
  if (!canViewAll) {
    // Strict isolation: regular employees can NEVER access other users' attendance records
    conditions.push(eq(attendance.userId, requesterId));
  } else if (userId) {
    if (!isValidUUID(userId)) {
      throw createError("Invalid userId format", 400);
    }
    conditions.push(eq(attendance.userId, userId));
  }
  if (month) {
    const info = parseMonth(month);
    if (!info) {
      throw createError("month must be in YYYY-MM format", 400);
    }
    // Pure string dates: no Date/timezone arithmetic, so no off-by-one day on an IST server.
    conditions.push(gte(attendance.date, info.startDate));
    conditions.push(lte(attendance.date, info.endDate));
  }

  // Optional date window (?from=&to=, YYYY-MM-DD) next to ?month=, and optional paging (?limit=&offset= or ?page=,
  // at most 200 per page, X-Total-Count always set). Without any of them the response is as before. The name comes
  // from a join, not from loading every user.
  const { from, to } = req.query as Record<string, string>;
  for (const [name, value] of [["from", from], ["to", to]] as const) {
    if (value !== undefined && value !== "" && !isValidDateString(String(value))) {
      throw createError(`${name} must be a date in YYYY-MM-DD format`, 400, undefined, name);
    }
  }
  if (from) conditions.push(gte(attendance.date, from));
  if (to) conditions.push(lte(attendance.date, to));
  const page = parseOptInPage(req);
  const where = conditions.length > 0 ? and(...conditions) : undefined;
  const listQuery = db
    .select({ record: attendance, userName: users.name })
    .from(attendance)
    .leftJoin(users, eq(users.id, attendance.userId))
    .where(where)
    .orderBy(sql`${attendance.date} desc, ${attendance.checkInAt} desc, ${attendance.id}`)
    .$dynamic();
  const joined = await (page.requested ? listQuery.limit(page.limit).offset(page.offset) : listQuery);
  if (page.requested) {
    const [counted] = await db.select({ total: sql<number>`count(*)::int` }).from(attendance).where(where);
    setTotalCount(res, Number(counted?.total ?? 0));
  } else {
    setTotalCount(res, joined.length);
  }
  const records = joined.map((j) => ({ ...j.record, userName: j.userName }));

  return res.json(records.map((r) => ({
    ...r,
    userName: r.userName ?? null,
    checkInAt: r.checkInAt?.toISOString() ?? null,
    checkOutAt: r.checkOutAt?.toISOString() ?? null,
    breakStartAt: r.breakStartAt?.toISOString() ?? null,
    breakEndAt: r.breakEndAt?.toISOString() ?? null,
    breakDurationMin: r.breakDurationMin ?? 0,
    breakStatus: r.breakStatus ?? "IDLE",
    overtimeCheckInAt: r.overtimeCheckInAt?.toISOString() ?? null,
    overtimeCheckOutAt: r.overtimeCheckOutAt?.toISOString() ?? null,
    status: r.status ?? "PRESENT",
  })));
}));

router.post("/attendance/check-in", requirePermission("attendance.record"), asyncHandler(async (req, res) => {
  const userId = (req as any).userId;
  const [user] = await db.select({ id: users.id, name: users.name }).from(users).where(eq(users.id, userId));
  if (!user) throw createError("Unauthorized", 401);

  const today = getTodayDateStr();
  const { workMode = "WFO", locationNote } = req.body || {};

  // One transaction under the person's leave lock: a leave that is being approved, cancelled or worked today is
  // changed together with the attendance row, or not at all.
  const { record, returnedLeave } = await db.transaction(async (tx) => {
    const executor = tx as unknown as typeof db;
    await lockUserLeave(executor, userId);
    const existing = await executor.query.attendance.findFirst({
      where: and(eq(attendance.userId, userId), eq(attendance.date, today)),
    });
    if (existing && existing.status !== "ABSENT" && existing.status !== "ON_LEAVE") {
      throw createError("Already checked in today", 400);
    }

    // Working on a day of approved leave: that one day stops being leave and goes back to the balance.
    let returned = null;
    if (existing?.status === "ON_LEAVE" || (await findLeaveDay(executor, userId, today))) {
      await lockOpenMonths(executor, today, today, "you can check in on a day of leave");
      returned = await releaseLeaveDay(executor, userId, today, userId);
    }

    const settings = await executor.query.agencySettings.findFirst({
      where: eq(agencySettings.id, "default"),
    });
    const now = new Date();
    const checkIn = { checkInAt: now, ...checkInOutcome(today, now, settings), workMode, locationNote: locationNote || null };
    const [saved] = await executor
      .insert(attendance)
      .values({ id: crypto.randomUUID(), userId, date: today, ...checkIn })
      .onConflictDoUpdate({
        target: [attendance.userId, attendance.date],
        set: { ...checkIn, checkInAt: sql`COALESCE(${attendance.checkInAt}, ${now})` },
      })
      .returning();
    return { record: saved, returnedLeave: returned };
  });

  return res.json({
    ...record,
    userName: user.name,
    checkInAt: record.checkInAt?.toISOString() ?? null,
    checkOutAt: record.checkOutAt?.toISOString() ?? null,
    status: record.status,
    returnedLeave,
  });
}));

/**
 * Marks every active user with no attendance row on `date` (default today, IST) as ABSENT, or ON_LEAVE when an
 * approved leave covers it. Refuses invalid and future dates, non-working days and company holidays, skips users who
 * joined after `date`, and is idempotent (`ON CONFLICT DO NOTHING`). Exported so a scheduler can call it directly;
 * the `POST /attendance/process-absent` route is a thin wrapper around this function.
 */
export async function processAbsentForDate(date?: string) {
  return processAutomaticAbsentMarking(date);
}

router.post("/attendance/process-absent", requirePermission("attendance.manage"), validateBody(ProcessAbsentBody, "date must be a YYYY-MM-DD string"), asyncHandler(async (req, res) => {
  if (!attendanceAccess(req).canViewAll) {
    throw createError("Forbidden: Only managers and admins can trigger absent processing", 403);
  }

  const { date } = req.body || {};
  if (date !== undefined && date !== null && typeof date !== "string") {
    throw createError("date must be a YYYY-MM-DD string", 400, undefined, "date");
  }
  const result = await processAbsentForDate(date || undefined);
  return res.json(result);
}));

router.post("/attendance/check-out", requirePermission("attendance.record"), asyncHandler(async (req, res) => {
  const userId = (req as any).userId;
  const [user] = await db.select({ id: users.id, name: users.name }).from(users).where(eq(users.id, userId));
  if (!user) throw createError("Unauthorized", 401);

  const existing = await currentShift(userId);
  if (!existing || !existing.checkInAt || existing.status === "ABSENT") throw createError("No check-in found for today", 400);
  if (existing.checkOutAt) throw createError("Already checked out", 400);

  const settings = await db.query.agencySettings.findFirst({
    where: eq(agencySettings.id, "default"),
  });
  const now = new Date();
  const [updated] = await db.update(attendance)
    .set({
      checkOutAt: now,
      ...overtimeClaim(overtimeMinutes({ ...existing, checkOutAt: now }, settings)),
      ...breakAtCheckOut(existing, now),
    })
    .where(eq(attendance.id, existing.id))
    .returning();

  return res.json({
    ...updated,
    userName: user.name,
    checkInAt: updated.checkInAt?.toISOString() ?? null,
    checkOutAt: updated.checkOutAt?.toISOString() ?? null,
    status: updated.status,
  });
}));

router.get("/attendance/today", requirePermission("attendance.view"), asyncHandler(async (req, res) => {
  const userId = (req as any).userId;
  const record = await currentShift(userId);

  const checkedIn = !!record && record.status !== "ABSENT" && record.status !== "ON_LEAVE" && !!record.checkInAt;

  // Before checking in on a day of approved leave, the page says what that does: the day stops being leave.
  let leaveToday = null;
  if (!checkedIn) {
    const today = getTodayDateStr();
    const found = await findLeaveDay(db, userId, today);
    if (found) {
      const settings = await db.query.agencySettings.findFirst({ where: eq(agencySettings.id, "default") });
      leaveToday = {
        id: found.leave.id,
        type: found.leave.type,
        startDate: found.leave.startDate,
        endDate: found.leave.endDate,
        returnsToBalance: found.daysReturned > 0,
        checkInCountsAs: checkInOutcome(today, new Date(), settings).status,
        // On a holiday or a weekly day off a half day costs no pay, and the page must not say that it does.
        workingDay: (await workingDaysFor(db, today, today)).length > 0,
        // Payroll of this month is finalized: check-in on a leave day is refused until a Super Admin reopens it.
        locked: await isMonthFinalized(db, today.slice(0, 7)),
      };
    }
  }

  return res.json({
    // What the attendance page may offer this viewer.
    ...attendanceAccess(req),
    checkedIn,
    status: record?.status ?? null,
    checkInAt: record?.checkInAt?.toISOString() ?? null,
    checkOutAt: record?.checkOutAt?.toISOString() ?? null,
    breakStartAt: record?.breakStartAt?.toISOString() ?? null,
    breakEndAt: record?.breakEndAt?.toISOString() ?? null,
    breakDurationMin: record?.breakDurationMin ?? 0,
    breakStatus: record?.breakStatus ?? "IDLE",
    overtimeCheckInAt: record?.overtimeCheckInAt?.toISOString() ?? null,
    overtimeCheckOutAt: record?.overtimeCheckOutAt?.toISOString() ?? null,
    overtimeMin: record?.overtimeMin ?? 0,
    overtimeStatus: record?.overtimeStatus ?? null,
    attendanceId: record?.id ?? null,
    leaveToday,
  });
}));

router.post(["/attendance/start-break", "/attendance/break-start"], requirePermission("attendance.record"), asyncHandler(async (req, res) => {
  const userId = (req as any).userId;
  const [user] = await db.select({ id: users.id, name: users.name }).from(users).where(eq(users.id, userId));
  if (!user) throw createError("Unauthorized", 401);

  const existing = await currentShift(userId);

  if (!existing || !existing.checkInAt || existing.status === "ABSENT") {
    throw createError("You must check in first before taking a break", 400);
  }
  if (existing.checkOutAt) {
    throw createError("Cannot take break after checking out", 400);
  }
  if (existing.breakStatus === "ON_BREAK") {
    throw createError("Already on break", 400);
  }

  const now = new Date();

  // Smart Break Auto-Pause: pause any running task timer in time_entries
  try {
    const runningTimers = await db
      .select()
      .from(timeEntriesTable)
      .where(and(eq(timeEntriesTable.userId, userId), isNull(timeEntriesTable.endedAt)));

    for (const timer of runningTimers) {
      const durMin = Math.max(1, Math.round((now.getTime() - new Date(timer.startedAt).getTime()) / 60000));
      await db.update(timeEntriesTable).set({
        endedAt: now,
        durationMin: durMin,
        note: timer.note ? `${timer.note} (Auto-paused on break)` : "Auto-paused during break",
      }).where(eq(timeEntriesTable.id, timer.id));
    }
  } catch (timerErr) {
    // Non-fatal if timer pause fails
  }

  const [updated] = await db.update(attendance)
    .set({ breakStartAt: now, breakStatus: "ON_BREAK" })
    .where(eq(attendance.id, existing.id))
    .returning();

  return res.json({
    ...updated,
    userName: user.name,
    checkInAt: updated.checkInAt?.toISOString() ?? null,
    checkOutAt: updated.checkOutAt?.toISOString() ?? null,
    breakStartAt: updated.breakStartAt?.toISOString() ?? null,
    breakEndAt: updated.breakEndAt?.toISOString() ?? null,
    breakDurationMin: updated.breakDurationMin ?? 0,
    breakStatus: updated.breakStatus,
  });
}));

router.post(["/attendance/end-break", "/attendance/break-end"], requirePermission("attendance.record"), asyncHandler(async (req, res) => {
  const userId = (req as any).userId;
  const [user] = await db.select({ id: users.id, name: users.name }).from(users).where(eq(users.id, userId));
  if (!user) throw createError("Unauthorized", 401);

  const existing = await currentShift(userId);

  if (!existing || existing.breakStatus !== "ON_BREAK" || !existing.breakStartAt) {
    throw createError("No active break found to end", 400);
  }

  const now = new Date();
  const breakStart = new Date(existing.breakStartAt);
  const addedMin = Math.max(1, Math.round((now.getTime() - breakStart.getTime()) / 60000));
  const totalBreakMin = (existing.breakDurationMin || 0) + addedMin;

  const [updated] = await db.update(attendance)
    .set({ breakEndAt: now, breakDurationMin: totalBreakMin, breakStatus: "IDLE" })
    .where(eq(attendance.id, existing.id))
    .returning();

  return res.json({
    ...updated,
    userName: user.name,
    checkInAt: updated.checkInAt?.toISOString() ?? null,
    checkOutAt: updated.checkOutAt?.toISOString() ?? null,
    breakStartAt: updated.breakStartAt?.toISOString() ?? null,
    breakEndAt: updated.breakEndAt?.toISOString() ?? null,
    breakDurationMin: updated.breakDurationMin,
    breakStatus: updated.breakStatus,
  });
}));

router.post("/attendance/overtime-check-in", requirePermission("attendance.record"), asyncHandler(async (req, res) => {
  const userId = (req as any).userId;
  const [user] = await db.select({ id: users.id, name: users.name }).from(users).where(eq(users.id, userId));
  if (!user) throw createError("Unauthorized", 401);

  const existing = await currentShift(userId);

  if (!existing || !existing.checkInAt || existing.status === "ABSENT") {
    throw createError("You must check in for regular work first", 400);
  }
  if (!existing.checkOutAt) {
    throw createError("You must check out of regular work first before starting overtime", 400);
  }
  if (existing.overtimeCheckInAt) {
    throw createError("Overtime has already been started today", 400);
  }

  const now = new Date();
  const [updated] = await db.update(attendance)
    .set({ overtimeCheckInAt: now })
    .where(eq(attendance.id, existing.id))
    .returning();

  return res.json({
    ...updated,
    userName: user.name,
    checkInAt: updated.checkInAt?.toISOString() ?? null,
    checkOutAt: updated.checkOutAt?.toISOString() ?? null,
    overtimeCheckInAt: updated.overtimeCheckInAt?.toISOString() ?? null,
    overtimeCheckOutAt: updated.overtimeCheckOutAt?.toISOString() ?? null,
  });
}));

router.post("/attendance/overtime-check-out", requirePermission("attendance.record"), asyncHandler(async (req, res) => {
  const userId = (req as any).userId;
  const [user] = await db.select({ id: users.id, name: users.name }).from(users).where(eq(users.id, userId));
  if (!user) throw createError("Unauthorized", 401);

  const existing = await currentShift(userId);

  if (!existing) {
    throw createError("No attendance record found for today", 400);
  }
  if (!existing.overtimeCheckInAt) {
    throw createError("Overtime has not been started today", 400);
  }
  if (existing.overtimeCheckOutAt) {
    throw createError("Overtime has already been checked out today", 400);
  }

  const now = new Date();
  const settings = await db.query.agencySettings.findFirst({
    where: eq(agencySettings.id, "default"),
  });
  // One total for the day: the automatic window (standard end -> check-out) and the manual session are
  // merged, so time that appears in both is counted once. The result is a new PENDING request.
  const [updated] = await db.update(attendance)
    .set({
      overtimeCheckOutAt: now,
      ...overtimeClaim(overtimeMinutes({ ...existing, overtimeCheckOutAt: now }, settings)),
    })
    .where(eq(attendance.id, existing.id))
    .returning();

  return res.json({
    ...updated,
    userName: user.name,
    checkInAt: updated.checkInAt?.toISOString() ?? null,
    checkOutAt: updated.checkOutAt?.toISOString() ?? null,
    overtimeCheckInAt: updated.overtimeCheckInAt?.toISOString() ?? null,
    overtimeCheckOutAt: updated.overtimeCheckOutAt?.toISOString() ?? null,
  });
}));

// ---------------------------------------------------------------------------------------------
// Overtime approval (Phase 4). Overtime is paid only after a manager approves it.
// ---------------------------------------------------------------------------------------------
const OVERTIME_STATUSES = ["PENDING", "APPROVED", "REJECTED"] as const;

// GET /api/attendance/overtime/access: does the web app show the Approve / Reject buttons? Same rule as the POSTs.
router.get("/attendance/overtime/access", requirePermission("attendance.view"), asyncHandler(async (req, res) => {
  return res.json({ canApprove: canApproveOvertime(req) });
}));

// GET /api/attendance/overtime?status=PENDING|APPROVED|REJECTED&month=YYYY-MM[&userId=]
router.get("/attendance/overtime", requirePermission("attendance.view"), asyncHandler(async (req, res) => {
  const { status, month, userId } = req.query as Record<string, string>;
  const requesterId = (req as any).userId as string;
  const canReviewAll = canApproveOvertime(req);

  const conditions = [sql`${attendance.overtimeMin} > 0`];
  if (status) {
    const upper = String(status).toUpperCase();
    if (!(OVERTIME_STATUSES as readonly string[]).includes(upper)) {
      throw createError("status must be PENDING, APPROVED or REJECTED", 400, undefined, "status");
    }
    conditions.push(eq(attendance.overtimeStatus, upper));
  } else {
    conditions.push(sql`${attendance.overtimeStatus} IS NOT NULL`);
  }
  if (month) {
    const info = parseMonth(month);
    if (!info) throw createError("month must be in YYYY-MM format", 400, undefined, "month");
    conditions.push(gte(attendance.date, info.startDate));
    conditions.push(lte(attendance.date, info.endDate));
  }
  if (!canReviewAll) {
    conditions.push(eq(attendance.userId, requesterId));
  } else if (userId) {
    if (!isValidUUID(userId)) throw createError("Invalid userId format", 400);
    conditions.push(eq(attendance.userId, userId));
  }

  const rows = await db
    .select({
      id: attendance.id,
      userId: attendance.userId,
      userName: users.name,
      date: attendance.date,
      checkInAt: attendance.checkInAt,
      checkOutAt: attendance.checkOutAt,
      overtimeCheckInAt: attendance.overtimeCheckInAt,
      overtimeCheckOutAt: attendance.overtimeCheckOutAt,
      overtimeMin: attendance.overtimeMin,
      overtimeStatus: attendance.overtimeStatus,
      overtimeApprovedMin: attendance.overtimeApprovedMin,
      overtimeApprovedBy: attendance.overtimeApprovedBy,
      overtimeApprovedAt: attendance.overtimeApprovedAt,
      overtimeReviewNote: attendance.overtimeReviewNote,
    })
    .from(attendance)
    .innerJoin(users, eq(users.id, attendance.userId))
    .where(and(...conditions))
    .orderBy(desc(attendance.date))
    .limit(500);

  const cap = PAYROLL_RULES.maxOvertimeHoursPerDay * 60;
  return res.json(rows.map((r) => ({
    id: r.id,
    attendanceId: r.id,
    userId: r.userId,
    userName: r.userName,
    date: r.date,
    checkInAt: r.checkInAt?.toISOString() ?? null,
    checkOutAt: r.checkOutAt?.toISOString() ?? null,
    overtimeCheckInAt: r.overtimeCheckInAt?.toISOString() ?? null,
    overtimeCheckOutAt: r.overtimeCheckOutAt?.toISOString() ?? null,
    overtimeMin: r.overtimeMin,
    overtimeHours: round2(r.overtimeMin / 60),
    payableHoursCap: PAYROLL_RULES.maxOvertimeHoursPerDay,
    cappedHours: round2(Math.min(r.overtimeMin, cap) / 60),
    status: r.overtimeStatus,
    approvedMin: r.overtimeApprovedMin,
    approvedBy: r.overtimeApprovedBy,
    approvedAt: r.overtimeApprovedAt?.toISOString() ?? null,
    reviewNote: r.overtimeReviewNote,
  })));
}));

async function reviewOvertime(req: any, res: any, decision: "APPROVED" | "REJECTED") {
  const id = req.params.id as string;
  if (!isValidUUID(id)) throw createError("Invalid overtime id format", 400);
  const actorId = req.userId as string;

  const [row] = await db.select().from(attendance).where(eq(attendance.id, id)).limit(1);
  if (!row || !row.overtimeStatus) throw createError("Overtime request not found", 404);
  if (row.userId === actorId) {
    throw createError(`Forbidden: You cannot ${decision === "APPROVED" ? "approve" : "reject"} your own overtime`, 403);
  }
  if (row.overtimeStatus !== "PENDING") {
    throw createError(`Overtime request has already been ${row.overtimeStatus.toLowerCase()}`, 409);
  }
  const month = row.date.slice(0, 7);

  const body = req.body && typeof req.body === "object" ? req.body : {};
  let approvedMin: number | null = null;
  if (decision === "APPROVED") {
    if (body.approvedMinutes !== undefined && body.approvedMinutes !== null && body.approvedMinutes !== "") {
      const n = Number(body.approvedMinutes);
      if (!Number.isInteger(n) || n < 1 || n > row.overtimeMin) {
        throw createError(`approvedMinutes must be a whole number between 1 and ${row.overtimeMin}`, 400, undefined, "approvedMinutes");
      }
      approvedMin = n;
    } else {
      approvedMin = row.overtimeMin;
    }
  }
  const note = typeof (body.reason ?? body.note) === "string" ? String(body.reason ?? body.note).trim().slice(0, 500) || null : null;

  // The finalized check and the update run under the same per-month lock that "finalize" takes, so a review
  // can never slip in after the month's payslips were saved (QA M7).
  const updated = await db.transaction(async (tx) => {
    const executor = tx as unknown as typeof db;
    await lockPayrollMonth(executor, month);
    if (await isMonthFinalized(executor, month)) {
      throw createError(`Payroll for ${month} is finalized. A Super Admin must reopen it before overtime can change.`, 409, "PAYROLL_FINALIZED");
    }
    const [result] = await executor
      .update(attendance)
      .set({
        overtimeStatus: decision,
        overtimeApprovedMin: approvedMin,
        overtimeApprovedBy: actorId,
        overtimeApprovedAt: new Date(),
        overtimeReviewNote: note,
      })
      .where(and(eq(attendance.id, id), eq(attendance.overtimeStatus, "PENDING")))
      .returning();
    return result;
  });
  if (!updated) throw createError("Overtime request was already processed", 409);

  try {
    await NotificationService.createNotification({
      userId: updated.userId,
      title: decision === "APPROVED" ? "Overtime approved" : "Overtime rejected",
      message: `Your overtime on ${updated.date} (${round2(updated.overtimeMin / 60)}h) was ${decision}.`,
      type: "ATTENDANCE",
      priority: "MEDIUM",
      referenceId: updated.id,
      referenceType: "OVERTIME",
      createdBy: actorId,
    } as any);
  } catch (e) {
    notificationLogger.warn({ err: e }, "Failed to notify user on overtime review");
  }

  return res.json({
    id: updated.id,
    userId: updated.userId,
    date: updated.date,
    overtimeMin: updated.overtimeMin,
    status: updated.overtimeStatus,
    approvedMin: updated.overtimeApprovedMin,
    approvedBy: updated.overtimeApprovedBy,
    approvedAt: updated.overtimeApprovedAt?.toISOString() ?? null,
    reviewNote: updated.overtimeReviewNote,
  });
}

// POST /api/attendance/overtime/:id/approve  (a manager, see lib/overtimeAccess.ts; never your own)
router.post("/attendance/overtime/:id/approve", ...requireOvertimeApprover, validateBody(ApproveOvertimeBody), asyncHandler(async (req, res) => {
  return reviewOvertime(req, res, "APPROVED");
}));

// POST /api/attendance/overtime/:id/reject  (a manager, see lib/overtimeAccess.ts; never your own)
router.post("/attendance/overtime/:id/reject", ...requireOvertimeApprover, validateBody(RejectOvertimeBody), asyncHandler(async (req, res) => {
  return reviewOvertime(req, res, "REJECTED");
}));

// ---------------------------------------------------------------------------------------------
// Attendance corrections. The employee asks for a day of their own; someone with attendance.manage decides, or corrects
// a day directly. Nobody decides on or corrects their own day, but everybody can withdraw their own open request. Every
// correction stays in attendance_corrections.
// ---------------------------------------------------------------------------------------------

// GET /api/attendance/corrections?status=&month=&userId=  (own ones; everybody's for attendance managers)
router.get("/attendance/corrections", requirePermission("attendance.view"), asyncHandler(async (req, res) => {
  const { status, month, userId } = req.query as Record<string, string>;
  const conditions = [];
  if (!hasPermission(req, "attendance.manage")) {
    conditions.push(eq(attendanceCorrectionsTable.userId, (req as any).userId as string));
  } else if (userId) {
    if (!isValidUUID(userId)) throw createError("Invalid userId format", 400);
    conditions.push(eq(attendanceCorrectionsTable.userId, userId));
  }
  if (status) {
    const upper = String(status).toUpperCase();
    if (!["PENDING", "APPROVED", "REJECTED", "WITHDRAWN"].includes(upper)) {
      throw createError("status must be PENDING, APPROVED, REJECTED or WITHDRAWN", 400, undefined, "status");
    }
    conditions.push(eq(attendanceCorrectionsTable.status, upper));
  }
  if (month) {
    const info = parseMonth(month);
    if (!info) throw createError("month must be in YYYY-MM format", 400, undefined, "month");
    conditions.push(gte(attendanceCorrectionsTable.date, info.startDate), lte(attendanceCorrectionsTable.date, info.endDate));
  }

  const rows = await db
    .select({ correction: attendanceCorrectionsTable, day: attendance })
    .from(attendanceCorrectionsTable)
    .leftJoin(attendance, and(eq(attendance.userId, attendanceCorrectionsTable.userId), eq(attendance.date, attendanceCorrectionsTable.date)))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(attendanceCorrectionsTable.createdAt))
    .limit(500);
  const people = [...new Set(rows.flatMap(({ correction: c }) => [c.userId, c.requestedBy, c.decidedBy]).filter((id): id is string => !!id))];
  const accounts = people.length > 0
    ? await db.select({ id: users.id, name: users.name, deletedAt: users.deletedAt }).from(users).where(inArray(users.id, people))
    : [];
  const names = new Map(accounts.map((u) => [u.id, u.name]));
  const left = new Set(accounts.filter((u) => u.deletedAt).map((u) => u.id));
  const previews = await previewCorrections(
    db,
    rows.filter((r) => r.correction.status === "PENDING").map((r) => ({ ...r, employeeLeft: left.has(r.correction.userId) })),
  );
  return res.json(rows.map(({ correction: c, day }) => ({
    ...correctionToApi(c),
    userName: names.get(c.userId) ?? null,
    requestedByName: c.requestedBy ? names.get(c.requestedBy) ?? null : null,
    decidedByName: c.decidedBy ? names.get(c.decidedBy) ?? null : null,
    // The day as it stands now, next to what is asked for.
    current: day ? dayValues(day) : null,
    // Pending requests only: what approving would do now.
    preview: previews.get(c.id) ?? null,
  })));
}));

// POST /api/attendance/corrections { date, checkIn?, checkOut?, checkOutNextDay?, status?, reason }: ask for your own day
router.post("/attendance/corrections", requirePermission("attendance.record"), validateBody(RequestAttendanceCorrectionBody), asyncHandler(async (req, res) => {
  const userId = (req as any).userId as string;
  const ask = parseCorrection(req.body);

  const correction = await db.transaction(async (tx) => {
    const executor = tx as unknown as typeof db;
    // The same checks as at approval, so a request that could never be approved is refused now.
    await checkCorrection(executor, userId, ask);
    const [row] = await executor
      .insert(attendanceCorrectionsTable)
      .values({ userId, requestedBy: userId, ...ask })
      .onConflictDoNothing()
      .returning();
    if (!row) throw createError(`You already have a correction request for ${ask.date} waiting for a decision`, 409, "CORRECTION_PENDING", "date");
    return row;
  });

  try {
    const [user] = await db.select({ name: users.name }).from(users).where(eq(users.id, userId));
    await NotificationService.createNotificationsForUsers((await getCorrectionApproverIds()).filter((id) => id !== userId), {
      title: "Attendance correction requested",
      message: `${user?.name ?? "An employee"} asked for a correction of ${ask.date}: ${ask.reason}`,
      type: "ATTENDANCE",
      priority: "MEDIUM",
      referenceId: correction.id,
      referenceType: "ATTENDANCE_CORRECTION",
      createdBy: userId,
      action: "Review",
      actionUrl: "/attendance",
    });
  } catch (e) {
    notificationLogger.warn({ err: e }, "Failed to notify managers on attendance correction request");
  }
  return res.status(201).json(correctionToApi(correction));
}));

// POST /api/attendance/corrections/:id/withdraw: take back your own request while nobody has decided it
router.post("/attendance/corrections/:id/withdraw", requirePermission("attendance.record"), asyncHandler(async (req, res) => {
  const id = req.params.id as string;
  if (!isValidUUID(id)) throw createError("Invalid correction id format", 400);
  const userId = (req as any).userId as string;

  const correction = await db.transaction(async (tx) => {
    const executor = tx as unknown as typeof db;
    // The same row lock as a decision, so a request is either decided or withdrawn, never both.
    const [existing] = await executor.select().from(attendanceCorrectionsTable).where(eq(attendanceCorrectionsTable.id, id)).for("update").limit(1);
    if (!existing) throw createError("Correction request not found", 404);
    if (existing.userId !== userId) throw createError("Forbidden: You can only withdraw your own correction request", 403);
    if (existing.status !== "PENDING") {
      throw createError(`Correction request has already been ${existing.status.toLowerCase()}`, 409);
    }
    const [row] = await executor
      .update(attendanceCorrectionsTable)
      .set({ status: "WITHDRAWN", decidedAt: new Date() })
      .where(eq(attendanceCorrectionsTable.id, id))
      .returning();
    return row;
  });

  try {
    const [user] = await db.select({ name: users.name }).from(users).where(eq(users.id, userId));
    await NotificationService.createNotificationsForUsers((await getCorrectionApproverIds()).filter((approver) => approver !== userId), {
      title: "Correction request withdrawn",
      message: `${user?.name ?? "An employee"} withdrew the correction request for ${correction.date}. Nothing to decide.`,
      type: "ATTENDANCE",
      priority: "LOW",
      referenceId: correction.id,
      referenceType: "ATTENDANCE_CORRECTION",
      createdBy: userId,
      actionUrl: "/attendance",
    });
  } catch (e) {
    notificationLogger.warn({ err: e }, "Failed to notify managers on a withdrawn attendance correction");
  }
  return res.json(correctionToApi(correction));
}));

/** Tells the employee when a correction sent approved (paid) overtime back to review, or removed it. */
const overtimeNote = (review: "NEEDED" | "REMOVED" | null) =>
  review === "NEEDED" ? " The approved overtime of that day changed and needs a new review before it is paid."
    : review === "REMOVED" ? " The approved overtime of that day was removed."
      : "";

async function notifyCorrected(userId: string, actorId: string, correctionId: string, title: string, message: string) {
  try {
    await NotificationService.createNotification({
      userId, title, message, type: "ATTENDANCE", priority: "MEDIUM", referenceId: correctionId, referenceType: "ATTENDANCE_CORRECTION",
      createdBy: actorId, actionUrl: "/attendance",
    });
  } catch (e) {
    notificationLogger.warn({ err: e }, "Failed to notify user on attendance correction");
  }
}

// POST /api/attendance/corrections/direct { userId, date, ..., reason }: a manager corrects someone else's day
router.post("/attendance/corrections/direct", requirePermission("attendance.manage"), validateBody(CorrectAttendanceDayBody), asyncHandler(async (req, res) => {
  const actorId = (req as any).userId as string;
  const userId = req.body?.userId;
  if (typeof userId !== "string" || !isValidUUID(userId)) throw createError("userId must be a valid ID", 400, undefined, "userId");
  if (userId === actorId) throw createError("Forbidden: You cannot correct your own attendance; ask for a correction instead", 403);
  const ask = parseCorrection(req.body);
  const [user] = await db.select({ id: users.id }).from(users).where(and(eq(users.id, userId), isNull(users.deletedAt)));
  if (!user) throw createError("Employee not found", 404);

  const { correction, returnedLeave, closedRequest } = await db.transaction(async (tx) => {
    const executor = tx as unknown as typeof db;
    // The employee's own open request for this day is closed with it: approving it later would undo this correction.
    // Its row is locked before the leave lock, in the same order as a decision, so the two cannot block each other.
    const openRequest = and(
      eq(attendanceCorrectionsTable.userId, userId),
      eq(attendanceCorrectionsTable.date, ask.date),
      eq(attendanceCorrectionsTable.status, "PENDING"),
    );
    await executor.select({ id: attendanceCorrectionsTable.id }).from(attendanceCorrectionsTable).where(openRequest).for("update");
    const { before, after, returnedLeave } = await applyCorrection(executor, userId, ask, actorId);
    const closed = await executor
      .update(attendanceCorrectionsTable)
      .set({ status: "REJECTED", decidedBy: actorId, decidedAt: new Date(), decisionNote: "Corrected directly by a manager" })
      .where(openRequest)
      .returning({ id: attendanceCorrectionsTable.id });
    const [row] = await executor
      .insert(attendanceCorrectionsTable)
      .values({ userId, requestedBy: actorId, ...ask, status: "APPROVED", decidedBy: actorId, decidedAt: new Date(), before, after })
      .returning();
    return { correction: row, returnedLeave, closedRequest: closed.length > 0 };
  });
  const overtimeReview = overtimeReviewAfter(correction.before, correction.after);
  await notifyCorrected(
    userId, actorId, correction.id, "Attendance corrected",
    `Your attendance on ${ask.date} was corrected.${overtimeNote(overtimeReview)}${closedRequest ? " Your own request for this day is closed." : ""} Reason: ${ask.reason}`,
  );
  return res.status(201).json({ ...correctionToApi(correction), returnedLeave, overtimeReview });
}));

async function decideCorrection(req: any, res: any, decision: "APPROVED" | "REJECTED") {
  const id = req.params.id as string;
  if (!isValidUUID(id)) throw createError("Invalid correction id format", 400);
  const actorId = req.userId as string;
  const note = typeof req.body?.note === "string" ? req.body.note.trim().slice(0, 500) || null : null;

  const { correction, returnedLeave } = await db.transaction(async (tx) => {
    const executor = tx as unknown as typeof db;
    const [existing] = await executor.select().from(attendanceCorrectionsTable).where(eq(attendanceCorrectionsTable.id, id)).for("update").limit(1);
    if (!existing) throw createError("Correction request not found", 404);
    if (existing.userId === actorId) {
      throw createError(`Forbidden: You cannot ${decision === "APPROVED" ? "approve" : "reject"} your own correction`, 403);
    }
    if (existing.status !== "PENDING") {
      throw createError(`Correction request has already been ${existing.status.toLowerCase()}`, 409);
    }
    if (decision === "APPROVED") {
      const [owner] = await executor.select({ deletedAt: users.deletedAt }).from(users).where(eq(users.id, existing.userId));
      if (owner?.deletedAt) throw createError(EMPLOYEE_LEFT, 409, "EMPLOYEE_LEFT");
    }
    const applied = decision === "APPROVED" ? await applyCorrection(executor, existing.userId, existing, actorId) : null;
    const [row] = await executor
      .update(attendanceCorrectionsTable)
      .set({ status: decision, decidedBy: actorId, decidedAt: new Date(), decisionNote: note, before: applied?.before, after: applied?.after })
      .where(eq(attendanceCorrectionsTable.id, id))
      .returning();
    return { correction: row, returnedLeave: applied?.returnedLeave ?? null };
  });
  const word = decision === "APPROVED" ? "approved" : "rejected";
  const overtimeReview = overtimeReviewAfter(correction.before, correction.after);
  await notifyCorrected(
    correction.userId, actorId, id, `Attendance correction ${word}`,
    `Your correction of ${correction.date} was ${word}.${overtimeNote(overtimeReview)}${note ? ` Note: ${note}` : ""}`,
  );
  return res.json({ ...correctionToApi(correction), returnedLeave, overtimeReview });
}

// POST /api/attendance/corrections/:id/approve { note? }  (attendance.manage; never your own)
router.post("/attendance/corrections/:id/approve", requirePermission("attendance.manage"), validateBody(ApproveAttendanceCorrectionBody), asyncHandler(async (req, res) => {
  return decideCorrection(req, res, "APPROVED");
}));

// POST /api/attendance/corrections/:id/reject { note? }  (attendance.manage; never your own)
router.post("/attendance/corrections/:id/reject", requirePermission("attendance.manage"), validateBody(RejectAttendanceCorrectionBody), asyncHandler(async (req, res) => {
  return decideCorrection(req, res, "REJECTED");
}));

export default router;
