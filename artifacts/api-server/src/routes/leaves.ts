import { Router } from "express";
import { db } from "@workspace/db";
import {
  leaveRequestsTable as leaveRequests,
  usersTable as users,
  leaveBalancesTable,
  attendanceTable,
} from "@workspace/db/schema";
import { eq, and, sql, gte, lte, inArray } from "drizzle-orm";
import { inclusiveDayCount, isValidDateString } from "../lib/payroll-calc";
import { hasPermission, isManagerRole, requirePermission } from "../middleware/auth";
import { asyncHandler } from "../lib/asyncHandler";
import { createError } from "../middleware/errorHandler";
import { sanitizeAndValidate, isValidUUID } from "../lib/validation";
import { NotificationService } from "../services/notificationService";
import { notificationLogger } from "../lib/logger";
import { addDays, todayIST } from "../lib/ist";
import { assertMonthsOpen, auditLeave, BALANCE_COLUMNS, cutLeave, lockOpenMonths, lockUserLeave, planLeaveCut, workingDaysFor } from "../services/leaveDays";
import { validateBody } from "../middleware/validate";
import { CancelLeaveBody, CreateLeaveRequestBody, CutLeaveShortBody, RejectLeaveRequestBody } from "@workspace/api-zod";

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
  // Blank text became null above, and the list check skips null.
  if (!leaveType) throw createError(`type must be one of: ${LEAVE_TYPES.join(", ")}`, 400, "INVALID_VALUE", "type");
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
    await lockUserLeave(executor, userId);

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

/** The request, locked for a change together with everything else that touches this person's leave. */
async function lockLeave(executor: typeof db, leaveId: string) {
  const [owner] = await executor.select({ userId: leaveRequests.userId }).from(leaveRequests).where(eq(leaveRequests.id, leaveId)).limit(1);
  if (!owner) throw createError("Not found", 404);
  await lockUserLeave(executor, owner.userId);
  const [leave] = await executor.select().from(leaveRequests).where(eq(leaveRequests.id, leaveId)).for("update").limit(1);
  if (!leave) throw createError("Not found", 404);
  return leave;
}

router.post("/leaves/:id/approve", requirePermission("leave.approve"), asyncHandler(async (req, res) => {
  const leaveId = req.params.id as string;
  if (!isValidUUID(leaveId)) {
    throw createError("Invalid leave request ID format", 400);
  }
  const userId = (req as any).userId;

  // One transaction: status, balance and attendance change together or not at all.
  const updated = await db.transaction(async (tx) => {
    const executor = tx as unknown as typeof db;
    const existing = await lockLeave(executor, leaveId);
    if (existing.userId === userId) {
      throw createError("Forbidden: You cannot approve your own leave request", 403);
    }
    if (existing.status !== "PENDING") {
      throw createError(`Leave request has already been ${existing.status.toLowerCase()}`, 409);
    }

    // A finalized month's payslips are saved: approving now would charge the balance without giving the pay back.
    // Same per-month lock as "finalize", months taken in calendar order.
    await lockOpenMonths(executor, existing.startDate, existing.endDate, "this leave can be approved");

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
        .values(days.map((d) => ({ userId: existing.userId, date: d, status: "ON_LEAVE", checkInAt: null as Date | null })))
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

router.post("/leaves/:id/reject", requirePermission("leave.approve"), validateBody(RejectLeaveRequestBody), asyncHandler(async (req, res) => {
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

// ---------------------------------------------------------------------------------------------
// Withdraw, cancel, cut short. The employee takes back a request while it is pending. Once approved, only someone who
// may approve leave ends it, and only for days that have not passed (today counts as not passed).
// ---------------------------------------------------------------------------------------------

// POST /api/leaves/:id/withdraw: your own pending request
router.post("/leaves/:id/withdraw", requirePermission("leave.apply"), asyncHandler(async (req, res) => {
  const leaveId = req.params.id as string;
  if (!isValidUUID(leaveId)) throw createError("Invalid leave request ID format", 400);
  const updated = await db.transaction(async (tx) => {
    const executor = tx as unknown as typeof db;
    const existing = await lockLeave(executor, leaveId);
    if (existing.userId !== (req as any).userId) throw createError("Forbidden: You can only withdraw your own leave request", 403);
    if (existing.status === "APPROVED") {
      throw createError("This leave is already approved. Ask someone who approves leave to cancel it.", 409, "LEAVE_APPROVED");
    }
    if (existing.status !== "PENDING") throw createError(`Leave request has already been ${existing.status.toLowerCase()}`, 409);
    const [row] = await executor.update(leaveRequests).set({ status: "CANCELLED" }).where(eq(leaveRequests.id, leaveId)).returning();
    await auditLeave(executor, existing.userId, "LEAVE_WITHDRAWN", existing, null);
    return row;
  });

  // The people who were asked to decide on it need not any more.
  try {
    const [owner] = await db.select({ name: users.name }).from(users).where(eq(users.id, updated.userId)).limit(1);
    const approverIds = (await NotificationService.getLeaveApproverIds()).filter((id) => id !== updated.userId);
    await NotificationService.createNotificationsForUsers(approverIds, {
      title: "Leave request withdrawn",
      message: `${owner?.name ?? "An employee"} withdrew the ${updated.type} leave request (${updated.startDate} to ${updated.endDate}). Nothing to decide.`,
      type: "LEAVE",
      priority: "LOW",
      referenceId: updated.id,
      referenceType: "LEAVE",
      createdBy: updated.userId,
    });
  } catch (e) {
    notificationLogger.warn({ err: e }, "Failed to notify approvers of a withdrawn leave request");
  }
  return res.json({ ...updated, createdAt: updated.createdAt?.toISOString() ?? null });
}));

type LeaveRow = typeof leaveRequests.$inferSelect;

function assertEndable(leave: LeaveRow, actorId: string) {
  if (leave.userId === actorId) throw createError("Forbidden: You cannot cancel or shorten your own approved leave", 403);
  if (leave.status !== "APPROVED") throw createError("Only approved leave can be cancelled or cut short", 409, "LEAVE_NOT_APPROVED");
  if (leave.endDate < todayIST()) {
    throw createError("This leave is over, so it cannot be cancelled. If the person worked on one of the days, correct that day on the Attendance page.", 409, "LEAVE_OVER");
  }
}

/** The first day to free: after the last day of leave that is kept, or, without one, today (or the start of a later leave). */
function firstFreedDay(leave: LeaveRow, lastDay: unknown): string {
  const today = todayIST();
  if (lastDay === undefined) return leave.startDate > today ? leave.startDate : today;
  if (!isValidDateString(lastDay)) throw createError("lastDay must be a real date as YYYY-MM-DD", 400, undefined, "lastDay");
  // The person checked in after the list was opened, so the leave now starts later than the day that was chosen from it.
  if (lastDay < leave.startDate && lastDay >= addDays(today, -1)) {
    throw createError(
      `This leave now runs from ${leave.startDate} to ${leave.endDate}, so it cannot end on ${lastDay}. Nothing was changed. Please look at it again. To end all of it, cancel the leave.`,
      409,
      "LEAVE_CHANGED",
    );
  }
  // One day has no earlier last day, for example after another approver already cut the leave short.
  if (leave.startDate === leave.endDate) {
    throw createError(
      `This leave is now only on ${leave.startDate}, so it cannot be cut short. Nothing was changed. To end it, cancel the leave.`,
      409,
      "LEAVE_CHANGED",
    );
  }
  if (lastDay < leave.startDate || lastDay >= leave.endDate) {
    throw createError(`The new last day must be from ${leave.startDate} to ${addDays(leave.endDate, -1)}`, 400, undefined, "lastDay");
  }
  if (addDays(lastDay, 1) < today) throw createError("Days that have passed stay taken. The new last day can be yesterday at the earliest.", 400, undefined, "lastDay");
  return addDays(lastDay, 1);
}

// GET /api/leaves/:id/unused[?lastDay=]: what cancelling (or cutting after lastDay) gives back, for the confirm dialog
router.get("/leaves/:id/unused", requirePermission("leave.approve"), asyncHandler(async (req, res) => {
  const leaveId = req.params.id as string;
  if (!isValidUUID(leaveId)) throw createError("Invalid leave request ID format", 400);
  const [leave] = await db.select().from(leaveRequests).where(eq(leaveRequests.id, leaveId)).limit(1);
  if (!leave) throw createError("Not found", 404);
  assertEndable(leave, (req as any).userId);
  const from = firstFreedDay(leave, req.query.lastDay);
  await assertMonthsOpen(db, from, leave.endDate, "this leave can change");
  const cut = await planLeaveCut(db, leave, from);
  // includesToday: today stops being leave too, so it becomes an absence unless the person checks in. Not on a
  // holiday or weekly day off: a holiday added after the approval leaves the day's leave row in place.
  const today = todayIST();
  const includesToday = cut.freed.includes(today) && (await workingDaysFor(db, today, today)).length > 0;
  return res.json({ from, days: cut.freed.length, daysReturned: cut.daysReturned, whole: cut.whole, includesToday });
}));

async function endLeave(req: any, res: any, action: "LEAVE_CANCELLED" | "LEAVE_CUT_SHORT") {
  const leaveId = req.params.id as string;
  if (!isValidUUID(leaveId)) throw createError("Invalid leave request ID format", 400);
  const actorId = req.userId as string;
  const lastDay = action === "LEAVE_CUT_SHORT" ? req.body?.lastDay ?? null : undefined;
  const reason = typeof req.body?.reason === "string" ? req.body.reason.trim().slice(0, 500) || null : null;

  const { leave, cut } = await db.transaction(async (tx) => {
    const executor = tx as unknown as typeof db;
    const existing = await lockLeave(executor, leaveId);
    assertEndable(existing, actorId);
    const from = firstFreedDay(existing, lastDay);
    await lockOpenMonths(executor, from, existing.endDate, "this leave can change");
    return cutLeave(executor, existing, from, actorId, action, reason);
  });

  try {
    await NotificationService.createNotification({
      userId: leave.userId,
      title: cut.whole ? "Leave cancelled" : "Leave cut short",
      message: `Your ${leave.type} leave ${cut.whole ? `(${leave.startDate} to ${leave.endDate}) was cancelled` : `now ends on ${leave.endDate}`}.${reason ? ` Reason: ${reason}` : ""}`,
      type: "LEAVE",
      priority: "HIGH",
      referenceId: leave.id,
      referenceType: "LEAVE",
      createdBy: actorId,
    });
  } catch (e) {
    notificationLogger.warn({ err: e }, "Failed to notify user on leave cancellation");
  }
  return res.json({ ...leave, createdAt: leave.createdAt?.toISOString() ?? null, days: cut.freed.length, daysReturned: cut.daysReturned });
}

// POST /api/leaves/:id/cancel { reason? }: gives back every unused day of approved leave
router.post("/leaves/:id/cancel", requirePermission("leave.approve"), validateBody(CancelLeaveBody), asyncHandler(async (req, res) => {
  return endLeave(req, res, "LEAVE_CANCELLED");
}));

// POST /api/leaves/:id/cut-short { lastDay, reason? }: the leave ends on lastDay
router.post("/leaves/:id/cut-short", requirePermission("leave.approve"), validateBody(CutLeaveShortBody), asyncHandler(async (req, res) => {
  return endLeave(req, res, "LEAVE_CUT_SHORT");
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
