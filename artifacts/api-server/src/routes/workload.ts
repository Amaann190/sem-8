import { Router } from "express";
import crypto from "crypto";
import { db } from "@workspace/db";
import {
  usersTable,
  tasksTable,
  timeEntriesTable,
  contentIdeasTable,
  contentPostsTable,
  workflowOutboxTable,
} from "@workspace/db/schema";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { asyncHandler } from "../lib/asyncHandler";
import { createError } from "../middleware/errorHandler";
import { requirePermission, isManagerRole, canManageTaskWorkspace } from "../middleware/auth";
import { validateBody } from "../middleware/validate";
import { ReassignWorkloadTaskBody } from "@workspace/api-zod";
import { isValidUUID } from "../lib/validation";
import { NotificationService } from "../services/notificationService";
import { istDate, todayIST } from "../lib/ist";
import { syncPostFromTask } from "../lib/contentMoves";
import { logger } from "../lib/logger";

const router = Router();

function canManageWorkload(req: any): boolean {
  return (
    canManageTaskWorkspace(req.userSystemRole, req.userConfiguredModules, req.userRoleText) ||
    isManagerRole(req.userSystemRole) ||
    isManagerRole(req.userRoleText) ||
    Boolean(req.userIsDelegatedAdmin)
  );
}

/** Nothing left to upload or publish: already out (either way of publishing), or cancelled. */
function isClosedPost(post: { publishingStatus: string | null; status: string | null }): boolean {
  return post.publishingStatus === "PUBLISHED" || ["PUBLISHED", "POSTED", "COMPLETED", "CANCELLED"].includes(post.status ?? "");
}

/** Everyone on a task: the assignee and the co-assignees, each once. */
function assigneesOf(task: { assigneeId: string | null; coAssignees: unknown }): string[] {
  const co = Array.isArray(task.coAssignees) ? (task.coAssignees as string[]) : [];
  return Array.from(new Set([task.assigneeId, ...co].filter(Boolean))) as string[];
}

// GET /api/workload/summary — Resource & Workload Management overview
router.get("/summary", requirePermission("tasks.view"), asyncHandler(async (req, res) => {
  // Managers see the whole team; everyone else only their own load (no peer emails / hours).
  const isManager = canManageWorkload(req);
  const users = await db
    .select()
    .from(usersTable)
    .where(and(
      eq(usersTable.isActive, true),
      isNull(usersTable.deletedAt),
      isManager ? undefined : eq(usersTable.id, (req as any).userId),
    ));
  const userIds = users.map((u) => u.id);
  // Only the listed people's rows: never the whole task and time-entry tables.
  const [tasks, timeEntries] = userIds.length === 0
    ? [[], []]
    : await Promise.all([
        db.select().from(tasksTable).where(and(
          isNull(tasksTable.deletedAt),
          or(inArray(tasksTable.assigneeId, userIds), sql`${tasksTable.coAssignees} IS NOT NULL`),
        )),
        db.select().from(timeEntriesTable).where(and(inArray(timeEntriesTable.userId, userIds), isNull(timeEntriesTable.deletedAt))),
      ]);

  const todayStr = todayIST();

  const employees = users.map((u) => {
    // Primary and co-assigned work both count; requests that are pending or rejected are not work yet.
    const myTasks = tasks.filter((t) =>
      assigneesOf(t).includes(u.id) &&
      t.status !== "CANCELLED" &&
      !["PENDING", "MANAGER_APPROVED", "REJECTED"].includes(String(t.approvalStatus || "")));
    const activeTasks = myTasks.filter((t) => !["DONE", "COMPLETED"].includes(String(t.status || "")));
    const pendingTasks = activeTasks.filter((t) => t.status === "TODO").length;
    const overdueTasks = activeTasks.filter((t) => t.dueDate && istDate(t.dueDate) < todayStr).length;
    const upcomingDeadlines = activeTasks
      .filter((t) => t.dueDate && istDate(t.dueDate) >= todayStr)
      .sort((a, b) => (a.dueDate?.getTime() || 0) - (b.dueDate?.getTime() || 0))
      .slice(0, 3)
      .map((t) => ({ id: t.id, title: t.title, dueDate: t.dueDate ? istDate(t.dueDate) : undefined }));

    // A shared task's hours are split evenly between its assignees.
    const estimatedHours = activeTasks.reduce((s, t) => s + (Number(t.estimatedHours) || 2) / assigneesOf(t).length, 0);
    const actualHours = timeEntries
      .filter((te) => te.userId === u.id)
      .reduce((s, te) => s + (Number(te.durationMin) || 0) / 60, 0);

    const capacity = Number(u.capacityHoursPerWeek) || 40;
    const utilizationPct = Math.round((estimatedHours / capacity) * 100);
    const loadStatus = utilizationPct > 100 ? "OVERLOADED" : utilizationPct < 40 ? "UNDERUTILIZED" : "BALANCED";

    return {
      userId: u.id,
      name: u.name,
      email: u.email,
      role: u.systemRole || u.role,
      department: u.department || "General",
      capacityHoursPerWeek: capacity,
      activeAssignments: activeTasks.length,
      pendingTasks,
      overdueTasks,
      estimatedHours: Number(estimatedHours.toFixed(1)),
      actualHours: Number(actualHours.toFixed(1)),
      utilizationPct,
      loadStatus,
      upcomingDeadlines,
    };
  });

  employees.sort((a, b) => {
    const aHasWork = a.activeAssignments > 0 || a.actualHours > 0 ? 1 : 0;
    const bHasWork = b.activeAssignments > 0 || b.actualHours > 0 ? 1 : 0;
    if (bHasWork !== aHasWork) return bHasWork - aHasWork;

    if (b.activeAssignments !== a.activeAssignments) return b.activeAssignments - a.activeAssignments;
    if (b.actualHours !== a.actualHours) return b.actualHours - a.actualHours;
    if (b.utilizationPct !== a.utilizationPct) return b.utilizationPct - a.utilizationPct;
    if (b.overdueTasks !== a.overdueTasks) return b.overdueTasks - a.overdueTasks;

    const aIsFounder = String(a.role || "").toUpperCase() === "SUPER_ADMIN" ? 1 : 0;
    const bIsFounder = String(b.role || "").toUpperCase() === "SUPER_ADMIN" ? 1 : 0;
    if (aIsFounder !== bIsFounder) return aIsFounder - bIsFounder;

    return String(a.name || "").localeCompare(String(b.name || ""));
  });

  return res.json({
    employees,
    overloadedCount: employees.filter((e) => e.loadStatus === "OVERLOADED").length,
    underutilizedCount: employees.filter((e) => e.loadStatus === "UNDERUTILIZED").length,
  });
}));

// POST /api/workload/reassign — Reassign task with mandatory recorded reason
router.post("/reassign", requirePermission("tasks.edit"), validateBody(ReassignWorkloadTaskBody), asyncHandler(async (req, res) => {
  if (!canManageWorkload(req)) {
    throw createError("Forbidden: Only managers can reassign tasks", 403);
  }
  const { taskId, newAssigneeId, reason } = req.body ?? {};
  if (!isValidUUID(String(taskId)) || !isValidUUID(String(newAssigneeId))) {
    throw createError("Valid taskId and newAssigneeId are required", 400);
  }
  if (!String(reason || "").trim()) {
    throw createError("A recorded reassignment reason is required", 400);
  }
  if (String(reason).length > 1000) {
    throw createError("Reassignment reason is too long (max 1000 characters)", 400);
  }
  const [assignee] = await db
    .select({ id: usersTable.id })
    .from(usersTable)
    .where(and(eq(usersTable.id, String(newAssigneeId)), eq(usersTable.isActive, true), isNull(usersTable.deletedAt)));
  if (!assignee) throw createError("New assignee not found or inactive", 400);

  const actorId = (req as any).userId;
  const updated = await db.transaction(async (tx) => {
    const [before] = await tx
      .select()
      .from(tasksTable)
      .where(and(eq(tasksTable.id, String(taskId)), isNull(tasksTable.deletedAt)))
      .for("update");
    if (!before) throw createError("Task not found", 404);
    const [row] = await tx
      .update(tasksTable)
      .set({
        assigneeId: String(newAssigneeId),
        reassignmentReason: String(reason).trim(),
        updatedAt: new Date(),
        updatedBy: actorId,
      })
      .where(eq(tasksTable.id, before.id))
      .returning();

    // The linked content post follows its task, as on the Task Board. The status stays, so nothing is approved here.
    await syncPostFromTask(tx, before, row, { id: actorId, canApprove: true, isManager: true });

    await tx.insert(workflowOutboxTable).values({
      eventType: "TASK_REASSIGNED",
      entityType: "TASK",
      entityId: row.id,
      payload: { taskId: row.id, newAssigneeId, reason: String(reason).trim(), actorId },
      // Applied in this same transaction; the assignee is notified right after it.
      status: "PROCESSED",
      processedAt: new Date(),
      idempotencyKey: `task_reassign:${row.id}:${crypto.randomUUID()}`,
    });

    return row;
  });

  if (newAssigneeId !== actorId) {
    NotificationService.createNotification({
      userId: String(newAssigneeId),
      title: `Task Reassigned to You: ${updated.title}`,
      message: `Reason: ${String(reason).trim()}`,
      type: "TASK",
      priority: "HIGH",
      referenceId: updated.id,
      referenceType: "TASK",
      actionUrl: "/tasks",
    }).catch((err) => logger.warn({ err, taskId: updated.id }, "task reassignment notification failed"));
  }

  return res.json(updated);
}));

// GET /api/workload/my-workspace — Role-tailored actionable next-steps for current employee
router.get("/my-workspace", requirePermission("tasks.view"), asyncHandler(async (req, res) => {
  const userId = (req as any).userId;
  const role = String((req as any).userSystemRole || (req as any).userRole || "EMPLOYEE").toUpperCase();
  const isPublisherRole = role === "PUBLISHER" || role === "SUPER_ADMIN";

  const [ideas, posts, tasks] = await Promise.all([
    db.select().from(contentIdeasTable),
    db.select().from(contentPostsTable),
    db.select().from(tasksTable).where(and(eq(tasksTable.assigneeId, userId), isNull(tasksTable.deletedAt))),
  ]);

  const myIdeas = ideas.filter((i) => i.assignedIdeatorId === userId);
  const myPosts = posts.filter((p) =>
    [p.assigneeId, p.editorId, p.designerId, p.publisherId, p.videographerId, p.currentOwnerId].includes(userId),
  );

  return res.json({
    role,
    ideation: {
      toCreate: myIdeas.filter((i) => i.status === "DRAFT").length,
      needingRevisions: myIdeas.filter((i) => i.status === "CHANGES_REQUESTED").length,
      approved: myIdeas.filter((i) => ["APPROVED", "READY_FOR_PRODUCTION"].includes(i.status)).length,
    },
    production: {
      assignedTasks: tasks.filter((t) => !["DONE", "COMPLETED", "CANCELLED"].includes(String(t.status || ""))).length,
      revisionsRequested: myPosts.filter((p) => p.needsRevision === "true").length,
      inReview: myPosts.filter((p) => p.status === "IN_REVIEW").length,
    },
    publishing: {
      awaitingUpload: posts.filter((p) =>
        (p.internalApprovalStatus === "APPROVED" || p.approvalStatus === "APPROVED") &&
        p.finalUploadStatus !== "UPLOADED" &&
        !isClosedPost(p) &&
        (p.publisherId === userId || isPublisherRole),
      ).length,
      awaitingLiveUrl: posts.filter((p) =>
        p.finalUploadStatus === "UPLOADED" &&
        !isClosedPost(p) &&
        (p.publisherId === userId || isPublisherRole),
      ).length,
    },
  });
}));

export default router;
