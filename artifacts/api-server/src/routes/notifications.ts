import { Router } from "express";
import { db } from "@workspace/db";
import { notifications } from "@workspace/db/schema";
import { eq, and, sql, ilike, or } from "drizzle-orm";
import { requirePermission } from "../middleware/auth";
import { asyncHandler } from "../lib/asyncHandler";
import { createError } from "../middleware/errorHandler";
import { isValidUUID } from "../lib/validation";
import { NotificationService } from "../services/notificationService";
import { assertOneOf } from "../lib/stateMachine";
import { parsePagination, setTotalCount, MAX_PAGE_SIZE } from "../lib/pagination";
import { validateBody } from "../middleware/validate";
import { SendAnnouncementBody } from "@workspace/api-zod";

const router = Router();

// Every route in this file is mounted behind the global `requireAuth` (routes/index.ts), so none repeats it here.

const ANNOUNCEMENT_PRIORITIES = ["LOW", "MEDIUM", "HIGH", "URGENT"] as const;
const MAX_ANNOUNCEMENT_TITLE = 200;
const MAX_ANNOUNCEMENT_MESSAGE = 2000;

// GET /notifications - List notifications for logged in user with filters
router.get("/", asyncHandler(async (req, res) => {
  const userId = (req as any).userId;
  const { type, priority, isRead, search } = req.query as Record<string, string>;

  const conditions = [eq(notifications.userId, userId)];

  if (type && type !== "ALL") {
    conditions.push(
      or(
        eq(notifications.type, type),
        eq(notifications.referenceType, type)
      )!
    );
  }

  if (priority && priority !== "ALL") {
    conditions.push(eq(notifications.priority, priority));
  }

  if (isRead !== undefined && isRead !== "ALL" && isRead !== "") {
    if (isRead === "true") {
      conditions.push(or(eq(notifications.isRead, true), sql`read_at IS NOT NULL`)!);
    } else if (isRead === "false") {
      conditions.push(and(eq(notifications.isRead, false), sql`read_at IS NULL`)!);
    }
  }

  if (search && search.trim() !== "") {
    const term = `%${search.trim()}%`;
    conditions.push(
      or(
        ilike(notifications.title, term),
        ilike(notifications.message, term)
      )!
    );
  }

  // Without `limit` the old default (100, max 200) applies. `limit`/`offset` (or `page`) select a slice and
  // `X-Total-Count` carries the number of rows matching the filters. `withTotal=false` skips that count and the
  // header: the bell and the dashboard poll read only the body.
  const page = parsePagination(req, { defaultLimit: 100, maxLimit: MAX_PAGE_SIZE });
  const where = and(...conditions);
  const withTotal = req.query.withTotal !== "false";

  const [userNotifications, totalRows, [{ unread }]] = await Promise.all([
    db.select().from(notifications).where(where).orderBy(sql`created_at desc`).limit(page.limit).offset(page.offset),
    withTotal ? db.select({ total: sql<number>`count(*)::int` }).from(notifications).where(where) : null,
    // Unread count across all of the user's notifications (not just the filtered slice). `false` is written into the
    // SQL, not sent as a parameter, so that it matches the partial index notifications_user_id_unread_idx.
    db
      .select({ unread: sql<number>`count(*)::int` })
      .from(notifications)
      .where(and(eq(notifications.userId, userId), sql`${notifications.isRead} = false`, sql`read_at IS NULL`)),
  ]);
  const unreadCount = Number(unread) || 0;
  if (totalRows) setTotalCount(res, Number(totalRows[0].total) || 0);

  return res.json({
    notifications: userNotifications.map((n) => ({
      ...n,
      isRead: Boolean(n.isRead || n.readAt),
      createdAt: n.createdAt ? n.createdAt.toISOString() : new Date().toISOString(),
      readAt: n.readAt ? n.readAt.toISOString() : null,
    })),
    unreadCount,
  });
}));

// PATCH /notifications/read-all - Mark all notifications as read
router.patch("/read-all", asyncHandler(async (req, res) => {
  const userId = (req as any).userId;

  await db
    .update(notifications)
    .set({ isRead: true, readAt: new Date(), updatedAt: new Date() })
    .where(and(eq(notifications.userId, userId), sql`(read_at IS NULL OR is_read = false)`));

  return res.json({ success: true, message: "All notifications marked as read" });
}));

// DELETE /notifications/clear-all - Delete all notifications for user
router.delete("/clear-all", asyncHandler(async (req, res) => {
  const userId = (req as any).userId;

  await db
    .delete(notifications)
    .where(eq(notifications.userId, userId));

  return res.json({ success: true, message: "All notifications cleared" });
}));

// PATCH /notifications/:id/read - Mark single notification as read
router.patch("/:id/read", asyncHandler(async (req, res) => {
  const userId = (req as any).userId;
  const id = String(req.params.id ?? "");

  if (!isValidUUID(id)) throw createError("Invalid notification ID", 400);

  const [updated] = await db
    .update(notifications)
    .set({ isRead: true, readAt: new Date(), updatedAt: new Date() })
    .where(and(eq(notifications.id, id), eq(notifications.userId, userId)))
    .returning();

  if (!updated) throw createError("Notification not found", 404);

  return res.json({
    ...updated,
    isRead: true,
    createdAt: updated.createdAt ? updated.createdAt.toISOString() : new Date().toISOString(),
    readAt: updated.readAt ? updated.readAt.toISOString() : new Date().toISOString(),
  });
}));

// DELETE /notifications/:id - Delete single notification
router.delete("/:id", asyncHandler(async (req, res) => {
  const userId = (req as any).userId;
  const id = String(req.params.id ?? "");

  if (!isValidUUID(id)) throw createError("Invalid notification ID", 400);

  const deleted = await db
    .delete(notifications)
    .where(and(eq(notifications.id, id), eq(notifications.userId, userId)))
    .returning({ id: notifications.id });

  if (deleted.length === 0) throw createError("Notification not found", 404);

  return res.json({ success: true, message: "Notification deleted" });
}));

// POST /notifications/announcement - Broadcast announcement (Admin/Manager only)
router.post("/announcement", requirePermission("users.manage"), validateBody(SendAnnouncementBody), asyncHandler(async (req, res) => {
  const requesterId = (req as any).userId;

  const { title, message, priority = "HIGH", targetRole = null } = req.body ?? {};

  if (typeof title !== "string" || typeof message !== "string" || !title.trim() || !message.trim()) {
    throw createError("Title and message are required", 400);
  }
  if (title.trim().length > MAX_ANNOUNCEMENT_TITLE) {
    throw createError(`title must be at most ${MAX_ANNOUNCEMENT_TITLE} characters`, 400, undefined, "title");
  }
  if (message.trim().length > MAX_ANNOUNCEMENT_MESSAGE) {
    throw createError(`message must be at most ${MAX_ANNOUNCEMENT_MESSAGE} characters`, 400, undefined, "message");
  }
  assertOneOf(priority, ANNOUNCEMENT_PRIORITIES, "priority");
  if (targetRole !== null && targetRole !== undefined && targetRole !== "") {
    if (typeof targetRole !== "string" || targetRole.length > 64 || !/^[A-Za-z0-9_ -]+$/.test(targetRole)) {
      throw createError("targetRole must be a role name", 400, undefined, "targetRole");
    }
  }

  const createdNotifications = await NotificationService.sendBroadcast({
    title: `📣 ${title.trim()}`,
    message: message.trim(),
    type: "ANNOUNCEMENT",
    priority,
    targetRole: targetRole || null,
    referenceType: "ANNOUNCEMENT",
    createdBy: requesterId,
  });

  return res.status(201).json({
    success: true,
    message: `Announcement broadcasted to ${createdNotifications.length} employees`,
    notificationsSent: createdNotifications.length,
  });
}));

export default router;
