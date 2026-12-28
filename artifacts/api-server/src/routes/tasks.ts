import { Router } from "express";
import { db } from "@workspace/db";
import { tasksTable, projectsTable, subprojectsTable, usersTable, contentPostsTable, clientsTable, fileAttachmentsTable, taskDependenciesTable, taskChecklistsTable, taskEventsTable } from "@workspace/db/schema";
import { and, eq, or, sql, desc, asc, isNull, isNotNull, inArray, notInArray } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { asyncHandler } from "../lib/asyncHandler";
import { createError } from "../middleware/errorHandler";
import { sanitizeAndValidate, isValidUUID } from "../lib/validation";
import {
  requirePermission,
  isManagerRole,
  canManageTaskWorkspace,
  canManageProjectWorkspace,
} from "../middleware/auth";
import { canEmployeeAccessTask } from "../middleware/taskAccess";
import { NotificationService } from "../services/notificationService";
import { logger, notificationLogger } from "../lib/logger";
import { istDate } from "../lib/ist";
import { parsePagination, setTotalCount, selectListFields } from "../lib/pagination";
import { hideItemForUser, getHiddenEntityIds, deleteHiddenItemsForEntity } from "../services/hiddenItemsService";

const requesterTable = alias(usersTable, "requester_users");
const approvedByTable = alias(usersTable, "approved_by_users");

const router = Router();

/**
 * One content post per task (the newest), so the client lookup cannot multiply a task row when several posts
 * link to the same task (FG-59).
 */
const linkedPost = db
  .selectDistinctOn([contentPostsTable.linkedTaskId], {
    linkedTaskId: contentPostsTable.linkedTaskId,
    clientId: contentPostsTable.clientId,
  })
  .from(contentPostsTable)
  .where(isNotNull(contentPostsTable.linkedTaskId))
  .orderBy(contentPostsTable.linkedTaskId, desc(contentPostsTable.createdAt))
  .as("linked_post");

/** Soft-deleted tasks (D-07) are invisible everywhere; this is the one filter every task query uses. */
const liveTask = isNull(tasksTable.deletedAt);

const DONE_TASK_STATUSES = new Set(["DONE", "COMPLETED"]);

async function recordTaskEvent(params: {
  taskId: string;
  eventType: string;
  actorId?: string | null;
  fromStatus?: string | null;
  toStatus?: string | null;
  fromAssigneeId?: string | null;
  toAssigneeId?: string | null;
  completedBy?: string | null;
  metadata?: Record<string, any>;
}) {
  try {
    let actorName: string | null = null;
    if (params.actorId) {
      const [u] = await db.select({ name: usersTable.name }).from(usersTable).where(eq(usersTable.id, params.actorId));
      actorName = u?.name || null;
    }
    await db.insert(taskEventsTable).values({
      id: crypto.randomUUID(),
      taskId: params.taskId,
      eventType: params.eventType,
      actorId: params.actorId || null,
      actorName,
      fromStatus: params.fromStatus ?? null,
      toStatus: params.toStatus ?? null,
      fromAssigneeId: params.fromAssigneeId ?? null,
      toAssigneeId: params.toAssigneeId ?? null,
      completedBy: params.completedBy ?? null,
      metadata: params.metadata || {},
      occurredAt: new Date(),
    });
  } catch (err) {
    logger.warn({ err, taskId: params.taskId, eventType: params.eventType }, "Failed to record task event");
  }
}

function checkIsPrivileged(req: any): boolean {
  const requesterSystemRole = req.userSystemRole;
  const requesterUserRole = req.userRoleText;
  const requesterRole = req.userRole || requesterSystemRole;
  return (
    canManageTaskWorkspace(requesterSystemRole, req.userConfiguredModules, requesterUserRole) ||
    isManagerRole(requesterSystemRole) ||
    isManagerRole(requesterRole) ||
    isManagerRole(requesterUserRole) ||
    Boolean(req.userIsDelegatedAdmin)
  );
}

/**
 * Loads a live task and enforces per-record access: managers see every task, everyone else only
 * tasks they are assigned to, co-assigned on, or (while pending) requested. Foreign tasks are 404.
 */
async function loadTaskForRequester(req: any, taskId: string) {
  if (!isValidUUID(taskId)) throw createError("Invalid task ID format", 400);
  const [task] = await db
    .select()
    .from(tasksTable)
    .where(and(eq(tasksTable.id, taskId), isNull(tasksTable.deletedAt)));
  if (!task) throw createError("Not found", 404);
  if (!checkIsPrivileged(req) && !canEmployeeAccessTask(task, req.userId)) {
    throw createError("Not found", 404);
  }
  return task;
}

export const TaskApprovalStatus = {
  PENDING: "PENDING",
  APPROVED: "APPROVED",
  REJECTED: "REJECTED",
  MODIFIED: "MODIFIED",
} as const;

function sanitizeTask(body: any, isUpdate = false) {
  if (!isUpdate && (!body.title || typeof body.title !== "string" || body.title.trim() === "")) {
    throw createError("Task title is required", 400, undefined, "title");
  }
  if (isUpdate && body.title !== undefined) {
    if (typeof body.title !== "string" || body.title.trim() === "") {
      throw createError("Task title cannot be empty", 400, undefined, "title");
    }
  }
  const result = sanitizeAndValidate(body, {
    uuids: ["projectId", "subprojectId", "assigneeId", "parentId", "requestedBy", "approvedBy", "managerApprovedBy"],
    dates: ["startDate", "dueDate", "approvedAt", "requestedAt", "managerApprovedAt"],
    enums: {
      status: ["TODO", "IN_PROGRESS", "IN_REVIEW", "DONE", "BLOCKED", "COMPLETED"],
      priority: ["LOW", "MEDIUM", "HIGH", "URGENT"],
      approvalStatus: ["PENDING", "APPROVED", "REJECTED", "MODIFIED", "MANAGER_APPROVED"],
    },
  });
  // Pass through non-sensitive string fields not in the validator
  if (body.assignmentNote !== undefined) result.assignmentNote = String(body.assignmentNote || "").slice(0, 2000);
  if (body.coAssignees !== undefined) result.coAssignees = Array.isArray(body.coAssignees) ? body.coAssignees : [];
  return result;
}

/** True when `next` is a real change from `current`: both dates compared by instant, null/undefined = no date. */
export function dueDateChanged(next: Date | string | null | undefined, current: Date | string | null | undefined): boolean {
  if (!next) return false;
  const a = new Date(next).getTime();
  const b = current ? new Date(current).getTime() : null;
  return Number.isFinite(a) && a !== b;
}

router.get("/", requirePermission("tasks.view"), asyncHandler(async (req, res) => {
  const requesterId = (req as any).userId;
  const requesterSystemRole = (req as any).userSystemRole;
  const isPrivileged = checkIsPrivileged(req);

  const whereClause = !isPrivileged
    ? or(
        eq(tasksTable.assigneeId, requesterId),
        sql`${tasksTable.coAssignees}::text LIKE ${`%"${requesterId}"%`}`,
        and(
          eq(tasksTable.requestedBy, requesterId),
          eq(tasksTable.approvalStatus, "PENDING"),
        ),
      )
    : undefined;
  // Tasks of a soft-deleted client are hidden (client reached via project or content post), and so are
  // soft-deleted tasks.
  const clientAliveClause = and(isNull(clientsTable.deletedAt), liveTask)!;
  // Optional filters so a screen can ask for just one client's, project's or assignee's tasks (FA-33).
  const filters = [clientAliveClause];
  const qProject = typeof req.query.projectId === "string" ? req.query.projectId : "";
  const qClient = typeof req.query.clientId === "string" ? req.query.clientId : "";
  const qSub = typeof req.query.subprojectId === "string" ? req.query.subprojectId : "";
  const qAssignee = typeof req.query.assigneeId === "string" ? req.query.assigneeId : "";
  if (qProject) {
    if (!isValidUUID(qProject)) throw createError("projectId must be a valid ID", 400, "VALIDATION_ERROR", "projectId");
    filters.push(eq(tasksTable.projectId, qProject));
  }
  if (qSub) {
    if (!isValidUUID(qSub)) throw createError("subprojectId must be a valid ID", 400, "VALIDATION_ERROR", "subprojectId");
    filters.push(eq(tasksTable.subprojectId, qSub));
  }
  if (qAssignee) {
    if (!isValidUUID(qAssignee)) throw createError("assigneeId must be a valid ID", 400, "VALIDATION_ERROR", "assigneeId");
    filters.push(eq(tasksTable.assigneeId, qAssignee));
  }
  if (qClient) {
    if (!isValidUUID(qClient)) throw createError("clientId must be a valid ID", 400, "VALIDATION_ERROR", "clientId");
    filters.push(eq(clientsTable.id, qClient));
  }
  const page = parsePagination(req, { defaultLimit: null, maxLimit: 200 });

  // Items this user hid are dropped in SQL, so paging and X-Total-Count agree with what the screen shows.
  const hiddenIds = await getHiddenEntityIds(requesterId, "tasks");
  if (hiddenIds.length > 0) filters.push(notInArray(tasksTable.id, hiddenIds));
  const whereAll = whereClause ? and(whereClause, ...filters) : and(...filters);

  const listQuery = db
    .select({
      id: tasksTable.id,
      title: tasksTable.title,
      status: tasksTable.status,
      priority: tasksTable.priority,
      projectId: tasksTable.projectId,
      projectName: projectsTable.name,
      clientName: clientsTable.companyName,
      subprojectId: tasksTable.subprojectId,
      subprojectName: subprojectsTable.name,
      assigneeId: tasksTable.assigneeId,
      assigneeName: usersTable.name,
      startDate: tasksTable.startDate,
      dueDate: tasksTable.dueDate,
      description: tasksTable.description,
      objective: tasksTable.objective,
      requirements: tasksTable.requirements,
      deliverables: tasksTable.deliverables,
      notes: tasksTable.notes,
      approvalStatus: tasksTable.approvalStatus,
      requestedBy: tasksTable.requestedBy,
      requestedByName: requesterTable.name,
      requestedByEmail: requesterTable.email,
      approvedBy: tasksTable.approvedBy,
      approvedByName: approvedByTable.name,
      approvedByEmail: approvedByTable.email,
      approvedAt: tasksTable.approvedAt,
      rejectionReason: tasksTable.rejectionReason,
      requestedAt: tasksTable.requestedAt,
      coAssignees: tasksTable.coAssignees,
      assignmentNote: tasksTable.assignmentNote,
      managerApprovedBy: tasksTable.managerApprovedBy,
      managerApprovedAt: tasksTable.managerApprovedAt,
      createdAt: tasksTable.createdAt,
      createdBy: tasksTable.createdBy,
      updatedAt: tasksTable.updatedAt,
    })
    .from(tasksTable)
    .leftJoin(projectsTable, eq(tasksTable.projectId, projectsTable.id))
    .leftJoin(linkedPost, eq(linkedPost.linkedTaskId, tasksTable.id))
    .leftJoin(clientsTable, sql`${clientsTable.id} = COALESCE(${projectsTable.clientId}, ${linkedPost.clientId})`)
    .leftJoin(subprojectsTable, eq(tasksTable.subprojectId, subprojectsTable.id))
    .leftJoin(usersTable, eq(tasksTable.assigneeId, usersTable.id))
    .leftJoin(requesterTable, eq(tasksTable.requestedBy, requesterTable.id))
    .leftJoin(approvedByTable, eq(tasksTable.approvedBy, approvedByTable.id))
    .where(whereAll)
    .orderBy(
      sql`CASE WHEN ${tasksTable.dueDate} IS NULL THEN 1 ELSE 0 END`,
      tasksTable.dueDate,
      desc(tasksTable.createdAt),
      tasksTable.id,
    )
    .$dynamic();
  const rows = await (page.requested ? listQuery.limit(page.limit).offset(page.offset) : listQuery);
  let totalCount = rows.length;
  if (page.requested) {
    const [counted] = await db
      .select({ total: sql<number>`count(*)::int` })
      .from(tasksTable)
      .leftJoin(projectsTable, eq(tasksTable.projectId, projectsTable.id))
      .leftJoin(linkedPost, eq(linkedPost.linkedTaskId, tasksTable.id))
      .leftJoin(clientsTable, sql`${clientsTable.id} = COALESCE(${projectsTable.clientId}, ${linkedPost.clientId})`)
      .where(whereAll);
    totalCount = Number(counted?.total ?? 0);
  }
  setTotalCount(res, totalCount);
  const canViewProjects =
    isManagerRole(requesterSystemRole) ||
    requesterSystemRole === "SUPER_ADMIN" ||
    Boolean((req as any).userIsDelegatedAdmin) ||
    ((req as any).userConfiguredModules || []).includes("projects");
  const scopedRows = canViewProjects
    ? rows
    : rows.map((row) => ({ ...row, projectId: null, projectName: null, subprojectId: null, subprojectName: null }));
  const visibleRows = scopedRows;

  // Batch query task attachments (uploaded graphics, designs, files)
  const taskIds = visibleRows.map((r) => r.id);
  const attachments = taskIds.length > 0
    ? await db
        .select({
          id: fileAttachmentsTable.id,
          entityId: fileAttachmentsTable.entityId,
          filename: fileAttachmentsTable.filename,
          url: fileAttachmentsTable.url,
          createdAt: fileAttachmentsTable.createdAt,
        })
        .from(fileAttachmentsTable)
        .where(and(
          inArray(fileAttachmentsTable.entityType, ["task", "tasks"]),
          inArray(fileAttachmentsTable.entityId, taskIds),
        ))
    : [];
  const attMap: Record<string, any[]> = {};
  for (const a of attachments) {
    if (!attMap[a.entityId]) attMap[a.entityId] = [];
    attMap[a.entityId].push(a);
  }
  // Names of the co-assignees, so every screen can show who else is on a task.
  const coIds = Array.from(new Set(visibleRows.flatMap((r) => (Array.isArray(r.coAssignees) ? (r.coAssignees as string[]) : []))))
    .filter((id) => typeof id === "string" && isValidUUID(id));
  const coNames = new Map(coIds.length > 0
    ? (await db.select({ id: usersTable.id, name: usersTable.name }).from(usersTable).where(inArray(usersTable.id, coIds)))
        .map((u) => [u.id, u.name])
    : []);

  const rowsWithAttachments = visibleRows.map((r) => ({
    ...r,
    coAssigneeNames: (Array.isArray(r.coAssignees) ? (r.coAssignees as string[]) : [])
      .filter((id) => id !== r.assigneeId)
      .flatMap((id) => coNames.get(id) ?? []),
    attachments: attMap[r.id] || [],
  }));

  return res.json(selectListFields(req, rowsWithAttachments));
}));

router.post("/", requirePermission("tasks.create"), asyncHandler(async (req, res) => {
  const { id: _id, createdAt: _ts, ...body } = req.body;
  const sanitized = sanitizeTask(body, false);
  const requesterId = (req as any).userId;
  const requesterSystemRole = (req as any).userSystemRole;
  const requesterUserRole = (req as any).userRoleText || (req as any).userRole;
  const requesterRole = (req as any).userRole || requesterSystemRole;
  const isPrivileged = checkIsPrivileged(req);

  if (!isPrivileged) {
    if (
      !canManageProjectWorkspace(requesterSystemRole, (req as any).userConfiguredModules) &&
      sanitized.projectId
    ) {
      throw createError("Enable the Projects section before linking a task to a project", 403);
    }
    // Employees create a task request for themselves
    sanitized.approvalStatus = "PENDING";
    // A request always starts as work to be done. Completion must happen
    // after approval and then go through IN_REVIEW for manager review.
    sanitized.status = "TODO";
    sanitized.requestedBy = requesterId;
    sanitized.requestedAt = new Date();
    sanitized.assigneeId = requesterId; // Employees request tasks for themselves
  } else {
    // Admin / Manager created tasks are immediately active and approved
    sanitized.approvalStatus = "APPROVED";
    sanitized.requestedBy = requesterId;
    sanitized.requestedAt = new Date();
    sanitized.approvedBy = requesterId;
    sanitized.approvedAt = new Date();
    if (!sanitized.assigneeId) {
      sanitized.assigneeId = requesterId;
    }
  }

  const [row] = await db.insert(tasksTable).values({ ...sanitized, createdBy: requesterId }).returning();

  logger.info({
    taskId: row.id,
    assigneeId: row.assigneeId,
    creatorId: row.requestedBy || row.createdBy,
    approverId: row.approvedBy,
    currentStatus: null,
    nextStatus: row.status,
    approvalDecision: row.approvalStatus,
  }, "[Task Workflow] Task created");

  await recordTaskEvent({
    taskId: row.id,
    eventType: "CREATED",
    actorId: requesterId,
    toStatus: row.status,
    toAssigneeId: row.assigneeId,
    completedBy: DONE_TASK_STATUSES.has(String(row.status || "")) ? requesterId : null,
  });
  if (row.assigneeId) {
    await recordTaskEvent({
      taskId: row.id,
      eventType: "ASSIGNED",
      actorId: requesterId,
      toAssigneeId: row.assigneeId,
    });
  }

  // Send Notification
  try {
    if (requesterRole === "EMPLOYEE") {
      const [emp] = await db.select({ name: usersTable.name }).from(usersTable).where(eq(usersTable.id, requesterId));
      const empName = emp?.name || "An employee";
      await NotificationService.notifyAdminsAndManagers({
        title: "📋 Task Approval Requested",
        message: `${empName} requested approval for task "${row.title}"`,
        type: "TASK",
        priority: "HIGH",
        referenceId: row.id,
        referenceType: "TASK",
        createdBy: requesterId,
        action: "Review Task",
        actionUrl: "/tasks",
      }, requesterId);
    } else {
      const notifyUserIds = new Set<string>();
      if (row.assigneeId && row.assigneeId !== requesterId) {
        notifyUserIds.add(row.assigneeId);
      }
      if (Array.isArray(row.coAssignees)) {
        for (const ca of row.coAssignees) {
          if (ca && typeof ca === "string" && ca !== requesterId) {
            notifyUserIds.add(ca);
          }
        }
      }
      for (const targetUid of notifyUserIds) {
        await NotificationService.createNotification({
          userId: targetUid,
          title: "📋 New Task Assigned",
          message: `You have been assigned task "${row.title}"`,
          type: "TASK",
          priority: (row.priority as any) || "MEDIUM",
          referenceId: row.id,
          referenceType: "TASK",
          createdBy: requesterId,
          action: "View Task",
          actionUrl: "/tasks",
        });
      }
    }
  } catch (err) {
    notificationLogger.error({ err }, "Error sending task creation notification");
  }

  return res.status(201).json(row);
}));

router.get("/:id", requirePermission("tasks.view"), asyncHandler(async (req, res) => {
  const requesterId = (req as any).userId;
  const requesterSystemRole = (req as any).userSystemRole;
  const isPrivileged = checkIsPrivileged(req);

  const [row] = await db
    .select({
      id: tasksTable.id,
      title: tasksTable.title,
      status: tasksTable.status,
      priority: tasksTable.priority,
      projectId: tasksTable.projectId,
      projectName: projectsTable.name,
      clientName: clientsTable.companyName,
      subprojectId: tasksTable.subprojectId,
      subprojectName: subprojectsTable.name,
      assigneeId: tasksTable.assigneeId,
      assigneeName: usersTable.name,
      startDate: tasksTable.startDate,
      dueDate: tasksTable.dueDate,
      description: tasksTable.description,
      objective: tasksTable.objective,
      requirements: tasksTable.requirements,
      deliverables: tasksTable.deliverables,
      notes: tasksTable.notes,
      createdBy: tasksTable.createdBy,
      approvalStatus: tasksTable.approvalStatus,
      requestedBy: tasksTable.requestedBy,
      requestedByName: requesterTable.name,
      requestedByEmail: requesterTable.email,
      approvedBy: tasksTable.approvedBy,
      approvedByName: approvedByTable.name,
      approvedByEmail: approvedByTable.email,
      approvedAt: tasksTable.approvedAt,
      rejectionReason: tasksTable.rejectionReason,
      requestedAt: tasksTable.requestedAt,
      coAssignees: tasksTable.coAssignees,
      assignmentNote: tasksTable.assignmentNote,
      parentId: tasksTable.parentId,
      createdAt: tasksTable.createdAt,
      updatedAt: tasksTable.updatedAt,
    })
    .from(tasksTable)
    .leftJoin(projectsTable, eq(tasksTable.projectId, projectsTable.id))
    .leftJoin(linkedPost, eq(linkedPost.linkedTaskId, tasksTable.id))
    .leftJoin(clientsTable, sql`${clientsTable.id} = COALESCE(${projectsTable.clientId}, ${linkedPost.clientId})`)
    .leftJoin(subprojectsTable, eq(tasksTable.subprojectId, subprojectsTable.id))
    .leftJoin(usersTable, eq(tasksTable.assigneeId, usersTable.id))
    .leftJoin(requesterTable, eq(tasksTable.requestedBy, requesterTable.id))
    .leftJoin(approvedByTable, eq(tasksTable.approvedBy, approvedByTable.id))
    .where(and(eq(tasksTable.id, (req.params.id as string)), isNull(tasksTable.deletedAt), isNull(clientsTable.deletedAt)));

  if (!row) throw createError("Not found", 404);

  // Per-record access: employees may only open tasks they are assigned to, co-assigned on, or requested.
  if (!isPrivileged && !canEmployeeAccessTask(row, requesterId)) {
    throw createError("Not found", 404);
  }

  const canViewProjects =
    isManagerRole(requesterSystemRole) ||
    requesterSystemRole === "SUPER_ADMIN" ||
    Boolean((req as any).userIsDelegatedAdmin) ||
    ((req as any).userConfiguredModules || []).includes("projects");
  const attachments = await db
    .select({
      id: fileAttachmentsTable.id,
      entityId: fileAttachmentsTable.entityId,
      filename: fileAttachmentsTable.filename,
      url: fileAttachmentsTable.url,
      createdAt: fileAttachmentsTable.createdAt,
    })
    .from(fileAttachmentsTable)
    .where(and(
      inArray(fileAttachmentsTable.entityType, ["task", "tasks"]),
      eq(fileAttachmentsTable.entityId, row.id),
    ));

  const scopedRow = canViewProjects ? row : { ...row, projectId: null, projectName: null, subprojectId: null, subprojectName: null };
  return res.json({ ...scopedRow, attachments });
}));

router.patch("/:id", requirePermission("tasks.edit"), asyncHandler(async (req, res) => {
  const { id: _id, createdAt: _ts, ...body } = req.body;
  const sanitized = sanitizeTask(body, true);

  const [task] = await db.select().from(tasksTable).where(and(eq(tasksTable.id, req.params.id as string), liveTask));
  if (!task) throw createError("Not found", 404);

  const requesterId = (req as any).userId;
  const requesterSystemRole = (req as any).userSystemRole;
  const requesterUserRole = (req as any).userRoleText;
  const requesterRole = (req as any).userRole || requesterSystemRole;
  const isPrivileged = checkIsPrivileged(req);
  const canManageProjects = canManageProjectWorkspace(
    requesterSystemRole,
    (req as any).userConfiguredModules,
    requesterUserRole,
  );

  if (!isPrivileged) {
    if (!canEmployeeAccessTask(task, requesterId)) {
      throw createError("Not found", 404);
    }
    const isPending = task.approvalStatus === "PENDING";
    const isApprovedOrModified =
      task.approvalStatus === "APPROVED" ||
      task.approvalStatus === "MODIFIED" ||
      !task.approvalStatus;

    if (isPending) {
      if (task.requestedBy !== requesterId) {
        throw createError("Forbidden: You can only edit your own pending requests", 403);
      }
      // Pending requests allow only request fields; project assignment requires
      // access to the Projects section.
      const allowedKeys = new Set(["title", "description", "priority", "dueDate"]);
      if (canManageProjects) allowedKeys.add("projectId");
      const updateKeys = Object.keys(sanitized).filter((key) => sanitized[key] !== undefined);
      if (updateKeys.some((key) => !allowedKeys.has(key))) {
        throw createError("Forbidden: Pending requests allow edits to title, description, priority, due date, and enabled project assignment only", 403);
      }
    } else if (isApprovedOrModified) {
      // Active task: allow employee & team to update status, notes, deliverables, etc.
      // Rule 1: Done can only be selected by manager. If employee sets status to DONE/COMPLETED, redirect to IN_REVIEW
      if (sanitized.status === "DONE" || sanitized.status === "COMPLETED") {
        sanitized.status = "IN_REVIEW";
      }

      // Rule 2: Other than manager, no one can assign or unassign team members
      if (sanitized.assigneeId !== undefined && sanitized.assigneeId !== task.assigneeId) {
        delete sanitized.assigneeId;
      }

      // Rule 3: Strip fields that employees are not allowed to change (e.g. title, priority, project, dates)
      // rather than throwing a 403 Forbidden error!
      const employeeAllowedKeys = new Set([
        "status",
        "description",
        "notes",
        "deliverables",
        "assignmentNote",
        "objective",
        "requirements",
        "assigneeId",
      ]);
      for (const key of Object.keys(sanitized)) {
        if (!employeeAllowedKeys.has(key)) {
          delete sanitized[key];
        }
      }
    } else {
      throw createError("Forbidden: Cannot modify a rejected task request", 403);
    }
  } else {
    // Admin / Manager is modifying/approving
    if (sanitized.status === "DONE" || sanitized.status === "COMPLETED") {
      if (task.approvalStatus === "PENDING" || task.approvalStatus === "MANAGER_APPROVED") {
        sanitized.approvalStatus = "APPROVED";
        sanitized.approvedBy = requesterId;
        sanitized.approvedAt = new Date();
      } else if (!task.approvalStatus) {
        sanitized.approvalStatus = "APPROVED";
      }
    }

    if (sanitized.approvalStatus !== "REJECTED") {
      if (sanitized.approvalStatus === "APPROVED" || sanitized.approvalStatus === "MODIFIED") {
        sanitized.approvedBy = requesterId;
        sanitized.approvedAt = new Date();
      } else if (sanitized.approvalStatus === "MANAGER_APPROVED") {
        sanitized.managerApprovedBy = requesterId;
        sanitized.managerApprovedAt = new Date();
      } else if (task.approvalStatus === "PENDING" && (sanitized.status === "TODO" || sanitized.status === "IN_PROGRESS")) {
        sanitized.approvalStatus = "APPROVED";
        sanitized.approvedBy = requesterId;
        sanitized.approvedAt = new Date();
      }

      if (!sanitized.assigneeId && !task.assigneeId) {
        sanitized.assigneeId = task.requestedBy || task.createdBy || requesterId;
      }
    }
  }

  // Revision remarks belong to one round of review: resubmitting or completing the task clears them.
  if (task.approvalStatus !== "REJECTED" && sanitized.status !== task.status &&
      (sanitized.status === "IN_REVIEW" || DONE_TASK_STATUSES.has(sanitized.status))) {
    sanitized.rejectionReason = null;
  }

  if (sanitized.status === "DONE" || sanitized.status === "COMPLETED") {
    const deps = await db
      .select({
        id: taskDependenciesTable.id,
        dependsOnTaskId: taskDependenciesTable.dependsOnTaskId,
        overrideReason: taskDependenciesTable.overrideReason,
        predStatus: tasksTable.status,
        predTitle: tasksTable.title,
      })
      .from(taskDependenciesTable)
      .innerJoin(tasksTable, eq(taskDependenciesTable.dependsOnTaskId, tasksTable.id))
      .where(and(eq(taskDependenciesTable.taskId, task.id), liveTask));

    const blocking = deps.filter(
      (d) => !["DONE", "COMPLETED"].includes(String(d.predStatus || "")) && !d.overrideReason,
    );
    if (blocking.length > 0) {
      throw createError(
        `Cannot complete task: mandatory predecessor task(s) incomplete (${blocking.map((b) => b.predTitle).join(", ")}). Authorized managers may override with a recorded reason.`,
        400,
      );
    }
  }

  const [row] = await db
    .update(tasksTable)
    .set({ ...sanitized, updatedAt: new Date(), updatedBy: requesterId })
    .where(and(eq(tasksTable.id, (req.params.id as string)), liveTask))
    .returning();
  if (!row) throw createError("Not found", 404);

  // Record immutable task_events for Daily Operations Reporting
  if (task.status !== row.status) {
    const wasDone = DONE_TASK_STATUSES.has(String(task.status || ""));
    const isNowDone = DONE_TASK_STATUSES.has(String(row.status || ""));
    let eventType = "STATUS_CHANGED";
    if (!wasDone && isNowDone) eventType = "COMPLETED";
    else if (wasDone && !isNowDone) eventType = "REOPENED";
    else if (row.status === "BLOCKED") eventType = "BLOCKED";

    await recordTaskEvent({
      taskId: row.id,
      eventType,
      actorId: requesterId,
      fromStatus: task.status,
      toStatus: row.status,
      completedBy: isNowDone ? requesterId : null,
    });
  }
  if ((task.assigneeId || null) !== (row.assigneeId || null)) {
    await recordTaskEvent({
      taskId: row.id,
      eventType: task.assigneeId ? "REASSIGNED" : "ASSIGNED",
      actorId: requesterId,
      fromAssigneeId: task.assigneeId,
      toAssigneeId: row.assigneeId,
      metadata: sanitized.reassignmentReason ? { reason: sanitized.reassignmentReason } : {},
    });
  }
  if ((task.approvalStatus || null) !== (row.approvalStatus || null) && row.approvalStatus) {
    await recordTaskEvent({
      taskId: row.id,
      eventType:
        row.approvalStatus === "APPROVED"
          ? "APPROVED"
          : row.approvalStatus === "REJECTED"
          ? "REJECTED"
          : "APPROVAL_REQUESTED",
      actorId: requesterId,
      metadata: { approvalStatus: row.approvalStatus },
    });
  }

  // Bi-directional Auto-Sync with Content Studio
  try {
    const [linkedPost] = await db
      .select({
        id: contentPostsTable.id,
        status: contentPostsTable.status,
        mediaUrls: contentPostsTable.mediaUrls,
        coverImageUrl: contentPostsTable.coverImageUrl,
      })
      .from(contentPostsTable)
      .where(eq(contentPostsTable.linkedTaskId, row.id));

    if (linkedPost) {
      // Query task attachments to sync deliverables & preview artworks
      const taskAttachments = await db
        .select({
          url: fileAttachmentsTable.url,
          filename: fileAttachmentsTable.filename,
        })
        .from(fileAttachmentsTable)
        .where(
          and(
            inArray(fileAttachmentsTable.entityType, ["task", "tasks"]),
            eq(fileAttachmentsTable.entityId, row.id)
          )
        );

      const attachedUrls = taskAttachments.map((a) => a.url).filter(Boolean);
      const postUpdates: any = {};
      const statusChanged = task.status !== row.status;
      const approvalNewlyApproved =
        task.approvalStatus !== row.approvalStatus && row.approvalStatus === "APPROVED";
      const terminalPostStatuses = new Set([
        "ADMIN_APPROVED",
        "SCHEDULED",
        "PUBLISHED",
        "POSTED",
        "COMPLETED",
      ]);

      if (statusChanged && row.status === "IN_REVIEW" && linkedPost.status !== "IN_REVIEW") {
        postUpdates.status = "IN_REVIEW";
      } else if (
        ((statusChanged && DONE_TASK_STATUSES.has(String(row.status || ""))) || approvalNewlyApproved) &&
        !terminalPostStatuses.has(String(linkedPost.status || ""))
      ) {
        postUpdates.status = "ADMIN_APPROVED";
        postUpdates.approvalStatus = "APPROVED";
        postUpdates.approvedAt = new Date();
        postUpdates.approvedBy = row.approvedBy || requesterId;
      } else if (statusChanged && row.status === "IN_PROGRESS" && linkedPost.status === "IN_REVIEW") {
        postUpdates.status = "PRODUCTION";
        postUpdates.needsRevision = "true";
      } else if (
        statusChanged &&
        row.status === "IN_PROGRESS" &&
        !terminalPostStatuses.has(String(linkedPost.status || "")) &&
        linkedPost.status !== "PRODUCTION"
      ) {
        postUpdates.status = "PRODUCTION";
      }

      if ((task.assigneeId || null) !== (row.assigneeId || null)) {
        postUpdates.assigneeId = row.assigneeId || null;
      }
      if ((task.dueDate?.getTime?.() || null) !== (row.dueDate?.getTime?.() || null) && row.dueDate) {
        postUpdates.taskDueDate = istDate(row.dueDate);
      }

      if (attachedUrls.length > 0) {
        const existingMedia = Array.isArray(linkedPost.mediaUrls) ? linkedPost.mediaUrls : [];
        const mergedMedia = Array.from(new Set([...existingMedia, ...attachedUrls]));
        postUpdates.mediaUrls = mergedMedia;
        postUpdates.mediaFiles = mergedMedia;
        if (!linkedPost.coverImageUrl && attachedUrls[0]) {
          postUpdates.coverImageUrl = attachedUrls[0];
        }
      }

      if (row.deliverables && (row.deliverables.startsWith("http://") || row.deliverables.startsWith("https://"))) {
        postUpdates.assetsLink = row.deliverables;
      }

      if (Object.keys(postUpdates).length > 0) {
        await db
          .update(contentPostsTable)
          .set(postUpdates)
          .where(eq(contentPostsTable.id, linkedPost.id));
      }
    }
  } catch (syncPostErr) {
    logger.warn({ syncPostErr }, "Failed to sync task status back to linked content post");
  }

  logger.info({
    taskId: row.id,
    assigneeId: row.assigneeId,
    creatorId: row.requestedBy || row.createdBy,
    approverId: row.approvedBy,
    currentStatus: task.status,
    nextStatus: row.status,
    approvalDecision: row.approvalStatus,
  }, "[Task Workflow] Task status/approval updated");

  // Process task notifications
  try {
    const [emp] = await db.select({ name: usersTable.name }).from(usersTable).where(eq(usersTable.id, requesterId));
    const empName = emp?.name || "An employee";

    // 1. Assignee or co-assignees changed — notify team members
    const notifyAssignees = new Set<string>();
    if (row.assigneeId && row.assigneeId !== task.assigneeId && row.assigneeId !== requesterId) {
      notifyAssignees.add(row.assigneeId);
    }
    const oldCo = new Set(Array.isArray(task.coAssignees) ? (task.coAssignees as string[]) : []);
    const newCo = Array.isArray(row.coAssignees) ? (row.coAssignees as string[]) : [];
    for (const ca of newCo) {
      if (ca && typeof ca === "string" && !oldCo.has(ca) && ca !== requesterId) {
        notifyAssignees.add(ca);
      }
    }
    for (const uid of notifyAssignees) {
      await NotificationService.createNotification({
        userId: uid,
        title: "📋 Task Assigned",
        message: `You have been assigned task "${row.title}"`,
        type: "TASK",
        priority: (row.priority as any) || "MEDIUM",
        referenceId: row.id,
        referenceType: "TASK",
        createdBy: requesterId,
        action: "View Task",
        actionUrl: "/tasks",
      });
    }

    // 2. Approval status changed
    if (sanitized.approvalStatus && sanitized.approvalStatus !== task.approvalStatus && task.requestedBy) {
      if (sanitized.approvalStatus === "MANAGER_APPROVED" && task.requestedBy !== requesterId) {
        await NotificationService.createNotification({
          userId: task.requestedBy,
          title: "⏳ Task Awaiting Final Approval",
          message: `Your task "${row.title}" was approved by your manager and is pending final approval`,
          type: "TASK",
          priority: "MEDIUM",
          referenceId: row.id,
          referenceType: "TASK",
          createdBy: requesterId,
          action: "View Task",
          actionUrl: "/tasks",
        });
      } else if (sanitized.approvalStatus === "APPROVED" && task.requestedBy !== requesterId) {
        await NotificationService.createNotification({
          userId: task.requestedBy,
          title: "✅ Task Approved",
          message: `Your requested task "${row.title}" was approved`,
          type: "TASK",
          priority: "HIGH",
          referenceId: row.id,
          referenceType: "TASK",
          createdBy: requesterId,
          action: "View Task",
          actionUrl: "/tasks",
        });
      } else if (sanitized.approvalStatus === "REJECTED" && task.requestedBy !== requesterId) {
        await NotificationService.createNotification({
          userId: task.requestedBy,
          title: "❌ Task Request Rejected",
          message: `Your requested task "${row.title}" was rejected${sanitized.rejectionReason ? `. Reason: ${sanitized.rejectionReason}` : ""}`,
          type: "TASK",
          priority: "HIGH",
          referenceId: row.id,
          referenceType: "TASK",
          createdBy: requesterId,
          action: "View Task",
          actionUrl: "/tasks",
        });
      }
    }

    // 3. Status changed
    if (sanitized.status && sanitized.status !== task.status) {
      if (sanitized.status === "IN_REVIEW") {
        // Task submitted for review -> Notify Admins/Managers and creator
        await NotificationService.notifyAdminsAndManagers({
          title: "⏳ Task Submitted for Review",
          message: `${empName} submitted task "${row.title}" for review`,
          type: "TASK",
          priority: "HIGH",
          referenceId: row.id,
          referenceType: "TASK",
          createdBy: requesterId,
          action: "Review Task",
          actionUrl: "/tasks",
        }, requesterId);

        if (task.createdBy && task.createdBy !== requesterId) {
          await NotificationService.createNotification({
            userId: task.createdBy,
            title: "⏳ Task Submitted for Review",
            message: `${empName} submitted task "${row.title}" for review`,
            type: "TASK",
            priority: "HIGH",
            referenceId: row.id,
            referenceType: "TASK",
            createdBy: requesterId,
            action: "Review Task",
            actionUrl: "/tasks",
          });
        }
      } else if (task.status === "IN_REVIEW" && sanitized.status === "IN_PROGRESS") {
        // Manager requested revisions / rejected work from review
        if (row.assigneeId && row.assigneeId !== requesterId) {
          const reasonText = sanitized.rejectionReason || sanitized.notes || sanitized.assignmentNote;
          await NotificationService.createNotification({
            userId: row.assigneeId,
            title: "⚠️ Task Revisions Requested",
            message: `${empName} requested changes on "${row.title}"${reasonText ? `: "${reasonText}"` : ". Please review the feedback and resubmit."}`,
            type: "TASK",
            priority: "HIGH",
            referenceId: row.id,
            referenceType: "TASK",
            createdBy: requesterId,
            action: "Update Task",
            actionUrl: "/tasks",
          });
        }
      } else if (sanitized.status === "DONE" || sanitized.status === "COMPLETED") {
        // Task completed -> Notify Admins/Managers and creator
        await NotificationService.notifyAdminsAndManagers({
          title: "🎉 Task Completed",
          message: `${empName} completed task "${row.title}"`,
          type: "TASK",
          priority: "MEDIUM",
          referenceId: row.id,
          referenceType: "TASK",
          createdBy: requesterId,
          action: "View Task",
          actionUrl: "/tasks",
        }, requesterId);

        // Notify assignee if approved/completed by manager/admin
        if (row.assigneeId && row.assigneeId !== requesterId) {
          await NotificationService.createNotification({
            userId: row.assigneeId,
            title: "✅ Task Approved & Completed",
            message: `Your task "${row.title}" has been approved by ${empName} and marked as completed`,
            type: "TASK",
            priority: "HIGH",
            referenceId: row.id,
            referenceType: "TASK",
            createdBy: requesterId,
            action: "View Task",
            actionUrl: "/tasks",
          });
        }

        if (task.createdBy && task.createdBy !== requesterId) {
          await NotificationService.createNotification({
            userId: task.createdBy,
            title: "🎉 Task Completed",
            message: `${empName} completed task "${row.title}"`,
            type: "TASK",
            priority: "MEDIUM",
            referenceId: row.id,
            referenceType: "TASK",
            createdBy: requesterId,
            action: "View Task",
            actionUrl: "/tasks",
          });
        }
      } else if (sanitized.status === "IN_PROGRESS" && task.status === "IN_REVIEW") {
        // Manager requested changes / sent back to In Progress
        if (row.assigneeId && row.assigneeId !== requesterId) {
          await NotificationService.createNotification({
            userId: row.assigneeId,
            title: "🔄 Changes Requested on Task",
            message: `${empName} requested changes on your task "${row.title}". Please review and update.`,
            type: "TASK",
            priority: "HIGH",
            referenceId: row.id,
            referenceType: "TASK",
            createdBy: requesterId,
            action: "View Task",
            actionUrl: "/tasks",
          });
        }
      } else if (!canManageTaskWorkspace(requesterSystemRole, (req as any).userConfiguredModules, requesterUserRole)) {
        // Employee updated status to something else (e.g., IN_PROGRESS, BLOCKED)
        await NotificationService.notifyAdminsAndManagers({
          title: "📝 Task Status Updated",
          message: `${empName} updated status of task "${row.title}" to ${sanitized.status}`,
          type: "TASK",
          priority: "LOW",
          referenceId: row.id,
          referenceType: "TASK",
          createdBy: requesterId,
          action: "View Task",
          actionUrl: "/tasks",
        }, requesterId);
      }
    }

    // 4. Due date changed
    // Dates are compared by value (getTime), never by reference: a Date parsed from the request is a new object
    // every time, so `!==` would notify on every save that merely repeats the current deadline.
    if (dueDateChanged(sanitized.dueDate, task.dueDate) && row.assigneeId && row.assigneeId !== requesterId) {
      await NotificationService.createNotification({
        userId: row.assigneeId,
        title: "⏰ Task Deadline Changed",
        message: `Deadline for task "${row.title}" changed to ${istDate(sanitized.dueDate)}`,
        type: "TASK",
        priority: "MEDIUM",
        referenceId: row.id,
        referenceType: "TASK",
        createdBy: requesterId,
        action: "View Task",
        actionUrl: "/tasks",
      });
    }

    // 5. Priority changed
    if (sanitized.priority && sanitized.priority !== task.priority && row.assigneeId && row.assigneeId !== requesterId) {
      await NotificationService.createNotification({
        userId: row.assigneeId,
        title: "⚡ Task Priority Updated",
        message: `Priority for task "${row.title}" was updated to ${sanitized.priority}`,
        type: "TASK",
        priority: (sanitized.priority as any) || "MEDIUM",
        referenceId: row.id,
        referenceType: "TASK",
        createdBy: requesterId,
        action: "View Task",
        actionUrl: "/tasks",
      });
    }
  } catch (err) {
    notificationLogger.error({ err }, "Error triggering task notification");
  }

  return res.json(row);
}));

router.delete("/:id", requirePermission("tasks.delete"), asyncHandler(async (req, res) => {
  const taskId = req.params.id as string;
  if (!isValidUUID(taskId)) throw createError("Invalid task ID format", 400);
  const [task] = await db.select().from(tasksTable).where(and(eq(tasksTable.id, taskId), liveTask));
  if (!task) throw createError("Not found", 404);

  const requesterId = (req as any).userId;
  const isPrivileged = checkIsPrivileged(req);

  if (!isPrivileged) {
    if (!canEmployeeAccessTask(task, requesterId)) {
      throw createError("Forbidden: You do not have permission to delete this task", 403);
    }
    // Only allow deletion when PENDING
    if (task.approvalStatus && task.approvalStatus !== "PENDING") {
      throw createError("Forbidden: Cannot delete task request after admin review", 403);
    }
  }

  // Soft delete (D-07): the task and its subtasks stay in the table (time entries, events and reports that
  // reference them keep their history) but disappear from every list, count and report.
  const now = new Date();
  await db.transaction(async (tx) => {
    // The task and every live descendant (subtasks used to be removed by the parent FK cascade).
    const subtree = await tx.execute(sql`
      WITH RECURSIVE tree AS (
        SELECT id FROM tasks WHERE id = ${taskId}
        UNION
        SELECT t.id FROM tasks t JOIN tree ON t.parent_id = tree.id
      )
      SELECT id FROM tree`);
    const ids = (subtree.rows as Array<{ id: string }>).map((r) => r.id);
    await tx
      .update(tasksTable)
      .set({ deletedAt: now, deletedBy: requesterId, updatedAt: now, updatedBy: requesterId })
      .where(and(inArray(tasksTable.id, ids), liveTask));
  });
  logger.info({ taskId, deletedBy: requesterId }, "[Task Workflow] Task soft-deleted");
  return res.status(204).send();
}));

// ─── Subtasks ─────────────────────────────────────────────────

router.get("/:id/subtasks", requirePermission("tasks.view"), asyncHandler(async (req, res) => {
  const requesterId = (req as any).userId;
  const isPrivileged = checkIsPrivileged(req);

  if (!isPrivileged) {
    if (!isValidUUID(req.params.id as string)) throw createError("Invalid task ID format", 400);
    const [parentTask] = await db.select().from(tasksTable).where(and(eq(tasksTable.id, req.params.id as string), liveTask));
    if (!parentTask || !canEmployeeAccessTask(parentTask, requesterId)) {
      throw createError("Forbidden: You do not have permission to view subtasks for this task", 403);
    }
  }

  const subtasks = await db
    .select({
      id: tasksTable.id,
      title: tasksTable.title,
      description: tasksTable.description,
      status: tasksTable.status,
      priority: tasksTable.priority,
      projectId: tasksTable.projectId,
      assigneeId: tasksTable.assigneeId,
      assigneeName: usersTable.name,
      parentId: tasksTable.parentId,
      coAssignees: tasksTable.coAssignees,
      startDate: tasksTable.startDate,
      dueDate: tasksTable.dueDate,
      approvalStatus: tasksTable.approvalStatus,
      createdAt: tasksTable.createdAt,
      updatedAt: tasksTable.updatedAt,
    })
    .from(tasksTable)
    .leftJoin(usersTable, eq(tasksTable.assigneeId, usersTable.id))
    .where(and(eq(tasksTable.parentId, req.params.id as string), isNull(tasksTable.deletedAt)))
    .orderBy(asc(tasksTable.createdAt));

  return res.json(subtasks);
}));

// ─── POST /api/tasks/notify-daily-summary ────────────────────────
// Dispatches notification of all today's tasks and pending workload to Admins & Managers
router.post("/notify-daily-summary", requirePermission("tasks.view"), asyncHandler(async (req, res) => {
  if (!checkIsPrivileged(req)) {
    throw createError("Forbidden: Only managers can send the daily tasks briefing", 403);
  }
  const allTasks = await db
    .select({
      id: tasksTable.id,
      title: tasksTable.title,
      status: tasksTable.status,
      dueDate: tasksTable.dueDate,
      assigneeId: tasksTable.assigneeId,
      assigneeName: usersTable.name,
    })
    .from(tasksTable)
    .leftJoin(usersTable, eq(tasksTable.assigneeId, usersTable.id))
    .where(isNull(tasksTable.deletedAt));

  // "Today" is the agency's calendar day (IST), not the UTC day.
  const todayStr = istDate();
  const todaysTasks = allTasks.filter((t) => {
    if (t.status === "DONE" || t.status === "COMPLETED") return false;
    if (!t.dueDate) return false;
    const dueStr = istDate(t.dueDate);
    return dueStr === todayStr;
  });

  const pendingOverdueTasks = allTasks.filter((t) => {
    if (t.status === "DONE" || t.status === "COMPLETED") return false;
    if (!t.dueDate) return false;
    const dueStr = istDate(t.dueDate);
    return dueStr < todayStr;
  });

  // Group by employee
  const employeeCountMap: Record<string, number> = {};
  todaysTasks.forEach((t) => {
    const name = t.assigneeName || "Unassigned";
    employeeCountMap[name] = (employeeCountMap[name] || 0) + 1;
  });

  const breakdown = Object.entries(employeeCountMap)
    .map(([emp, count]) => `${emp}: ${count}`)
    .join(", ");

  await NotificationService.notifyAdminsAndManagers({
    type: "DAILY_TASKS_ALERT",
    priority: "HIGH",
    title: `📋 Daily Tasks Briefing (${todaysTasks.length} tasks today)`,
    message: todaysTasks.length > 0
      ? `Today's Tasks: ${breakdown || `${todaysTasks.length} total`}. ${pendingOverdueTasks.length > 0 ? `(${pendingOverdueTasks.length} overdue tasks require attention).` : ""}`
      : `No tasks due today. ${pendingOverdueTasks.length} pending/overdue task(s) in queue.`,
    actionUrl: "/tasks",
  });

  return res.json({
    success: true,
    totalToday: todaysTasks.length,
    totalOverdue: pendingOverdueTasks.length,
    todaysTasks,
  });
}));

// ─── Phase 5: Task Dependencies & Checklists ──────────────────────────────────

router.get("/:id/dependencies", requirePermission("tasks.view"), asyncHandler(async (req, res) => {
  const taskId = req.params.id as string;
  await loadTaskForRequester(req, taskId);

  const rows = await db
    .select({
      id: taskDependenciesTable.id,
      taskId: taskDependenciesTable.taskId,
      dependsOnTaskId: taskDependenciesTable.dependsOnTaskId,
      overrideReason: taskDependenciesTable.overrideReason,
      overriddenBy: taskDependenciesTable.overriddenBy,
      overriddenAt: taskDependenciesTable.overriddenAt,
      predecessorTitle: tasksTable.title,
      predecessorStatus: tasksTable.status,
    })
    .from(taskDependenciesTable)
    .innerJoin(tasksTable, eq(taskDependenciesTable.dependsOnTaskId, tasksTable.id))
    .where(and(eq(taskDependenciesTable.taskId, taskId), liveTask));

  return res.json(rows);
}));

router.post("/:id/dependencies", requirePermission("tasks.edit"), asyncHandler(async (req, res) => {
  const taskId = req.params.id as string;
  const { dependsOnTaskId } = req.body ?? {};
  if (!isValidUUID(taskId) || !isValidUUID(String(dependsOnTaskId))) {
    throw createError("Valid taskId and dependsOnTaskId are required", 400);
  }
  if (taskId === dependsOnTaskId) {
    throw createError("A task cannot depend on itself", 400);
  }

  // The caller must be able to see both tasks being linked.
  await loadTaskForRequester(req, taskId);
  await loadTaskForRequester(req, String(dependsOnTaskId));

  // Prevent circular dependencies: walk the graph level by level from dependsOnTaskId, loading
  // only the edges that are actually reachable instead of the whole dependency table.
  const visited = new Set<string>();
  let frontier = [String(dependsOnTaskId)];
  while (frontier.length > 0) {
    if (frontier.includes(taskId)) {
      throw createError("Circular dependency detected and rejected", 400);
    }
    const next = frontier.filter((id) => !visited.has(id));
    next.forEach((id) => visited.add(id));
    if (next.length === 0) break;
    if (visited.size > 5000) throw createError("Dependency graph too large", 400);
    const edges = await db
      .select({ dependsOnTaskId: taskDependenciesTable.dependsOnTaskId })
      .from(taskDependenciesTable)
      .where(inArray(taskDependenciesTable.taskId, next));
    frontier = edges.map((e) => e.dependsOnTaskId);
  }

  const [created] = await db
    .insert(taskDependenciesTable)
    .values({ taskId, dependsOnTaskId: String(dependsOnTaskId) })
    .returning();
  return res.status(201).json(created);
}));

router.post("/:id/dependencies/:depId/override", requirePermission("tasks.edit"), asyncHandler(async (req, res) => {
  if (!checkIsPrivileged(req)) {
    throw createError("Forbidden: Only authorized managers can override task dependencies", 403);
  }
  const depId = req.params.depId as string;
  const reason = String(req.body?.reason || "").trim();
  if (!isValidUUID(depId)) throw createError("Invalid dependency ID format", 400);
  if (!reason) throw createError("A recorded override reason is required", 400);

  const [updated] = await db
    .update(taskDependenciesTable)
    .set({
      overrideReason: reason,
      overriddenBy: (req as any).userId,
      overriddenAt: new Date(),
    })
    .where(and(eq(taskDependenciesTable.id, depId), eq(taskDependenciesTable.taskId, req.params.id as string)))
    .returning();
  if (!updated) throw createError("Dependency not found", 404);
  return res.json(updated);
}));

router.get("/:id/checklists", requirePermission("tasks.view"), asyncHandler(async (req, res) => {
  const taskId = req.params.id as string;
  await loadTaskForRequester(req, taskId);
  const items = await db
    .select()
    .from(taskChecklistsTable)
    .where(eq(taskChecklistsTable.taskId, taskId))
    .orderBy(asc(taskChecklistsTable.sortOrder), asc(taskChecklistsTable.createdAt));
  return res.json(items);
}));

router.post("/:id/checklists", requirePermission("tasks.edit"), asyncHandler(async (req, res) => {
  const taskId = req.params.id as string;
  const title = String(req.body?.title || "").trim().slice(0, 300);
  if (!isValidUUID(taskId) || !title) throw createError("Valid taskId and checklist title are required", 400);
  await loadTaskForRequester(req, taskId);

  const [created] = await db
    .insert(taskChecklistsTable)
    .values({
      taskId,
      title,
      sortOrder: Number(req.body?.sortOrder) || 0,
    })
    .returning();
  return res.status(201).json(created);
}));

router.patch("/:id/checklists/:itemId", requirePermission("tasks.edit"), asyncHandler(async (req, res) => {
  const itemId = req.params.itemId as string;
  if (!isValidUUID(itemId)) throw createError("Invalid checklist item ID", 400);
  await loadTaskForRequester(req, req.params.id as string);
  const isCompleted = Boolean(req.body?.isCompleted);

  const [updated] = await db
    .update(taskChecklistsTable)
    .set({
      isCompleted,
      completedBy: isCompleted ? (req as any).userId : null,
      completedAt: isCompleted ? new Date() : null,
    })
    .where(and(eq(taskChecklistsTable.id, itemId), eq(taskChecklistsTable.taskId, req.params.id as string)))
    .returning();
  if (!updated) throw createError("Checklist item not found", 404);
  return res.json(updated);
}));

export default router;
