import { Router } from "express";
import { db } from "@workspace/db";
import {
  leaveRequestsTable as leaveRequests,
  usersTable as users,
  leaveBalancesTable,
  attendanceTable,
  holidaysTable as holidays,
  agencySettingsTable,
} from "@workspace/db/schema";
import { eq, and, sql, gte, lte, inArray } from "drizzle-orm";
import { inclusiveDayCount, isValidDateString, parseWeeklyWorkingDays, workingDatesInRange } from "../lib/payroll-calc";
import { hasPermission, isManagerRole, requirePermission } from "../middleware/auth";
import { asyncHandler } from "../lib/asyncHandler";
import { createError } from "../middleware/errorHandler";
import { sanitizeAndValidate, isValidUUID } from "../lib/validation";
import { NotificationService } from "../services/notificationService";
import { notificationLogger } from "../lib/logger";
import { isMonthFinalized, lockPayrollMonth } from "../lib/payroll-service";
import { validateBody } from "../middleware/validate";
import { CreateLeaveRequestBody } from "@workspace/api-zod";

const router = Router();

router.get("/leaves", requirePermission("leave.view"), asyncHandler(async (req, res) => {
  const { userId, status } = req.query as Record<string, string>;
  const requesterId = (req as any).userId;

  // Manager-class roles (root, managers, HR, ...), delegated admins and anyone holding leave.approve see other
  // people's leaves. Everyone else gets their own, whatever role label they carry, and `?userId=` cannot widen it.
  const canSeeAll =
    isManagerRole((req as any).userSystemRole) ||
    Boolean((req as any).userIsDelegatedAdmin) ||
    hasPermission(req, "leave.approve");
  const conditions = [];
  if (!canSeeAll) {
    conditions.push(eq(leaveRequests.userId, requesterId));
  } else if (userId) {
    if (!isValidUUID(userId)) {
      throw createError("Invalid userId format", 400);
    }
    conditions.push(eq(leaveRequests.userId, userId));
  }
  if (status) conditions.push(eq(leaveRequests.status, status as any));

  const [allLeaves, allUsers] = await Promise.all([
    db.select().from(leaveRequests)
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(sql`created_at desc`),
    db.select({ id: users.id, name: users.name }).from(users),
  ]);

  const userMap = new Map(allUsers.map((u) => [u.id, u.name]));
  return res.json(
    allLeaves.map((l) => ({
      ...l,
      userName: userMap.get(l.userId) ?? "Unknown",
      createdAt: l.createdAt?.toISOString() ?? null,
    }))
  );
}));

// ---------------------------------------------------------------------------------------------
// Leave rules (Phase 4): validated ranges, overlap and balance checks, atomic approval.
// ---------------------------------------------------------------------------------------------
const LEAVE_TYPES = ["CASUAL", "SICK", "EARNED", "UNPAID"] as const;
type LeaveType = (typeof LEAVE_TYPES)[number];
const MAX_LEAVE_RANGE_DAYS = 60;
const DEFAULT_BALANCE = { casualTotal: 12, sickTotal: 6, earnedTotal: 15 } as const;

const BALANCE_COLUMNS = {
  CASUAL: { used: "casualUsed", total: "casualTotal" },
  SICK: { used: "sickUsed", total: "sickTotal" },
  EARNED: { used: "earnedUsed", total: "earnedTotal" },
} as const;

/** Working days (configured weekdays, not holidays) in [start, end]. */
async function workingDaysFor(executor: typeof db, start: string, end: string): Promise<string[]> {
  const [settings] = await executor
    .select({ workingDays: agencySettingsTable.workingDays })
    .from(agencySettingsTable)
    .where(eq(agencySettingsTable.id, "default"))
    .limit(1);
  const weekly = parseWeeklyWorkingDays(settings?.workingDays);
  const holidayRows = await executor
    .select({ date: holidays.date })
    .from(holidays)
    .where(and(gte(holidays.date, start), lte(holidays.date, end)));
  return workingDatesInRange(start, end, weekly, holidayRows.map((h) => h.date));
}

router.post("/leaves", requirePermission("leave.apply"), validateBody(CreateLeaveRequestBody), asyncHandler(async (req, res) => {
  const { type, startDate, endDate, reason } = (req.body || {}) as {
    type?: string;
    startDate?: string;
    endDate?: string;
    reason?: string;
  };
  const sanitized = sanitizeAndValidate(
    { type, startDate, endDate, reason },
    {
      enums: { type: [...LEAVE_TYPES] },
      textDates: ["startDate", "endDate"],
    }
  );
  const leaveType = sanitized.type as LeaveType;
  const start = sanitized.startDate as string;
  const end = sanitized.endDate as string;

  if (!isValidDateString(start)) throw createError("startDate must be a real date as YYYY-MM-DD", 400, undefined, "startDate");
  if (!isValidDateString(end)) throw createError("endDate must be a real date as YYYY-MM-DD", 400, undefined, "endDate");
  if (start > end) throw createError("startDate must be on or before endDate", 400, undefined, "endDate");
  if (start.slice(0, 4) !== end.slice(0, 4)) {
    throw createError("A leave request cannot span two calendar years; please submit one request per year", 400, undefined, "endDate");
  }
  const calendarDays = inclusiveDayCount(start, end);
  if (calendarDays > MAX_LEAVE_RANGE_DAYS) {
    throw createError(`A leave request can cover at most ${MAX_LEAVE_RANGE_DAYS} days (requested ${calendarDays})`, 400, undefined, "endDate");
  }
  if (typeof sanitized.reason === "string" && sanitized.reason.length > 1000) {
    throw createError("reason is too long (max 1000 characters)", 400, undefined, "reason");
  }

  const userId = (req as any).userId;
  const [user] = await db.select({ name: users.name }).from(users).where(eq(users.id, userId)).limit(1);
  if (!user) throw createError("User not found", 404);

  const year = parseInt(start.slice(0, 4), 10);

  const leave = await db.transaction(async (tx) => {
    const executor = tx as unknown as typeof db;
    // Serialize one user's leave applications so the overlap and balance checks cannot race.
    await executor.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${"leave:" + userId}))`);

    const days = await workingDaysFor(executor, start, end);
    if (days.length === 0) {
      throw createError("The selected range has no working days (weekly offs and holidays are excluded)", 400, "NO_WORKING_DAYS", "startDate");
    }

    const overlapping = await executor
      .select({ id: leaveRequests.id, startDate: leaveRequests.startDate, endDate: leaveRequests.endDate, status: leaveRequests.status })
      .from(leaveRequests)
      .where(and(
        eq(leaveRequests.userId, userId),
        inArray(leaveRequests.status, ["PENDING", "APPROVED"]),
        lte(leaveRequests.startDate, end),
        gte(leaveRequests.endDate, start),
      ))
      .limit(1);
    if (overlapping.length > 0) {
      const o = overlapping[0];
      throw createError(
        `You already have a ${o.status.toLowerCase()} leave request for ${o.startDate} to ${o.endDate} that overlaps these dates`,
        409,
        "LEAVE_OVERLAP",
        "startDate",
      );
    }

    if (leaveType !== "UNPAID") {
      const cols = BALANCE_COLUMNS[leaveType];
      const [bal] = await executor
        .select()
        .from(leaveBalancesTable)
        .where(and(eq(leaveBalancesTable.userId, userId), eq(leaveBalancesTable.year, year)))
        .limit(1);
      const total = Number((bal as any)?.[cols.total] ?? (DEFAULT_BALANCE as any)[cols.total]) || 0;
      const used = Number((bal as any)?.[cols.used] ?? 0) || 0;

      // Days already requested (pending) of the same type in the same year also count against the balance.
      const pending = await executor
        .select({ startDate: leaveRequests.startDate, endDate: leaveRequests.endDate })
        .from(leaveRequests)
        .where(and(
          eq(leaveRequests.userId, userId),
          eq(leaveRequests.type, leaveType),
          eq(leaveRequests.status, "PENDING"),
          gte(leaveRequests.startDate, `${year}-01-01`),
          lte(leaveRequests.startDate, `${year}-12-31`),
        ));
      let pendingDays = 0;
      for (const p of pending) pendingDays += (await workingDaysFor(executor, p.startDate, p.endDate)).length;

      const remaining = total - used - pendingDays;
      if (days.length > remaining) {
        throw createError(
          `Insufficient ${leaveType.toLowerCase()} leave balance: ${days.length} day(s) requested, ${Math.max(0, remaining)} available`,
          400,
          "INSUFFICIENT_BALANCE",
          "type",
        );
      }
    }

    const [row] = await executor.insert(leaveRequests).values({
      userId,
      type: leaveType,
      startDate: start,
      endDate: end,
      reason: sanitized.reason ?? null,
    }).returning();
    return row;
  });

  // Notify the people who can decide on it
  try {
    const approverIds = (await NotificationService.getLeaveApproverIds()).filter((id) => id !== userId);
    await NotificationService.createNotificationsForUsers(approverIds, {
      title: "📋 New Leave Request",
      message: `${user.name} submitted a ${leaveType} leave request (${start} to ${end}).`,
      type: "LEAVE",
      priority: "HIGH",
      referenceId: leave.id,
      referenceType: "LEAVE",
      createdBy: userId,
      action: "Review Leave",
      actionUrl: "/leaves",
    });
  } catch (e) {
    notificationLogger.warn({ err: e }, "Failed to send notifications for leave request");
  }

  return res.status(201).json({ ...leave, userName: user.name, createdAt: leave.createdAt?.toISOString() ?? null });
}));

router.post("/leaves/:id/approve", requirePermission("leave.approve"), asyncHandler(async (req, res) => {
  const leaveId = req.params.id as string;
  if (!isValidUUID(leaveId)) {
    throw createError("Invalid leave request ID format", 400);
  }
  const userId = (req as any).userId;

  // One transaction: status, balance and attendance change together or not at all.
  const updated = await db.transaction(async (tx) => {
    const executor = tx as unknown as typeof db;
    const [existing] = await executor
      .select()
      .from(leaveRequests)
      .where(eq(leaveRequests.id, leaveId))
      .for("update")
      .limit(1);
    if (!existing) throw createError("Not found", 404);
    if (existing.userId === userId) {
      throw createError("Forbidden: You cannot approve your own leave request", 403);
    }
    if (existing.status !== "PENDING") {
      throw createError(`Leave request has already been ${existing.status.toLowerCase()}`, 409);
    }

    // A finalized month's payslips are saved: approving now would charge the balance without giving the pay back.
    // Same per-month lock as "finalize", months taken in calendar order.
    for (let month = existing.startDate.slice(0, 7); month <= existing.endDate.slice(0, 7); ) {
      await lockPayrollMonth(executor, month);
      if (await isMonthFinalized(executor, month)) {
        throw createError(`Payroll for ${month} is finalized. A Super Admin must reopen it before this leave can be approved.`, 409, "PAYROLL_FINALIZED");
      }
      const [y, m] = month.split("-").map(Number);
      month = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 7);
    }

    // Days the employee actually worked (PRESENT / HALF_DAY) are not leave: they are neither charged to the
    // balance nor overwritten.
    const workingDates = await workingDaysFor(executor, existing.startDate, existing.endDate);
    const workedRows = await executor
      .select({ date: attendanceTable.date })
      .from(attendanceTable)
      .where(and(
        eq(attendanceTable.userId, existing.userId),
        gte(attendanceTable.date, existing.startDate),
        lte(attendanceTable.date, existing.endDate),
        inArray(attendanceTable.status, ["PRESENT", "HALF_DAY"]),
      ));
    const worked = new Set(workedRows.map((r) => r.date));
    const days = workingDates.filter((d) => !worked.has(d));
    const year = parseInt(existing.startDate.slice(0, 4), 10);

    if (existing.type !== "UNPAID" && days.length > 0) {
      const cols = BALANCE_COLUMNS[existing.type as Exclude<LeaveType, "UNPAID">];
      await executor
        .insert(leaveBalancesTable)
        .values({ userId: existing.userId, year, ...DEFAULT_BALANCE })
        .onConflictDoNothing({ target: [leaveBalancesTable.userId, leaveBalancesTable.year] });
      const usedCol = (leaveBalancesTable as any)[cols.used];
      const totalCol = (leaveBalancesTable as any)[cols.total];
      // Atomic: increments only when the balance still covers the days.
      const bumped = await executor
        .update(leaveBalancesTable)
        .set({ [cols.used]: sql`COALESCE(${usedCol}, 0) + ${days.length}`, updatedAt: new Date() } as any)
        .where(and(
          eq(leaveBalancesTable.userId, existing.userId),
          eq(leaveBalancesTable.year, year),
          sql`COALESCE(${usedCol}, 0) + ${days.length} <= COALESCE(${totalCol}, 0)`,
        ))
        .returning({ id: leaveBalancesTable.id });
      if (bumped.length === 0) {
        throw createError("Insufficient leave balance for this request", 409, "INSUFFICIENT_BALANCE");
      }
    }

    const [row] = await executor
      .update(leaveRequests)
      .set({ status: "APPROVED", reviewedBy: userId, reviewedAt: new Date(), daysCharged: days.length })
      .where(and(eq(leaveRequests.id, leaveId), eq(leaveRequests.status, "PENDING")))
      .returning();
    if (!row) throw createError("Leave request was already processed", 409);

    if (days.length > 0) {
      // Bulk upsert. A day the employee already worked (PRESENT / HALF_DAY) is left untouched; only
      // missing, ABSENT and ON_LEAVE rows become ON_LEAVE.
      await executor
        .insert(attendanceTable)
        .values(days.map((d) => ({ userId: existing.userId, date: d, status: "ON_LEAVE", checkInAt: null })))
        .onConflictDoUpdate({
          target: [attendanceTable.userId, attendanceTable.date],
          set: { status: "ON_LEAVE" },
          setWhere: inArray(attendanceTable.status, ["ABSENT", "ON_LEAVE"]),
        });
    }
    return row;
  });

  // Notify employee
  try {
    if (updated.userId !== userId) {
      await NotificationService.createNotification({
        userId: updated.userId,
        title: "✅ Leave Request Approved",
        message: `Your ${updated.type} leave request (${updated.startDate} to ${updated.endDate}) was APPROVED.`,
        type: "LEAVE",
        priority: "HIGH",
        referenceId: updated.id,
        referenceType: "LEAVE",
        createdBy: userId,
      });
    }
  } catch (e) {
    notificationLogger.warn({ err: e }, "Failed to notify user on leave approval");
  }

  return res.json({ ...updated, createdAt: updated.createdAt?.toISOString() ?? null });
}));

router.post("/leaves/:id/reject", requirePermission("leave.approve"), asyncHandler(async (req, res) => {
  if (!isValidUUID(req.params.id as string)) {
    throw createError("Invalid leave request ID format", 400);
  }
  const userId = (req as any).userId;
  const rawReason = req.body?.reason ?? req.body?.rejectReason;
  const rejectReason = typeof rawReason === "string" ? rawReason.trim().slice(0, 500) || null : null;

  const [existing] = await db
    .select()
    .from(leaveRequests)
    .where(eq(leaveRequests.id, (req.params.id as string)))
    .limit(1);
  if (!existing) throw createError("Not found", 404);
  if (existing.userId === userId) {
    throw createError("Forbidden: You cannot reject your own leave request", 403);
  }
  if (existing.status !== "PENDING") {
    throw createError(`Leave request has already been ${existing.status.toLowerCase()}`, 409);
  }

  const [updated] = await db.update(leaveRequests)
    .set({ status: "REJECTED", reviewedBy: userId, reviewedAt: new Date(), rejectReason })
    .where(and(eq(leaveRequests.id, (req.params.id as string)), eq(leaveRequests.status, "PENDING")))
    .returning();
  if (!updated) throw createError("Leave request was already processed", 409);

  // Notify employee
  try {
    if (updated.userId !== userId) {
      await NotificationService.createNotification({
        userId: updated.userId,
        title: "❌ Leave Request Rejected",
        message: `Your ${updated.type} leave request (${updated.startDate} to ${updated.endDate}) was REJECTED.${rejectReason ? ` Reason: ${rejectReason}` : ""}`,
        type: "LEAVE",
        priority: "HIGH",
        referenceId: updated.id,
        referenceType: "LEAVE",
        createdBy: userId,
      });
    }
  } catch (e) {
    notificationLogger.warn({ err: e }, "Failed to notify user on leave rejection");
  }

  return res.json({ ...updated, createdAt: updated.createdAt?.toISOString() ?? null });
}));

// GET /api/leaves/balance?userId=&year=
router.get("/leaves/balance", requirePermission("leave.view"), asyncHandler(async (req, res) => {
  const { userId, year } = req.query as Record<string, string>;
  const requesterId = (req as any).userId;
  const requesterRole = (req as any).userRole;
  
  if (year) {
    const parsedYear = parseInt(year, 10);
    if (isNaN(parsedYear) || !Number.isFinite(parsedYear)) {
      throw createError("Invalid year format", 400);
    }
  }
  const targetYear = year ? parseInt(year, 10) : new Date().getFullYear();
  const targetUserId = requesterRole === "EMPLOYEE" ? requesterId : (userId || requesterId);
  if (!targetUserId) throw createError("userId is required", 400);
  if (!isValidUUID(targetUserId)) {
    throw createError("Invalid userId format", 400);
  }

  const [bal] = await db
    .select()
    .from(leaveBalancesTable)
    .where(and(eq(leaveBalancesTable.userId, targetUserId), eq(leaveBalancesTable.year, targetYear)))
    .limit(1);

  // Whether the web app shows the approval queue: the same permission the approve / reject routes need.
  const canApprove = hasPermission(req, "leave.approve");
  if (!bal) {
    // Return default balance if no row exists yet
    return res.json({
      userId: targetUserId,
      year: targetYear,
      canApprove,
      casualTotal: 12,
      casualUsed: 0,
      sickTotal: 6,
      sickUsed: 0,
      earnedTotal: 15,
      earnedUsed: 0,
    });
  }
  return res.json({ ...bal, canApprove });
}));

export default router;
