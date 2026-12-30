import { Router } from "express";
import { db } from "@workspace/db";
import {
  projectsTable,
  subprojectsTable,
  clientsTable,
  usersTable,
  notifications,
  projectRequestsTable,
  projectMilestonesTable,
} from "@workspace/db/schema";
import { eq, aliasedTable, sql, desc, asc, and, isNull } from "drizzle-orm";
import { logger } from "../lib/logger";
import { assertOneOf } from "../lib/stateMachine";
import { asyncHandler } from "../lib/asyncHandler";
import { createError } from "../middleware/errorHandler";
import { sanitizeAndValidate, isValidUUID } from "../lib/validation";
import { requirePermission, requireAnyPermission, canManageProjectWorkspace, isManagerRole } from "../middleware/auth";
import { NotificationService } from "../services/notificationService";
import { parseOptInPage, setTotalCount, selectListFields } from "../lib/pagination";
import { validateBody } from "../middleware/validate";
import {
  CompleteProjectBody,
  CreateMilestoneBody,
  CreateProjectBody,
  CreateProjectRequestBody,
  CreateSubprojectBody,
  UpdateMilestoneBody,
  UpdateProjectBody,
  UpdateProjectRequestStatusBody,
  UpdateSubprojectBody,
} from "@workspace/api-zod";

const router = Router();

const assignedUserTable = aliasedTable(usersTable, "assignedUser");

/** True when the user is the project's assignee or one of its co-assignees / team members (matched by id). */
function isAssignedToProject(project: any, userId: string): boolean {
  if (!project || !userId) return false;
  if (project.assignedTo && project.assignedTo === userId) return true;
  if (Array.isArray(project.coAssignees) && project.coAssignees.includes(userId)) return true;
  if (Array.isArray(project.teamMembers) && project.teamMembers.includes(userId)) return true;
  return false;
}

function sanitizeProject(body: any, isUpdate = false) {
  const {
    id,
    createdAt,
    updatedAt,
    createdBy,
    updatedBy,
    deletedAt,
    clientName,
    assignedEmployeeName,
    taskCount,
    completedTaskCount,
    ...rest
  } = body || {};

  if (!isUpdate && (!rest.name || typeof rest.name !== "string" || rest.name.trim() === "")) {
    throw createError("Project name is required", 400, undefined, "name");
  }
  if (isUpdate && rest.name !== undefined) {
    if (typeof rest.name !== "string" || rest.name.trim() === "") {
      throw createError("Project name cannot be empty", 400, undefined, "name");
    }
  }

  if (rest.endDate && !rest.dueDate) {
    rest.dueDate = rest.endDate;
  }

  const result = sanitizeAndValidate(rest, {
    uuids: ["clientId", "assignedTo"],
    numbers: ["completionPercentage"],
    dates: ["startDate", "dueDate", "endDate", "assignmentActionAt", "startedAt", "completedAt"],
    enums: {
      status: ["NOT_STARTED", "PLANNING", "IN_PROGRESS", "UNDER_REVIEW", "COMPLETED", "ON_HOLD", "CANCELLED"],
      priority: ["LOW", "MEDIUM", "HIGH", "URGENT"],
      assignmentStatus: ["PENDING", "ACCEPTED", "REJECTED", "pending", "accepted", "rejected"],
    },
  });
  if (result.completionPercentage !== undefined && result.completionPercentage !== null) {
    const pct = result.completionPercentage;
    if (!Number.isInteger(pct) || pct < 0 || pct > 100) {
      throw createError("completionPercentage must be a whole number between 0 and 100", 400, undefined, "completionPercentage");
    }
  }
  if (rest.coAssignees !== undefined) {
    result.coAssignees = Array.isArray(rest.coAssignees) ? rest.coAssignees : [];
  }
  return result;
}

router.get("/", requirePermission("projects.view"), asyncHandler(async (req, res) => {
  // Optional filter (FA-33) and paging; without them every project comes back as before.
  const clientIdFilter = typeof req.query.clientId === "string" ? req.query.clientId : "";
  if (clientIdFilter && !isValidUUID(clientIdFilter)) {
    throw createError("clientId must be a valid id", 400, "VALIDATION_ERROR", "clientId");
  }
  const where = clientIdFilter
    ? and(isNull(clientsTable.deletedAt), eq(projectsTable.clientId, clientIdFilter))
    : isNull(clientsTable.deletedAt);
  const page = parseOptInPage(req);

  const query = db
    .select({
      id: projectsTable.id,
      name: projectsTable.name,
      status: projectsTable.status,
      priority: projectsTable.priority,
      clientId: projectsTable.clientId,
      clientName: clientsTable.companyName,
      startDate: projectsTable.startDate,
      dueDate: projectsTable.dueDate,
      description: projectsTable.description,
      startedAt: projectsTable.startedAt,
      completedAt: projectsTable.completedAt,
      completionNotes: projectsTable.completionNotes,
      completionPercentage: projectsTable.completionPercentage,
      activityTimeline: projectsTable.activityTimeline,
      createdAt: projectsTable.createdAt,
      updatedAt: projectsTable.updatedAt,
      createdBy: projectsTable.createdBy,
      assignedTo: projectsTable.assignedTo,
      coAssignees: projectsTable.coAssignees,
      assignedEmployeeName: assignedUserTable.name,
      assignmentStatus: projectsTable.assignmentStatus,
      assignmentDescription: projectsTable.assignmentDescription,
      rejectionReason: projectsTable.rejectionReason,
      assignmentActionAt: projectsTable.assignmentActionAt,
    })
    .from(projectsTable)
    .leftJoin(clientsTable, eq(projectsTable.clientId, clientsTable.id))
    .leftJoin(assignedUserTable, eq(projectsTable.assignedTo, assignedUserTable.id))
    .where(where)
    .orderBy(
      sql`CASE WHEN ${projectsTable.dueDate} IS NULL THEN 1 ELSE 0 END`,
      projectsTable.dueDate,
      desc(projectsTable.createdAt),
      projectsTable.id,
    )
    .$dynamic();

  const rows = await (page.requested ? query.limit(page.limit).offset(page.offset) : query);
  if (page.requested) {
    const [counted] = await db
      .select({ total: sql<number>`count(*)::int` })
      .from(projectsTable)
      .leftJoin(clientsTable, eq(projectsTable.clientId, clientsTable.id))
      .where(where);
    setTotalCount(res, Number(counted?.total ?? 0));
  } else {
    setTotalCount(res, rows.length);
  }
  return res.json(selectListFields(req, rows));
}));

router.post("/", requirePermission("projects.create"), validateBody(CreateProjectBody), asyncHandler(async (req, res) => {
  const systemRole = (req as any).userSystemRole;
  if (!canManageProjectWorkspace(systemRole, (req as any).userConfiguredModules)) {
    throw createError("Forbidden: Employees cannot create projects", 403);
  }

  const { id: _id, createdAt: _ts, ...body } = req.body;
  const sanitized = sanitizeProject(body, false);
  delete sanitized.activityTimeline; // written by the server only

  if (sanitized.assignedTo && !sanitized.assignmentStatus) {
    sanitized.assignmentStatus = "PENDING";
  }

  const requesterId = (req as any).userId;
  const [row] = await db.insert(projectsTable).values({ ...sanitized, createdBy: requesterId }).returning();

  if (row) {
    try {
      const [creator] = await db.select({ name: usersTable.name }).from(usersTable).where(eq(usersTable.id, requesterId));
      const creatorName = creator?.name || "A user";

      // 1. Notify assigned user if assignedTo is set and different from creator
      if (row.assignedTo && row.assignedTo !== requesterId) {
        await NotificationService.createNotification({
          userId: row.assignedTo,
          title: "📁 New Project Assigned",
          message: `${creatorName} assigned you to the project "${row.name}".`,
          type: "PROJECT",
          priority: (row.priority as any) || "HIGH",
          referenceId: row.id,
          referenceType: "PROJECT",
          createdBy: requesterId,
          action: "PROJECT_ASSIGNED",
          actionUrl: `/projects?id=${row.id}`,
        });
      }

      // 2. Notify Admins and Managers about project creation
      await NotificationService.notifyAdminsAndManagers({
        title: "📁 New Project Created",
        message: `${creatorName} created project "${row.name}".`,
        type: "PROJECT",
        priority: (row.priority as any) || "MEDIUM",
        referenceId: row.id,
        referenceType: "PROJECT",
        createdBy: requesterId,
        action: "PROJECT_CREATED",
        actionUrl: `/projects?id=${row.id}`,
      });
    } catch (e) {
      logger.warn({ err: e }, "Failed to create project creation notification");
    }
  }

  return res.status(201).json(row);
}));

// ─── Static routes: must be registered BEFORE "/:id" so they are not shadowed (5.2-1) ───

// Get all subprojects across all projects
router.get("/subprojects", requireAnyPermission("projects.view", "tasks.view", "tasks.create", "tasks.edit"), asyncHandler(async (req, res) => {
  const projectId = typeof req.query.projectId === "string" ? req.query.projectId : undefined;
  if (projectId && projectId !== "all" && projectId !== "none" && !isValidUUID(projectId)) {
    throw createError("projectId must be a valid id", 400, undefined, "projectId");
  }
  const conditions = projectId && projectId !== "all" && projectId !== "none"
    ? [eq(subprojectsTable.projectId, projectId)]
    : [];

  const subprojects = await db
    .select({
      id: subprojectsTable.id,
      projectId: subprojectsTable.projectId,
      projectName: projectsTable.name,
      name: subprojectsTable.name,
      status: subprojectsTable.status,
      priority: subprojectsTable.priority,
      description: subprojectsTable.description,
      objective: subprojectsTable.objective,
      requirements: subprojectsTable.requirements,
      deliverables: subprojectsTable.deliverables,
      notes: subprojectsTable.notes,
      startDate: subprojectsTable.startDate,
      dueDate: subprojectsTable.dueDate,
      assignedTo: subprojectsTable.assignedTo,
      assignedEmployeeName: assignedUserTable.name,
      createdAt: subprojectsTable.createdAt,
      updatedAt: subprojectsTable.updatedAt,
      createdBy: subprojectsTable.createdBy,
    })
    .from(subprojectsTable)
    .leftJoin(projectsTable, eq(subprojectsTable.projectId, projectsTable.id))
    .leftJoin(assignedUserTable, eq(subprojectsTable.assignedTo, assignedUserTable.id))
    .where(conditions.length > 0 ? conditions[0] : undefined);

  return res.json(subprojects);
}));

// Get all project requests (for Admins / Managers) or filtered
router.get("/requests/all", requirePermission("projects.view"), asyncHandler(async (req, res) => {
  const requesterId = (req as any).userId;
  const isPrivileged = canManageProjectWorkspace(
    (req as any).userSystemRole,
    (req as any).userConfiguredModules,
  );

  const requesterUserTable = aliasedTable(usersTable, "requesterUser");

  let query = db
    .select({
      id: projectRequestsTable.id,
      projectId: projectRequestsTable.projectId,
      projectName: projectsTable.name,
      requestedBy: projectRequestsTable.requestedBy,
      requesterName: requesterUserTable.name,
      requesterEmail: requesterUserTable.email,
      requestType: projectRequestsTable.requestType,
      title: projectRequestsTable.title,
      description: projectRequestsTable.description,
      status: projectRequestsTable.status,
      adminNotes: projectRequestsTable.adminNotes,
      createdAt: projectRequestsTable.createdAt,
      updatedAt: projectRequestsTable.updatedAt,
    })
    .from(projectRequestsTable)
    .innerJoin(projectsTable, eq(projectRequestsTable.projectId, projectsTable.id))
    .innerJoin(requesterUserTable, eq(projectRequestsTable.requestedBy, requesterUserTable.id));

  let requests;
  if (isPrivileged) {
    requests = await query;
  } else {
    requests = await query.where(eq(projectRequestsTable.requestedBy, requesterId));
  }

  return res.json(requests);
}));

// Approve or Reject a project request (Admin or Super Admin only)
router.patch("/requests/:requestId/status", requirePermission("projects.view"), validateBody(UpdateProjectRequestStatusBody), asyncHandler(async (req, res) => {
  const { requestId } = req.params;
  const { status, adminNotes } = req.body || {};
  const systemRole = (req as any).userSystemRole;
  const isPrivileged = canManageProjectWorkspace(systemRole, (req as any).userConfiguredModules);

  if (!isPrivileged) {
    throw createError("Forbidden: Only administrators can approve or reject project requests", 403);
  }

  if (!["APPROVED", "REJECTED"].includes(status)) {
    throw createError("Status must be APPROVED or REJECTED", 400);
  }
  if (!isValidUUID(requestId as string)) throw createError("Invalid request id", 400, undefined, "requestId");

  const [existing] = await db.select().from(projectRequestsTable).where(eq(projectRequestsTable.id, requestId as string));
  if (!existing) throw createError("Project request not found", 404);

  const [updated] = await db
    .update(projectRequestsTable)
    .set({
      status,
      adminNotes: adminNotes || null,
      updatedAt: new Date(),
    })
    .where(eq(projectRequestsTable.id, requestId as string))
    .returning();

  return res.json(updated);
}));

// ─── Parameterised project routes ───

router.get("/:id", requirePermission("projects.view"), asyncHandler(async (req, res) => {
  const [row] = await db
    .select({
      id: projectsTable.id,
      name: projectsTable.name,
      status: projectsTable.status,
      priority: projectsTable.priority,
      clientId: projectsTable.clientId,
      clientName: clientsTable.companyName,
      startDate: projectsTable.startDate,
      dueDate: projectsTable.dueDate,
      description: projectsTable.description,
      startedAt: projectsTable.startedAt,
      completedAt: projectsTable.completedAt,
      completionNotes: projectsTable.completionNotes,
      completionPercentage: projectsTable.completionPercentage,
      activityTimeline: projectsTable.activityTimeline,
      createdAt: projectsTable.createdAt,
      updatedAt: projectsTable.updatedAt,
      createdBy: projectsTable.createdBy,
      assignedTo: projectsTable.assignedTo,
      coAssignees: projectsTable.coAssignees,
      assignedEmployeeName: assignedUserTable.name,
      assignmentStatus: projectsTable.assignmentStatus,
      assignmentDescription: projectsTable.assignmentDescription,
      rejectionReason: projectsTable.rejectionReason,
      assignmentActionAt: projectsTable.assignmentActionAt,
    })
    .from(projectsTable)
    .leftJoin(clientsTable, eq(projectsTable.clientId, clientsTable.id))
    .leftJoin(assignedUserTable, eq(projectsTable.assignedTo, assignedUserTable.id))
    .where(and(eq(projectsTable.id, (req.params.id as string)), isNull(clientsTable.deletedAt)));
  if (!row) throw createError("Not found", 404);
  return res.json(row);
}));

router.patch("/:id", requirePermission("projects.edit"), validateBody(UpdateProjectBody), asyncHandler(async (req, res) => {
  const { id: _id, createdAt: _ts, ...body } = req.body ?? {};
  const sanitized = sanitizeProject(body, true);

  const [project] = await db.select().from(projectsTable).where(eq(projectsTable.id, req.params.id as string));
  if (!project) throw createError("Not found", 404);

  const requesterId = (req as any).userId;
  const requesterRole = (req as any).userRole;
  const systemRole = (req as any).userSystemRole;
  const userRoleText = (req as any).userRoleText;
  const isPrivileged = canManageProjectWorkspace(systemRole, (req as any).userConfiguredModules, userRoleText) || isManagerRole(userRoleText);

  if (sanitized.status === "DONE") {
    sanitized.status = "COMPLETED";
  }

  if (!isPrivileged) {
    // Employees can update assignmentStatus, status, completionNotes, completionPercentage, startedAt, completedAt, activityTimeline
    const allowedKeys = [
      "id", "_id", "assignmentStatus", "rejectionReason", "status", "completionNotes",
      "completionPercentage", "startedAt", "completedAt", "activityTimeline"
    ];
    const modifiedKeys = Object.keys(body).filter(k => body[k] !== undefined);
    const hasForbiddenKey = modifiedKeys.some(k => !allowedKeys.includes(k));

    if (hasForbiddenKey) {
      throw createError("Forbidden: Employees cannot directly edit project metadata (client, assigned employee, due dates).", 403);
    }

    // Employees may only touch projects they are assigned to (or co-assigned on). An unassigned project is not
    // editable by an employee, and the assignee is matched by user id only (never by display name).
    const isAssigned = isAssignedToProject(project, requesterId);

    if (!isAssigned) {
      throw createError("Forbidden: You are not assigned to this project.", 403);
    }
  }

  const [updaterUser] = await db.select({ name: usersTable.name }).from(usersTable).where(eq(usersTable.id, requesterId));
  const updaterName = updaterUser?.name || "User";

  // Build / update activity timeline
  let timeline: any[] = Array.isArray(project.activityTimeline) ? [...(project.activityTimeline as any[])] : [];

  // 1. If project was just created or assigned and has no timeline, add assigned event
  if (timeline.length === 0 && project.createdAt) {
    timeline.push({
      id: crypto.randomUUID(),
      type: "ASSIGNED",
      actorId: project.assignedTo || requesterId,
      actorName: project.assignedTo ? "System" : updaterName,
      message: "Project assigned",
      timestamp: new Date(project.createdAt).toISOString(),
    });
  }

  // A completed project is reopened by a manager, never by an assignee changing its status.
  const isReopen = project.status === "COMPLETED" && Boolean(sanitized.status) && sanitized.status !== "COMPLETED";
  if (isReopen && !isPrivileged) {
    throw createError("Forbidden: Only a manager can reopen a completed project", 403);
  }

  // Handle status transitions & updates
  if (sanitized.status && sanitized.status !== project.status) {
    if (isReopen) {
      sanitized.completedAt = null;
      if (sanitized.completionPercentage === undefined || sanitized.completionPercentage === 100) {
        sanitized.completionPercentage = sanitized.status === "NOT_STARTED" || sanitized.status === "PLANNING" ? 0 : 25;
      }
      timeline.push({
        id: crypto.randomUUID(),
        type: "REOPENED",
        actorId: requesterId,
        actorName: updaterName,
        message: `${updaterName} reopened project`,
        timestamp: new Date().toISOString(),
      });
    } else if (sanitized.status === "IN_PROGRESS") {
      if (!sanitized.startedAt && !project.startedAt) {
        sanitized.startedAt = new Date();
      }
      if (sanitized.completionPercentage === undefined && (!project.completionPercentage || project.completionPercentage === 0)) {
        sanitized.completionPercentage = 25;
      }
      timeline.push({
        id: crypto.randomUUID(),
        type: "STARTED",
        actorId: requesterId,
        actorName: updaterName,
        message: `${updaterName} started project`,
        timestamp: new Date().toISOString(),
      });
    } else if (sanitized.status === "COMPLETED") {
      sanitized.completedAt = new Date();
      sanitized.completionPercentage = 100;
      if (body.completionNotes !== undefined) {
        sanitized.completionNotes = body.completionNotes;
      }
      timeline.push({
        id: crypto.randomUUID(),
        type: "COMPLETED",
        actorId: requesterId,
        actorName: updaterName,
        message: `${updaterName} marked project as COMPLETED`,
        notes: sanitized.completionNotes || project.completionNotes || "",
        timestamp: new Date().toISOString(),
      });
    } else {
      timeline.push({
        id: crypto.randomUUID(),
        type: "STATUS_CHANGED",
        actorId: requesterId,
        actorName: updaterName,
        message: `${updaterName} updated status to ${sanitized.status.replace("_", " ")}`,
        timestamp: new Date().toISOString(),
      });
    }
  } else if (body.completionNotes !== undefined && body.completionNotes !== project.completionNotes) {
    sanitized.completionNotes = body.completionNotes;
    timeline.push({
      id: crypto.randomUUID(),
      type: "NOTES_UPDATED",
      actorId: requesterId,
      actorName: updaterName,
      message: `${updaterName} updated completion notes`,
      notes: body.completionNotes,
      timestamp: new Date().toISOString(),
    });
  } else if (sanitized.completionPercentage !== undefined && sanitized.completionPercentage !== project.completionPercentage) {
    timeline.push({
      id: crypto.randomUUID(),
      type: "PROGRESS_UPDATED",
      actorId: requesterId,
      actorName: updaterName,
      message: `${updaterName} updated progress to ${sanitized.completionPercentage}%`,
      timestamp: new Date().toISOString(),
    });
  }

  sanitized.activityTimeline = timeline;

  // Handle assignment status normalization & mandatory rejection reason validation
  if (sanitized.assignmentStatus) {
    const upperStatus = String(sanitized.assignmentStatus).toUpperCase();
    sanitized.assignmentStatus = upperStatus;
    
    if (upperStatus === "REJECTED") {
      const reason = sanitized.rejectionReason || body.rejectionReason;
      if (!reason || typeof reason !== "string" || reason.trim() === "") {
        throw createError("Rejection reason is mandatory", 400, undefined, "rejectionReason");
      }
      sanitized.rejectionReason = reason.trim();
    }
    sanitized.assignmentActionAt = new Date();
  }

  // If assignedTo is newly set or changed by Admin, set status to PENDING
  if (sanitized.assignedTo !== undefined && sanitized.assignedTo !== project.assignedTo) {
    if (sanitized.assignedTo) {
      sanitized.assignmentStatus = "PENDING";
      sanitized.rejectionReason = null;
      sanitized.assignmentActionAt = new Date();
    }
  }

  const [row] = await db
    .update(projectsTable)
    .set({ ...sanitized, updatedBy: requesterId, updatedAt: new Date() })
    .where(eq(projectsTable.id, (req.params.id as string)))
    .returning();

  if (!row) throw createError("Not found", 404);

  // Handle notifications
  try {
    const [updater] = await db.select({ name: usersTable.name }).from(usersTable).where(eq(usersTable.id, requesterId));
    const updaterName = updater?.name || "A user";

    // 1. If assignedTo changed or newly set
    if (sanitized.assignedTo !== undefined && sanitized.assignedTo !== project.assignedTo) {
      if (sanitized.assignedTo && sanitized.assignedTo !== requesterId) {
        await NotificationService.createNotification({
          userId: sanitized.assignedTo,
          title: "📁 Project Assigned",
          message: `${updaterName} assigned you to the project "${row.name}".`,
          type: "PROJECT",
          priority: "HIGH",
          referenceId: row.id,
          referenceType: "PROJECT",
          createdBy: requesterId,
          action: "PROJECT_ASSIGNED",
          actionUrl: `/projects?id=${row.id}`,
        });
      }

      const [assignedEmp] = sanitized.assignedTo
        ? await db.select({ name: usersTable.name }).from(usersTable).where(eq(usersTable.id, sanitized.assignedTo))
        : [null];
      const assignedEmpName = assignedEmp?.name || "an employee";

      await NotificationService.notifyAdminsAndManagers({
        title: "📁 Project Assigned",
        message: sanitized.assignedTo
          ? `${updaterName} assigned ${assignedEmpName} to the project "${row.name}".`
          : `${updaterName} unassigned the project "${row.name}".`,
        type: "PROJECT",
        priority: "MEDIUM",
        referenceId: row.id,
        referenceType: "PROJECT",
        createdBy: requesterId,
        action: "PROJECT_ASSIGNED",
        actionUrl: `/projects?id=${row.id}`,
      });
    }

    // 2. If employee accepted or rejected
    if (sanitized.assignmentStatus && (sanitized.assignmentStatus === "ACCEPTED" || sanitized.assignmentStatus === "REJECTED")) {
      const isAccepted = sanitized.assignmentStatus === "ACCEPTED";
      const title = isAccepted ? "✅ Project Assignment Accepted" : "❌ Project Assignment Rejected";
      const message = isAccepted
        ? `${updaterName} accepted the project assignment for '${row.name}'.`
        : `${updaterName} rejected project '${row.name}'. Reason: ${sanitized.rejectionReason || "No reason specified"}`;

      await NotificationService.notifyAdminsAndManagers({
        title,
        message,
        type: "PROJECT",
        priority: isAccepted ? "MEDIUM" : "HIGH",
        referenceId: row.id,
        referenceType: "PROJECT",
        createdBy: requesterId,
        action: isAccepted ? "PROJECT_APPROVED" : "PROJECT_REJECTED",
        actionUrl: `/projects?id=${row.id}`,
      });

      if (project.createdBy && project.createdBy !== requesterId) {
        await NotificationService.createNotification({
          userId: project.createdBy,
          title,
          message,
          type: "PROJECT",
          priority: isAccepted ? "MEDIUM" : "HIGH",
          referenceId: row.id,
          referenceType: "PROJECT",
          createdBy: requesterId,
          action: isAccepted ? "PROJECT_APPROVED" : "PROJECT_REJECTED",
          actionUrl: `/projects?id=${row.id}`,
        });
      }
    }

    // 3. Status Changed
    if (sanitized.status && sanitized.status !== project.status) {
      let statusTitle = "📝 Project Status Changed";
      let statusMsg = `${updaterName} changed status of project "${row.name}" to ${sanitized.status.replace("_", " ")}.`;
      let statusAction = "PROJECT_STATUS_CHANGED";
      let statusPriority: "LOW" | "MEDIUM" | "HIGH" | "URGENT" = "MEDIUM";

      if (sanitized.status === "UNDER_REVIEW") {
        statusTitle = "⏳ Project Submitted for Review";
        statusMsg = `${updaterName} submitted project "${row.name}" for review.`;
        statusAction = "PROJECT_SUBMITTED";
        statusPriority = "HIGH";
      } else if (sanitized.status === "COMPLETED") {
        statusTitle = "🎉 Project Completed";
        statusMsg = `${updaterName} marked project "${row.name}" as COMPLETED.`;
        statusAction = "PROJECT_COMPLETED";
        statusPriority = "HIGH";
      } else if (
        (project.status === "COMPLETED" || project.status === "CANCELLED" || project.status === "ON_HOLD") &&
        (sanitized.status === "IN_PROGRESS" || sanitized.status === "PLANNING" || sanitized.status === "NOT_STARTED")
      ) {
        statusTitle = "🔄 Project Reopened";
        statusMsg = `${updaterName} reopened project "${row.name}".`;
        statusAction = "PROJECT_REOPENED";
        statusPriority = "HIGH";
      } else if (project.status === "UNDER_REVIEW" && (sanitized.status === "IN_PROGRESS" || sanitized.status === "COMPLETED")) {
        statusTitle = "✅ Project Approved";
        statusMsg = `${updaterName} approved project "${row.name}".`;
        statusAction = "PROJECT_APPROVED";
        statusPriority = "HIGH";
      } else if (project.status === "UNDER_REVIEW" && (sanitized.status === "CANCELLED" || sanitized.status === "ON_HOLD")) {
        statusTitle = "❌ Project Rejected";
        statusMsg = `${updaterName} rejected project "${row.name}".`;
        statusAction = "PROJECT_REJECTED";
        statusPriority = "HIGH";
      }

      await NotificationService.notifyAdminsAndManagers({
        title: statusTitle,
        message: statusMsg,
        type: "PROJECT",
        priority: statusPriority,
        referenceId: row.id,
        referenceType: "PROJECT",
        createdBy: requesterId,
        action: statusAction,
        actionUrl: `/projects?id=${row.id}`,
      });

      const extraNotify = new Set<string>();
      if (row.assignedTo) extraNotify.add(row.assignedTo);
      if (project.createdBy) extraNotify.add(project.createdBy);
      extraNotify.delete(requesterId);

      for (const targetId of extraNotify) {
        await NotificationService.createNotification({
          userId: targetId,
          title: statusTitle,
          message: statusMsg,
          type: "PROJECT",
          priority: statusPriority,
          referenceId: row.id,
          referenceType: "PROJECT",
          createdBy: requesterId,
          action: statusAction,
          actionUrl: `/projects?id=${row.id}`,
        });
      }
    }

    // 4. Completion notes updated
    if (body.completionNotes !== undefined && body.completionNotes !== project.completionNotes && (!sanitized.status || sanitized.status === project.status)) {
      await NotificationService.notifyAdminsAndManagers({
        title: "📝 Completion Notes Updated",
        message: `${updaterName} updated completion notes for project "${row.name}".`,
        type: "PROJECT",
        priority: "MEDIUM",
        referenceId: row.id,
        referenceType: "PROJECT",
        createdBy: requesterId,
        action: "PROJECT_STATUS_CHANGED",
        actionUrl: `/projects?id=${row.id}`,
      });
    } else if (
      (requesterRole === "EMPLOYEE" || (sanitized.dueDate && sanitized.dueDate !== project.dueDate)) &&
      !sanitized.assignmentStatus
    ) {
      // 4. Employee updated project or deadline changed without status change
      const isDeadlineChange = sanitized.dueDate && sanitized.dueDate !== project.dueDate;
      const title = isDeadlineChange ? "⏰ Project Deadline Changed" : "📁 Project Updated";
      const message = isDeadlineChange
        ? `${updaterName} updated deadline for project "${row.name}".`
        : `${updaterName} updated project "${row.name}".`;

      await NotificationService.notifyAdminsAndManagers({
        title,
        message,
        type: "PROJECT",
        priority: "MEDIUM",
        referenceId: row.id,
        referenceType: "PROJECT",
        createdBy: requesterId,
        action: "PROJECT_UPDATED",
        actionUrl: `/projects?id=${row.id}`,
      });

      if (row.assignedTo && row.assignedTo !== requesterId) {
        await NotificationService.createNotification({
          userId: row.assignedTo,
          title,
          message,
          type: "PROJECT",
          priority: "MEDIUM",
          referenceId: row.id,
          referenceType: "PROJECT",
          createdBy: requesterId,
          action: "PROJECT_UPDATED",
          actionUrl: `/projects?id=${row.id}`,
        });
      }
    }
  } catch (e) {
    logger.warn({ err: e }, "Error sending project notification");
  }

  return res.json(row);
}));

router.post("/:id/complete", requirePermission("projects.edit"), validateBody(CompleteProjectBody), asyncHandler(async (req, res) => {
  const [project] = await db.select().from(projectsTable).where(eq(projectsTable.id, req.params.id as string));
  if (!project) throw createError("Not found", 404);

  const requesterId = (req as any).userId;
  const systemRole = (req as any).userSystemRole;
  const userRoleText = (req as any).userRoleText;
  const isPrivileged = canManageProjectWorkspace(systemRole, (req as any).userConfiguredModules, userRoleText) || isManagerRole(userRoleText);

  if (!isPrivileged) {
    // Employees may only touch projects they are assigned to (or co-assigned on). An unassigned project is not
    // editable by an employee, and the assignee is matched by user id only (never by display name).
    const isAssigned = isAssignedToProject(project, requesterId);

    if (!isAssigned) {
      throw createError("Forbidden: You are not assigned to this project.", 403);
    }
  }

  const [updaterUser] = await db.select({ name: usersTable.name }).from(usersTable).where(eq(usersTable.id, requesterId));
  const updaterName = updaterUser?.name || "Manager";
  const notes = req.body?.notes || req.body?.completionNotes || "Marked completed by manager";

  let timeline: any[] = Array.isArray(project.activityTimeline) ? [...(project.activityTimeline as any[])] : [];
  timeline.push({
    id: crypto.randomUUID(),
    type: "COMPLETED",
    actorId: requesterId,
    actorName: updaterName,
    message: `${updaterName} marked project as COMPLETED`,
    notes,
    timestamp: new Date().toISOString(),
  });

  const [row] = await db
    .update(projectsTable)
    .set({
      status: "COMPLETED",
      completionPercentage: 100,
      completionNotes: notes,
      completedAt: new Date(),
      activityTimeline: timeline,
      updatedBy: requesterId,
      updatedAt: new Date(),
    })
    .where(eq(projectsTable.id, req.params.id as string))
    .returning();

  try {
    await NotificationService.notifyAdminsAndManagers({
      title: "🎉 Project Completed",
      message: `${updaterName} marked project "${row.name}" as COMPLETED.`,
      type: "PROJECT",
      priority: "HIGH",
      referenceId: row.id,
      referenceType: "PROJECT",
      createdBy: requesterId,
      action: "PROJECT_COMPLETED",
      actionUrl: `/projects?id=${row.id}`,
    });
  } catch (e) {
    logger.warn({ err: e }, "Error sending project completed notification");
  }

  return res.json(row);
}));

router.delete("/:id", requirePermission("projects.delete"), asyncHandler(async (req, res) => {
  const systemRole = (req as any).userSystemRole;
  if (!canManageProjectWorkspace(systemRole, (req as any).userConfiguredModules)) {
    throw createError("Forbidden: Employees cannot delete projects", 403);
  }

  const [project] = await db.select().from(projectsTable).where(eq(projectsTable.id, req.params.id as string));
  const requesterId = (req as any).userId;

  await db.delete(projectsTable).where(eq(projectsTable.id, (req.params.id as string)));

  if (project) {
    try {
      const [deleter] = await db.select({ name: usersTable.name }).from(usersTable).where(eq(usersTable.id, requesterId));
      const deleterName = deleter?.name || "A user";

      await NotificationService.notifyAdminsAndManagers({
        title: "🗑️ Project Deleted",
        message: `${deleterName} deleted project "${project.name}".`,
        type: "PROJECT",
        priority: "HIGH",
        referenceId: project.id,
        referenceType: "PROJECT",
        createdBy: requesterId,
        action: "PROJECT_UPDATED",
        actionUrl: "/projects",
      });

      if (project.assignedTo && project.assignedTo !== requesterId) {
        await NotificationService.createNotification({
          userId: project.assignedTo,
          title: "🗑️ Project Deleted",
          message: `${deleterName} deleted project "${project.name}".`,
          type: "PROJECT",
          priority: "HIGH",
          referenceId: project.id,
          referenceType: "PROJECT",
          createdBy: requesterId,
          action: "PROJECT_UPDATED",
          actionUrl: "/projects",
        });
      }
    } catch (e) {
      logger.warn({ err: e }, "Failed to send project deletion notification");
    }
  }

  return res.status(204).send();
}));

// ─── Subprojects API Endpoints ─────────────────────────────────

function sanitizeSubproject(body: any, isUpdate = false) {
  const { id, createdAt, updatedAt, createdBy, updatedBy, ...rest } = body || {};

  if (!isUpdate && (!rest.name || typeof rest.name !== "string" || rest.name.trim() === "")) {
    throw createError("Subproject name is required", 400, undefined, "name");
  }
  if (isUpdate && rest.name !== undefined) {
    if (typeof rest.name !== "string" || rest.name.trim() === "") {
      throw createError("Subproject name cannot be empty", 400, undefined, "name");
    }
  }

  return sanitizeAndValidate(rest, {
    uuids: ["assignedTo"],
    dates: ["startDate", "dueDate"],
    enums: {
      status: ["NOT_STARTED", "PLANNING", "IN_PROGRESS", "UNDER_REVIEW", "COMPLETED", "ON_HOLD", "CANCELLED"],
      priority: ["LOW", "MEDIUM", "HIGH", "URGENT"],
    },
  });
}

// Get subprojects for a project
router.get("/:id/subprojects", requireAnyPermission("projects.view", "tasks.view", "tasks.create", "tasks.edit"), asyncHandler(async (req, res) => {
  const projectId = req.params.id as string;
  const conditions = projectId === "all" ? [] : [eq(subprojectsTable.projectId, projectId)];

  const subprojects = await db
    .select({
      id: subprojectsTable.id,
      projectId: subprojectsTable.projectId,
      projectName: projectsTable.name,
      name: subprojectsTable.name,
      status: subprojectsTable.status,
      priority: subprojectsTable.priority,
      description: subprojectsTable.description,
      objective: subprojectsTable.objective,
      requirements: subprojectsTable.requirements,
      deliverables: subprojectsTable.deliverables,
      notes: subprojectsTable.notes,
      startDate: subprojectsTable.startDate,
      dueDate: subprojectsTable.dueDate,
      assignedTo: subprojectsTable.assignedTo,
      assignedEmployeeName: assignedUserTable.name,
      createdAt: subprojectsTable.createdAt,
      updatedAt: subprojectsTable.updatedAt,
      createdBy: subprojectsTable.createdBy,
    })
    .from(subprojectsTable)
    .leftJoin(projectsTable, eq(subprojectsTable.projectId, projectsTable.id))
    .leftJoin(assignedUserTable, eq(subprojectsTable.assignedTo, assignedUserTable.id))
    .where(conditions.length > 0 ? conditions[0] : undefined);

  return res.json(subprojects);
}));

// Create subproject inside a project
router.post("/:id/subprojects", requirePermission("projects.create"), validateBody(CreateSubprojectBody), asyncHandler(async (req, res) => {
  const projectId = req.params.id as string;
  
  // Verify project exists
  const [project] = await db.select().from(projectsTable).where(eq(projectsTable.id, projectId));
  if (!project) throw createError("Parent project not found", 404);

  const { id: _id, createdAt: _ts, ...body } = req.body;
  const sanitized = sanitizeSubproject(body, false);
  const requesterId = (req as any).userId;

  const [row] = await db
    .insert(subprojectsTable)
    .values({ ...sanitized, projectId, createdBy: requesterId })
    .returning();

  return res.status(201).json(row);
}));

// Update subproject
router.patch("/:projectId/subprojects/:subprojectId", requirePermission("projects.edit"), validateBody(UpdateSubprojectBody), asyncHandler(async (req, res) => {
  const { subprojectId, projectId } = req.params;
  const { id: _id, createdAt: _ts, projectId: _pid, ...body } = req.body || {};
  const sanitized = sanitizeSubproject(body, true);
  const requesterId = (req as any).userId;

  // The subproject must belong to the project in the URL.
  const scope = and(eq(subprojectsTable.id, subprojectId as string), eq(subprojectsTable.projectId, projectId as string));
  const [existing] = await db.select().from(subprojectsTable).where(scope);
  if (!existing) throw createError("Subproject not found", 404);

  const [row] = await db
    .update(subprojectsTable)
    .set({ ...sanitized, updatedBy: requesterId, updatedAt: new Date() })
    .where(scope)
    .returning();

  return res.json(row);
}));

// Delete subproject
router.delete("/:projectId/subprojects/:subprojectId", requirePermission("projects.delete"), asyncHandler(async (req, res) => {
  const { subprojectId, projectId } = req.params;

  const scope = and(eq(subprojectsTable.id, subprojectId as string), eq(subprojectsTable.projectId, projectId as string));
  const [existing] = await db.select().from(subprojectsTable).where(scope);
  if (!existing) throw createError("Subproject not found", 404);

  await db.delete(subprojectsTable).where(scope);

  return res.status(204).send();
}));

// ==========================================
// PROJECT MILESTONES (PROGRESS & DELIVERABLE GATES)
// ==========================================

const MILESTONE_STATUSES = ["PENDING", "IN_PROGRESS", "COMPLETED"] as const;

/** Loads the project a milestone/sub-resource hangs off: 400 on a malformed id, 404 when it does not exist. */
async function loadProjectOr404(projectId: string) {
  if (!isValidUUID(projectId)) throw createError("Invalid project id", 400, undefined, "projectId");
  const [project] = await db.select().from(projectsTable).where(eq(projectsTable.id, projectId));
  if (!project) throw createError("Project not found", 404);
  return project;
}

/** Managers/admins may edit any project; everyone else only a project they are assigned to (never an unassigned one). */
function assertCanEditProject(req: any, project: any) {
  const privileged =
    canManageProjectWorkspace(req.userSystemRole, req.userConfiguredModules, req.userRoleText) ||
    isManagerRole(req.userRoleText);
  if (privileged) return;
  if (!isAssignedToProject(project, req.userId)) {
    throw createError("Forbidden: You are not assigned to this project.", 403);
  }
}

function parseOptionalDate(value: unknown, field: string): Date | null {
  if (value === undefined || value === null || value === "") return null;
  const d = new Date(value as any);
  if (isNaN(d.getTime())) throw createError(`Invalid date for field: ${field}`, 400, undefined, field);
  return d;
}

// GET /api/projects/:id/milestones — get milestones for project
router.get("/:id/milestones", requirePermission("projects.view"), asyncHandler(async (req, res) => {
  const project = await loadProjectOr404(req.params.id as string);
  const rows = await db
    .select()
    .from(projectMilestonesTable)
    .where(eq(projectMilestonesTable.projectId, project.id))
    .orderBy(asc(projectMilestonesTable.orderIndex), asc(projectMilestonesTable.createdAt));

  return res.json(rows);
}));

// POST /api/projects/:id/milestones — create milestone
router.post("/:id/milestones", requirePermission("projects.edit"), validateBody(CreateMilestoneBody), asyncHandler(async (req, res) => {
  const project = await loadProjectOr404(req.params.id as string);
  assertCanEditProject(req, project);
  const { title, description, dueDate, orderIndex = 0 } = req.body || {};

  if (!title || typeof title !== "string" || !title.trim()) {
    throw createError("Milestone title is required", 400, undefined, "title");
  }
  const order = Number(orderIndex);
  if (!Number.isInteger(order)) throw createError("orderIndex must be a whole number", 400, undefined, "orderIndex");

  const [milestone] = await db
    .insert(projectMilestonesTable)
    .values({
      projectId: project.id,
      title: title.trim(),
      description: description || null,
      dueDate: parseOptionalDate(dueDate, "dueDate"),
      orderIndex: order,
      status: "PENDING",
    })
    .returning();

  return res.status(201).json(milestone);
}));

// PATCH /api/projects/:projectId/milestones/:milestoneId — update milestone
router.patch("/:projectId/milestones/:milestoneId", requirePermission("projects.edit"), validateBody(UpdateMilestoneBody), asyncHandler(async (req, res) => {
  const project = await loadProjectOr404(req.params.projectId as string);
  assertCanEditProject(req, project);
  const milestoneId = req.params.milestoneId as string;
  if (!isValidUUID(milestoneId)) throw createError("Invalid milestone id", 400, undefined, "milestoneId");
  const { title, description, dueDate, status, orderIndex } = req.body || {};

  if (title !== undefined && (typeof title !== "string" || !title.trim())) {
    throw createError("Milestone title cannot be empty", 400, undefined, "title");
  }
  if (status !== undefined) assertOneOf(status, MILESTONE_STATUSES, "status");
  if (orderIndex !== undefined && !Number.isInteger(Number(orderIndex))) {
    throw createError("orderIndex must be a whole number", 400, undefined, "orderIndex");
  }
  const parsedDue = dueDate !== undefined ? parseOptionalDate(dueDate, "dueDate") : undefined;

  const [updated] = await db
    .update(projectMilestonesTable)
    .set({
      ...(title !== undefined && { title: title.trim() }),
      ...(description !== undefined && { description }),
      ...(parsedDue !== undefined && { dueDate: parsedDue }),
      ...(status !== undefined && { status, completedAt: status === "COMPLETED" ? new Date() : null }),
      ...(orderIndex !== undefined && { orderIndex: Number(orderIndex) }),
      updatedAt: new Date(),
    })
    .where(and(eq(projectMilestonesTable.id, milestoneId), eq(projectMilestonesTable.projectId, project.id)))
    .returning();

  if (!updated) throw createError("Milestone not found", 404);
  return res.json(updated);
}));

// DELETE /api/projects/:projectId/milestones/:milestoneId — delete milestone
router.delete("/:projectId/milestones/:milestoneId", requirePermission("projects.edit"), asyncHandler(async (req, res) => {
  const project = await loadProjectOr404(req.params.projectId as string);
  assertCanEditProject(req, project);
  const milestoneId = req.params.milestoneId as string;
  if (!isValidUUID(milestoneId)) throw createError("Invalid milestone id", 400, undefined, "milestoneId");
  const [deleted] = await db
    .delete(projectMilestonesTable)
    .where(and(eq(projectMilestonesTable.id, milestoneId), eq(projectMilestonesTable.projectId, project.id)))
    .returning({ id: projectMilestonesTable.id });

  if (!deleted) throw createError("Milestone not found", 404);
  return res.status(204).send();
}));

// ==========================================
// PROJECT REQUEST FEATURE (RESOURCE/MODIFICATION REQUESTS)
// ==========================================

// Submit project request (Employee or Admin)
router.post("/:id/requests", requirePermission("projects.view"), validateBody(CreateProjectRequestBody), asyncHandler(async (req, res) => {
  const projectId = req.params.id as string;
  const requesterId = (req as any).userId;

  const [project] = await db.select().from(projectsTable).where(eq(projectsTable.id, projectId));
  if (!project) throw createError("Project not found", 404);

  const { requestType, title, description } = req.body || {};
  if (!requestType || !description) {
    throw createError("Request type and description are required", 400);
  }

  const [newRequest] = await db
    .insert(projectRequestsTable)
    .values({
      projectId,
      requestedBy: requesterId,
      requestType,
      title: title || "Project Modification / Resource Request",
      description,
      status: "PENDING",
    })
    .returning();

  // Notify super admins and managers
  await NotificationService.notifyAdminsAndManagers({
    title: "New Project Request",
    message: `New project request submitted for "${project.name}": ${title || requestType}`,
    type: "PROJECT",
    priority: "MEDIUM",
    referenceId: projectId,
    referenceType: "PROJECT",
    action: "PROJECT_REQUEST",
    actionUrl: `/projects?tab=requests`,
    createdBy: requesterId,
  }).catch((e) => logger.warn({ err: e }, "Failed to send project request notification"));

  return res.status(201).json(newRequest);
}));

// Get requests for a specific project
router.get("/:id/requests", requirePermission("projects.view"), asyncHandler(async (req, res) => {
  const projectId = req.params.id as string;
  await loadProjectOr404(projectId);
  const requesterUserTable = aliasedTable(usersTable, "requesterUser");

  const requests = await db
    .select({
      id: projectRequestsTable.id,
      projectId: projectRequestsTable.projectId,
      requestedBy: projectRequestsTable.requestedBy,
      requesterName: requesterUserTable.name,
      requestType: projectRequestsTable.requestType,
      title: projectRequestsTable.title,
      description: projectRequestsTable.description,
      status: projectRequestsTable.status,
      adminNotes: projectRequestsTable.adminNotes,
      createdAt: projectRequestsTable.createdAt,
      updatedAt: projectRequestsTable.updatedAt,
    })
    .from(projectRequestsTable)
    .innerJoin(requesterUserTable, eq(projectRequestsTable.requestedBy, requesterUserTable.id))
    .where(eq(projectRequestsTable.projectId, projectId));

  return res.json(requests);
}));

export default router;
