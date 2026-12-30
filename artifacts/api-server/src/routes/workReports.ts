import { Router } from "express";
import { db } from "@workspace/db";
import {
  workReportsTable,
  workReportVersionsTable,
  workReportAuditLogsTable,
  workReportReopenRequestsTable,
  notificationsTable,
  usersTable,
  tasksTable,
  timeEntriesTable,
  projectsTable,
  clientsTable,
  auditLogsTable,
  attendanceTable,
} from "@workspace/db/schema";
import { eq, desc, and, or, gte, lt, sql, isNull, isNotNull } from "drizzle-orm";
import { asyncHandler } from "../lib/asyncHandler";
import { createError } from "../middleware/errorHandler";
import { requirePermission, isManagerRole, hasPermission } from "../middleware/auth";
import { tagGuard } from "../middleware/guardMeta";
import { validateBody } from "../middleware/validate";
import {
  CreateWorkReportBody,
  RequestWorkReportChangesBody,
  RequestWorkReportReopenBody,
  ReviewWorkReportReopenBody,
  UpdateWorkReportBody,
} from "@workspace/api-zod";
import { parseConfiguredModules } from "../middleware/moduleAccess";
import { sendSandboxedHtml, safeHttpUrl } from "../lib/htmlSafety";
import { getCompanySettings } from "../lib/companySettings";
import { assertTransition, assertOneOf, type TransitionTable } from "../lib/stateMachine";
import { parsePagination, setTotalCount, MAX_PAGE_SIZE } from "../lib/pagination";
import { addDays, startOfDayIST, todayIST } from "../lib/ist";
import { logger } from "../lib/logger";

const router = Router();
router.use(requirePermission("reports.view"));

/**
 * The attendance line of the report PDF, derived from the employee's attendance rows in the reporting window
 * (it used to print a fixed "Present & Active Logged" whatever the data said, FG-47).
 */
export function summarizeAttendance(rows: Array<{ status?: string | null }>): string {
  if (rows.length === 0) return "No attendance recorded for this period";
  const counts = new Map<string, number>();
  for (const r of rows) {
    const key = String(r.status || "PRESENT").toUpperCase();
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const label: Record<string, string> = {
    PRESENT: "present",
    HALF_DAY: "half day",
    ABSENT: "absent",
    ON_LEAVE: "on leave",
    LEAVE: "on leave",
    HOLIDAY: "holiday",
  };
  const merged = new Map<string, number>();
  for (const [key, n] of counts) {
    const name = label[key] ?? key.toLowerCase().replace(/_/g, " ");
    merged.set(name, (merged.get(name) || 0) + n);
  }
  return Array.from(merged, ([name, n]) => `${n} ${name}`).join(", ");
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type WorkReportRow = typeof workReportsTable.$inferSelect;

// ---------------------------------------------------------------------------
// State machine
// ---------------------------------------------------------------------------

const STATUS = {
  DRAFT: "Draft",
  SUBMITTED: "Submitted",
  RESUBMITTED: "Resubmitted",
  UNDER_REVIEW: "Under Review",
  NEEDS_CHANGES: "Needs Changes",
  APPROVED: "Approved",
  ARCHIVED: "Archived",
} as const;
type ReportStatus = (typeof STATUS)[keyof typeof STATUS];

/**
 * The only status moves a work report may make (submit / review-status / request-changes / approve /
 * review-reopen / archive / restore). Anything else is a 409 INVALID_TRANSITION.
 */
export const REPORT_TRANSITIONS: TransitionTable<ReportStatus> = {
  Draft: ["Submitted", "Resubmitted"],
  Submitted: ["Under Review", "Needs Changes", "Approved"],
  Resubmitted: ["Under Review", "Needs Changes", "Approved"],
  "Under Review": ["Needs Changes", "Approved"],
  "Needs Changes": ["Resubmitted"],
  Approved: ["Needs Changes", "Archived"],
  Archived: ["Draft", "Submitted", "Resubmitted", "Under Review", "Needs Changes", "Approved"],
};

type ReportAction =
  | "submit"
  | "review-status"
  | "request-changes"
  | "approve"
  | "reopen-approve"
  | "archive"
  | "restore";

/** Statuses each action may start from. The table above then checks the target. */
export const ACTION_FROM: Record<ReportAction, readonly ReportStatus[]> = {
  submit: ["Draft", "Needs Changes"],
  "review-status": ["Submitted", "Resubmitted"],
  "request-changes": ["Submitted", "Resubmitted", "Under Review"],
  approve: ["Submitted", "Resubmitted", "Under Review"],
  "reopen-approve": ["Approved"],
  archive: ["Approved"],
  restore: ["Archived"],
};

function applyTransition(action: ReportAction, from: string, to: ReportStatus): void {
  if (!(ACTION_FROM[action] as readonly string[]).includes(from)) {
    throw createError(
      `A work report in "${from}" status cannot be moved with "${action}"`,
      409,
      "INVALID_TRANSITION",
      "status",
      { from, to, action, allowedFrom: [...ACTION_FROM[action]] },
    );
  }
  assertTransition(REPORT_TRANSITIONS, from as ReportStatus, to, "work report");
}

/** Approving, requesting changes on, or deciding a reopen of your own report is not allowed. */
function assertNotOwnReport(report: WorkReportRow, user: any, what: string): void {
  if (report.userId === user?.id) {
    throw createError(`You cannot ${what} your own report.`, 403, "SELF_APPROVAL_FORBIDDEN");
  }
}

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------

// Hydrate req.user from req.userId. Fails closed: no user row means no access.
router.use(tagGuard(asyncHandler(async (req: any, _res, next) => {
  const userId = req.userId || req.user?.id;
  if (!userId) throw createError("Unauthorized", 401);

  const [u] = await db
    .select({
      id: usersTable.id,
      name: usersTable.name,
      email: usersTable.email,
      role: usersTable.role,
      systemRole: usersTable.systemRole,
      allowedModules: usersTable.allowedModules,
      isDelegatedAdmin: usersTable.isDelegatedAdmin,
      isActive: usersTable.isActive,
    })
    .from(usersTable)
    .where(eq(usersTable.id, userId));

  if (!u || u.isActive === false) throw createError("Unauthorized", 401);
  req.user = u;
  next();
}), { kind: "helper", name: "reportUser" }));

// Who may SEE everyone's reports: managers, delegated admins and holders of the Reports module. Changing or
// deleting someone else's report needs reports.approve (see mayManage); the module alone only grants viewing.
function isManagerOrAdmin(user: any): boolean {
  if (!user) return false;
  return isManagerRole(user.systemRole) ||
    isManagerRole(user.role) ||
    Boolean(user.isDelegatedAdmin) ||
    user.systemRole === "SUPER_ADMIN" ||
    parseConfiguredModules(user.allowedModules).includes("reports");
}

function mayManage(req: any): boolean {
  return hasPermission(req, "reports.approve");
}

function assertOwnerOrReviewer(req: any, report: any): void {
  if (report.userId !== req.user?.id && !mayManage(req)) {
    throw createError("You can only change your own reports.", 403);
  }
}

function assertReportAccess(report: any, user: any): void {
  if (!isManagerOrAdmin(user) && report.userId !== user?.id) {
    throw createError("You do not have permission to access this report.", 403);
  }
}

// ---------------------------------------------------------------------------
// Helpers (audit / version rows run inside the caller's transaction)
// ---------------------------------------------------------------------------

async function lockReport(tx: Tx, id: string): Promise<WorkReportRow> {
  const [row] = await tx
    .select()
    .from(workReportsTable)
    .where(and(eq(workReportsTable.id, id), isNull(workReportsTable.deletedAt)))
    .for("update");
  if (!row) throw createError("Work report not found", 404);
  return row;
}

async function logAuditEvent(tx: Tx, {
  reportId,
  actorId,
  actorName,
  actorRole,
  action,
  fieldsChanged = [],
  managerComments = null,
}: {
  reportId: string;
  actorId: string;
  actorName?: string | null;
  actorRole?: string | null;
  action: string;
  fieldsChanged?: Array<{ field: string; oldValue: any; newValue: any }>;
  managerComments?: string | null;
}) {
  await tx.insert(workReportAuditLogsTable).values({
    id: crypto.randomUUID(),
    reportId,
    actorId,
    actorName: actorName || "Unknown user",
    actorRole: actorRole || "User",
    action,
    fieldsChanged,
    managerComments,
  });
}

async function saveReportVersion(tx: Tx, {
  reportId,
  versionNumber,
  statusAtVersion,
  snapshot,
  submittedBy,
  submittedByName,
  changeSummary,
}: {
  reportId: string;
  versionNumber: number;
  statusAtVersion: string;
  snapshot: any;
  submittedBy: string;
  submittedByName?: string | null;
  changeSummary?: string | null;
}) {
  await tx.insert(workReportVersionsTable).values({
    id: crypto.randomUUID(),
    reportId,
    versionNumber,
    statusAtVersion,
    snapshot,
    submittedBy,
    submittedByName: submittedByName || "Employee",
    changeSummary: changeSummary || `Version ${versionNumber} - ${statusAtVersion}`,
  });
}

interface Notice {
  userId: string;
  senderId?: string | null;
  title: string;
  message: string;
  reportId: string;
}

/** One bulk insert for any number of recipients. Best effort: a failure is logged, never fails the action. */
async function sendNotices(notices: Notice[]): Promise<void> {
  if (notices.length === 0) return;
  try {
    await db.insert(notificationsTable).values(
      notices.map((n) => ({
        id: crypto.randomUUID(),
        userId: n.userId,
        senderId: n.senderId || null,
        type: "SYSTEM",
        priority: "HIGH",
        title: n.title,
        message: n.message,
        action: "VIEW_WORK_REPORT",
        actionUrl: `/employee/dashboard?reportId=${n.reportId}`,
        referenceId: n.reportId,
        referenceType: "WORK_REPORT",
      })),
    );
  } catch (err) {
    logger.warn({ err, count: notices.length }, "work report notifications were not delivered");
  }
}

/** Notifies every active manager/admin (except the sender) with a single insert. */
async function notifyManagers(args: { senderId?: string | null; title: string; message: string; reportId: string }) {
  try {
    const recipients = await db
      .select({
        id: usersTable.id,
        role: usersTable.role,
        systemRole: usersTable.systemRole,
        allowedModules: usersTable.allowedModules,
        isDelegatedAdmin: usersTable.isDelegatedAdmin,
      })
      .from(usersTable)
      .where(sql`${usersTable.isActive} is not false`);
    const managers = recipients.filter((r) => r.id !== args.senderId && isManagerOrAdmin(r));
    await sendNotices(managers.map((m) => ({ ...args, userId: m.id })));
  } catch (err) {
    logger.warn({ err, reportId: args.reportId }, "could not resolve work report notification recipients");
  }
}

/** The status a report had before it was archived (recorded on the ARCHIVED audit row). */
async function statusBeforeArchive(tx: Tx, report: WorkReportRow): Promise<ReportStatus> {
  const [last] = await tx
    .select({ fieldsChanged: workReportAuditLogsTable.fieldsChanged })
    .from(workReportAuditLogsTable)
    .where(and(eq(workReportAuditLogsTable.reportId, report.id), eq(workReportAuditLogsTable.action, "ARCHIVED")))
    .orderBy(desc(workReportAuditLogsTable.createdAt))
    .limit(1);
  const changes = Array.isArray(last?.fieldsChanged) ? (last!.fieldsChanged as any[]) : [];
  const recorded = changes.find((c) => c?.field === "status")?.oldValue;
  if (typeof recorded === "string" && recorded !== STATUS.ARCHIVED && recorded in REPORT_TRANSITIONS) {
    return recorded as ReportStatus;
  }
  // Archived before the previous status was recorded: never fall back to an editable status for a report
  // that was ever submitted, or the edit lock could be bypassed.
  if (report.approvedAt) return STATUS.APPROVED;
  if (report.submittedAt) return STATUS.SUBMITTED;
  return STATUS.DRAFT;
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function readDateParam(value: unknown, name: string, fallback: string): string {
  if (value === undefined || value === null || value === "") return fallback;
  if (typeof value !== "string" || !DATE_RE.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) {
    throw createError(`${name} must be a date in YYYY-MM-DD format`, 400, "INVALID_DATE", name);
  }
  return value;
}

/**
 * GET /api/work-reports/auto-fill?startDate=YYYY-MM-DD&endDate=YYYY-MM-DD
 * Aggregates the logged-in user's tasks and logged time for the window. Only real data: nothing is invented.
 */
router.get(
  "/auto-fill",
  asyncHandler(async (req: any, res) => {
    const user = req.user;
    const endDate = readDateParam(req.query.endDate, "endDate", todayIST());
    const startDate = readDateParam(req.query.startDate, "startDate", addDays(endDate, -7));
    if (startDate > endDate) {
      throw createError("startDate must not be after endDate", 400, "INVALID_DATE_RANGE", "startDate");
    }
    const from = startOfDayIST(startDate);
    const to = startOfDayIST(addDays(endDate, 1)); // exclusive

    // ?reportId= fills that report from its OWNER's tasks and time, not the signed-in manager's.
    let ownerId: string = user.id;
    const reportId = typeof req.query.reportId === "string" ? req.query.reportId : "";
    if (reportId) {
      const [report] = await db
        .select({ userId: workReportsTable.userId })
        .from(workReportsTable)
        .where(and(eq(workReportsTable.id, reportId), isNull(workReportsTable.deletedAt)));
      if (!report) throw createError("Work report not found", 404);
      assertOwnerOrReviewer(req, report);
      ownerId = report.userId;
    }

    const notDone = sql`coalesce(${tasksTable.status}, '') not in ('DONE', 'COMPLETED')`;
    const tasks = await db
      .select({
        id: tasksTable.id,
        title: tasksTable.title,
        status: tasksTable.status,
        priority: tasksTable.priority,
        projectId: tasksTable.projectId,
        projectName: projectsTable.name,
        clientName: clientsTable.companyName,
      })
      .from(tasksTable)
      .leftJoin(projectsTable, eq(tasksTable.projectId, projectsTable.id))
      .leftJoin(clientsTable, eq(projectsTable.clientId, clientsTable.id))
      .where(
        and(
          isNull(tasksTable.deletedAt),
          or(isNull(projectsTable.id), isNull(projectsTable.deletedAt)),
          or(isNull(clientsTable.id), isNull(clientsTable.deletedAt)),
          or(
            eq(tasksTable.assigneeId, ownerId),
            sql`${tasksTable.coAssignees} @> ${JSON.stringify([ownerId])}::jsonb`,
          ),
          or(
            and(gte(tasksTable.updatedAt, from), lt(tasksTable.updatedAt, to)),
            and(gte(tasksTable.dueDate, from), lt(tasksTable.dueDate, to)),
            notDone,
          ),
        ),
      )
      .limit(1000);

    const timeWhere = and(
      eq(timeEntriesTable.userId, ownerId),
      isNull(timeEntriesTable.deletedAt),
      gte(timeEntriesTable.startedAt, from),
      lt(timeEntriesTable.startedAt, to),
    );
    const minutesByProject = await db
      .select({
        projectId: timeEntriesTable.projectId,
        minutes: sql<number>`coalesce(sum(${timeEntriesTable.durationMin}), 0)::int`,
      })
      .from(timeEntriesTable)
      .where(timeWhere)
      .groupBy(timeEntriesTable.projectId);
    const recentNotes = await db
      .select({ note: timeEntriesTable.note, durationMin: timeEntriesTable.durationMin })
      .from(timeEntriesTable)
      .where(and(timeWhere, isNotNull(timeEntriesTable.note)))
      .orderBy(desc(timeEntriesTable.startedAt))
      .limit(8);

    const totalMinutes = minutesByProject.reduce((acc, r) => acc + (Number(r.minutes) || 0), 0);
    const totalHours = Number((totalMinutes / 60).toFixed(1));
    const isDone = (s: string | null) => s === "DONE" || s === "COMPLETED";
    const completedTasks = tasks.filter((t) => isDone(t.status));
    const activeTasks = tasks.filter((t) => !isDone(t.status));

    const completedBullets = completedTasks.map((t) => `• ${t.title || "Task"}`).join("\n");
    const inProgressBullets = activeTasks
      .map((t) => `• ${t.title || "Task"}${t.priority ? ` [Priority: ${t.priority}]` : ""}`)
      .join("\n");
    const timeNotes = recentNotes
      .map((te) => `• ${te.note}${te.durationMin ? ` - ${Number((te.durationMin / 60).toFixed(1))}h` : ""}`)
      .join("\n");

    const tasksSummary = [
      completedTasks.length > 0 ? `Completed (${completedTasks.length}):\n${completedBullets}` : "",
      activeTasks.length > 0 ? `In progress (${activeTasks.length}):\n${inProgressBullets}` : "",
      timeNotes ? `Time logged (${totalHours.toFixed(1)} hrs):\n${timeNotes}` : "",
    ].filter(Boolean).join("\n\n");

    // Per-project breakdown (additive field): real task counts and real logged hours.
    const hoursByProject = new Map<string | null, number>(
      minutesByProject.map((r) => [r.projectId, Number(((Number(r.minutes) || 0) / 60).toFixed(1))]),
    );
    const groups = new Map<string, { projectId: string | null; projectName: string | null; clientName: string | null; completedTasks: number; activeTasks: number }>();
    for (const t of tasks) {
      const key = t.projectId || "none";
      const g = groups.get(key) ?? { projectId: t.projectId, projectName: t.projectName, clientName: t.clientName, completedTasks: 0, activeTasks: 0 };
      if (isDone(t.status)) g.completedTasks += 1; else g.activeTasks += 1;
      groups.set(key, g);
    }
    const projects = [...groups.values()].map((g) => ({ ...g, hours: hoursByProject.get(g.projectId) ?? 0 }));

    return res.json({
      startDate,
      endDate,
      totalHours,
      tasksCompletedCount: completedTasks.length,
      tasksActiveCount: activeTasks.length,
      tasksCompleted: tasksSummary,
      tasksPlanned: inProgressBullets,
      projects,
    });
  })
);

/**
 * GET /api/work-reports
 * Fetch reports accessible to the current user. Default cap 200 rows, `?limit=&offset=` (max 500),
 * `X-Total-Count` always set.
 */
router.get(
  "/",
  asyncHandler(async (req: any, res) => {
    const user = req.user;
    const isManager = isManagerOrAdmin(user);
    const page = parsePagination(req, { defaultLimit: 200, maxLimit: MAX_PAGE_SIZE });
    const notDeleted = isNull(workReportsTable.deletedAt);
    const scope = isManager ? notDeleted : and(notDeleted, eq(workReportsTable.userId, user.id));

    const [{ total }] = await db
      .select({ total: sql<number>`count(*)::int` })
      .from(workReportsTable)
      .where(scope);

    const rows = await db
      .select({
        report: workReportsTable,
        userName: usersTable.name,
        userEmail: usersTable.email,
      })
      .from(workReportsTable)
      .leftJoin(usersTable, eq(workReportsTable.userId, usersTable.id))
      .where(scope)
      .orderBy(desc(workReportsTable.updatedAt), desc(workReportsTable.id))
      .limit(page.limit)
      .offset(page.offset);

    const reports = rows.map((r) => ({
      ...r.report,
      employeeName: r.report.employeeName || r.userName || "Employee",
      userEmail: r.userEmail,
    }));

    setTotalCount(res, Number(total) || 0);
    return res.json(reports);
  })
);

/**
 * GET /api/work-reports/:id
 * Get single report with versions, audit logs, and reopen requests.
 */
router.get(
  "/:id",
  asyncHandler(async (req: any, res) => {
    const { id } = req.params;
    const user = req.user;

    const [report] = await db
      .select({
        report: workReportsTable,
        userName: usersTable.name,
        userEmail: usersTable.email,
      })
      .from(workReportsTable)
      .leftJoin(usersTable, eq(workReportsTable.userId, usersTable.id))
      .where(and(eq(workReportsTable.id, id), isNull(workReportsTable.deletedAt)));

    if (!report) {
      throw createError("Work report not found", 404);
    }

    const isManager = isManagerOrAdmin(user);
    if (!isManager && report.report.userId !== user.id) {
      throw createError("You do not have permission to view this report.", 403);
    }

    const versions = await db
      .select()
      .from(workReportVersionsTable)
      .where(eq(workReportVersionsTable.reportId, id))
      .orderBy(desc(workReportVersionsTable.versionNumber));

    const auditLogs = await db
      .select()
      .from(workReportAuditLogsTable)
      .where(eq(workReportAuditLogsTable.reportId, id))
      .orderBy(desc(workReportAuditLogsTable.createdAt));

    const reopenRequests = await db
      .select()
      .from(workReportReopenRequestsTable)
      .where(eq(workReportReopenRequestsTable.reportId, id))
      .orderBy(desc(workReportReopenRequestsTable.createdAt));

    return res.json({
      ...report.report,
      employeeName: report.report.employeeName || report.userName || "Employee",
      userEmail: report.userEmail,
      versions,
      auditLogs,
      reopenRequests,
    });
  })
);

/**
 * POST /api/work-reports
 * Create a new draft report.
 */
router.post(
  "/",
  validateBody(CreateWorkReportBody),
  asyncHandler(async (req: any, res) => {
    const user = req.user;
    const body = req.body || {};

    const newReportId = crypto.randomUUID();
    const title = body.title || `Work Report - ${new Date().toLocaleDateString("en-US", { month: "long", year: "numeric" })}`;
    const today = todayIST();

    const newReport = await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(workReportsTable)
        .values({
          id: newReportId,
          userId: user.id,
          employeeName: user.name || body.employeeName || "Employee",
          employeeDesignation: body.employeeDesignation || user.role || "Team Member",
          title,
          period: body.period || "Monthly",
          startDate: body.startDate || today,
          endDate: body.endDate || today,
          status: STATUS.DRAFT,
          clientHandled: body.clientHandled || "",
          projects: body.projects || [],
          selfAssessment: body.selfAssessment || "",
          summary: body.summary || "",
          currentVersion: 1,
          createdBy: user.id,
          updatedBy: user.id,
        })
        .returning();

      await logAuditEvent(tx, {
        reportId: newReportId,
        actorId: user.id,
        actorName: user.name,
        actorRole: user.role || "Employee",
        action: "CREATED_DRAFT",
      });
      return created;
    });

    return res.status(201).json(newReport);
  })
);

/**
 * PUT /api/work-reports/:id
 * Edit a report. Owners (managers included) only in Draft or Needs Changes; reviewers (reports.approve) may
 * correct other people's reports. Nobody edits an Approved or Archived report: it is reopened first.
 */
router.put(
  "/:id",
  validateBody(UpdateWorkReportBody),
  asyncHandler(async (req: any, res) => {
    const { id } = req.params;
    const user = req.user;
    const body = req.body || {};

    const updated = await db.transaction(async (tx) => {
      const existing = await lockReport(tx, id);

      // Security Permission Enforcement (on the freshly locked row)
      assertOwnerOrReviewer(req, existing);
      const isOwner = existing.userId === user.id;
      const isManager = !isOwner;
      if (isOwner && ![STATUS.DRAFT, STATUS.NEEDS_CHANGES].includes(existing.status as never)) {
        throw createError(
          `You cannot edit your report in ${existing.status} status. Only Draft and Needs Changes reports are editable.`,
          403
        );
      }
      if (existing.status === STATUS.APPROVED || existing.status === STATUS.ARCHIVED) {
        throw createError(`An ${existing.status} report cannot be edited. Reopen it first.`, 409, "REPORT_LOCKED");
      }

      // Compute changed fields for Audit Logging
      const fieldsChanged: Array<{ field: string; oldValue: any; newValue: any }> = [];
      const watchFields: Array<keyof typeof existing> = [
        "title",
        "period",
        "startDate",
        "endDate",
        "clientHandled",
        "selfAssessment",
        "summary",
        "projects",
      ];

      for (const f of watchFields) {
        if (body[f] !== undefined) {
          const oldVal = existing[f];
          const newVal = body[f];
          if (JSON.stringify(oldVal) !== JSON.stringify(newVal)) {
            fieldsChanged.push({ field: String(f), oldValue: oldVal, newValue: newVal });
          }
        }
      }

      const updatePayload: any = {
        updatedAt: new Date(),
        updatedBy: user.id,
      };

      if (body.title !== undefined) updatePayload.title = body.title;
      if (body.period !== undefined) updatePayload.period = body.period;
      if (body.startDate !== undefined) updatePayload.startDate = body.startDate;
      if (body.endDate !== undefined) updatePayload.endDate = body.endDate;
      if (body.clientHandled !== undefined) updatePayload.clientHandled = body.clientHandled;
      if (body.projects !== undefined) updatePayload.projects = body.projects;
      if (body.selfAssessment !== undefined) updatePayload.selfAssessment = body.selfAssessment;
      if (body.summary !== undefined) updatePayload.summary = body.summary;
      if (body.employeeName !== undefined) updatePayload.employeeName = body.employeeName;
      if (body.employeeDesignation !== undefined) updatePayload.employeeDesignation = body.employeeDesignation;

      // Manager corrections override
      if (isManager && body.managerFeedback !== undefined) {
        updatePayload.managerFeedback = body.managerFeedback;
      }
      if (isManager && body.managerCommentSections !== undefined) {
        updatePayload.managerCommentSections = body.managerCommentSections;
      }

      const [row] = await tx
        .update(workReportsTable)
        .set(updatePayload)
        .where(eq(workReportsTable.id, id))
        .returning();

      await logAuditEvent(tx, {
        reportId: id,
        actorId: user.id,
        actorName: user.name,
        actorRole: user.role || (isManager ? "Manager" : "Employee"),
        action: isManager ? "MANAGER_EDIT" : "UPDATED_DRAFT",
        fieldsChanged,
      });
      return row;
    });

    return res.json(updated);
  })
);

/**
 * POST /api/work-reports/:id/submit
 * Submit (Draft) or Resubmit (Needs Changes) a report.
 */
router.post(
  "/:id/submit",
  asyncHandler(async (req: any, res) => {
    const { id } = req.params;
    const user = req.user;

    const { updated, isResubmission } = await db.transaction(async (tx) => {
      const existing = await lockReport(tx, id);

      assertOwnerOrReviewer(req, existing);

      const isResubmission = existing.status === STATUS.NEEDS_CHANGES || existing.currentVersion > 1;
      const newStatus = isResubmission ? STATUS.RESUBMITTED : STATUS.SUBMITTED;
      applyTransition("submit", existing.status, newStatus);
      const nextVersion = existing.currentVersion + (existing.status !== STATUS.DRAFT ? 1 : 0);

      const [row] = await tx
        .update(workReportsTable)
        .set({
          status: newStatus,
          currentVersion: nextVersion,
          submittedAt: new Date(),
          reopenRequested: false,
          reopenStatus: "None",
          updatedAt: new Date(),
          updatedBy: user.id,
        })
        .where(eq(workReportsTable.id, id))
        .returning();

      await saveReportVersion(tx, {
        reportId: id,
        versionNumber: nextVersion,
        statusAtVersion: newStatus,
        snapshot: row,
        submittedBy: user.id,
        submittedByName: user.name || row.employeeName,
        changeSummary: isResubmission
          ? `Resubmitted Version ${nextVersion} by ${user.name}`
          : `Initial Submission Version ${nextVersion} by ${user.name}`,
      });

      await logAuditEvent(tx, {
        reportId: id,
        actorId: user.id,
        actorName: user.name,
        actorRole: user.role || "Employee",
        action: isResubmission ? "RESUBMITTED" : "SUBMITTED",
      });
      return { updated: row, isResubmission };
    });

    const empName = updated.employeeName || user.name || "An employee";
    await notifyManagers({
      senderId: user.id,
      title: isResubmission ? "Report Resubmitted" : "New Work Report Submitted",
      message: isResubmission
        ? `${empName} resubmitted Monthly Report.`
        : `${empName} submitted Monthly Report for review.`,
      reportId: id,
    });

    return res.json(updated);
  })
);

/**
 * POST /api/work-reports/:id/review-status (Manager endpoint)
 * Mark a Submitted / Resubmitted report as Under Review.
 */
router.post(
  "/:id/review-status",
  requirePermission("reports.approve"),
  asyncHandler(async (req: any, res) => {
    const { id } = req.params;
    const user = req.user;

    if (!isManagerOrAdmin(user)) {
      throw createError("Only Managers or Admins can mark a report under review.", 403);
    }

    const updated = await db.transaction(async (tx) => {
      const existing = await lockReport(tx, id);
      assertReportAccess(existing, user);
      applyTransition("review-status", existing.status, STATUS.UNDER_REVIEW);

      const [row] = await tx
        .update(workReportsTable)
        .set({
          status: STATUS.UNDER_REVIEW,
          reviewedAt: new Date(),
          updatedAt: new Date(),
          updatedBy: user.id,
        })
        .where(eq(workReportsTable.id, id))
        .returning();

      await logAuditEvent(tx, {
        reportId: id,
        actorId: user.id,
        actorName: user.name,
        actorRole: user.role || "Manager",
        action: "UNDER_REVIEW",
      });
      return row;
    });

    return res.json(updated);
  })
);

/**
 * POST /api/work-reports/:id/request-changes (Manager endpoint)
 * Request modifications on a Submitted / Resubmitted / Under Review report.
 */
router.post(
  "/:id/request-changes",
  requirePermission("reports.approve"),
  validateBody(RequestWorkReportChangesBody),
  asyncHandler(async (req: any, res) => {
    const { id } = req.params;
    const user = req.user;
    const { managerFeedback, managerCommentSections, projectComments } = req.body || {};

    if (!isManagerOrAdmin(user)) {
      throw createError("Only Managers or Admins can request changes.", 403);
    }

    const { updated, ownerId } = await db.transaction(async (tx) => {
      const existing = await lockReport(tx, id);
      assertReportAccess(existing, user);
      assertNotOwnReport(existing, user, "request changes on");
      applyTransition("request-changes", existing.status, STATUS.NEEDS_CHANGES);

      // Attach project specific comments if provided
      let updatedProjects = existing.projects || [];
      if (projectComments && Array.isArray(projectComments) && Array.isArray(updatedProjects)) {
        updatedProjects = (updatedProjects as any[]).map((p: any) => {
          const pComm = projectComments.find((pc: any) => pc.projectId === p.id || pc.projectName === p.projectName);
          if (pComm) {
            return { ...p, managerComment: pComm.comment };
          }
          return p;
        });
      }

      const [row] = await tx
        .update(workReportsTable)
        .set({
          status: STATUS.NEEDS_CHANGES,
          managerFeedback: managerFeedback || "Modifications requested by manager.",
          managerCommentSections: managerCommentSections || {},
          projects: updatedProjects,
          reviewedAt: new Date(),
          updatedAt: new Date(),
          updatedBy: user.id,
        })
        .where(eq(workReportsTable.id, id))
        .returning();

      await logAuditEvent(tx, {
        reportId: id,
        actorId: user.id,
        actorName: user.name,
        actorRole: user.role || "Manager",
        action: "REQUESTED_CHANGES",
        managerComments: managerFeedback || "Manager requested changes.",
      });
      return { updated: row, ownerId: existing.userId };
    });

    await sendNotices([{
      userId: ownerId,
      senderId: user.id,
      title: "Work Report Needs Changes",
      message: "Your report requires changes. Click to view manager comments.",
      reportId: id,
    }]);

    return res.json(updated);
  })
);

/**
 * POST /api/work-reports/:id/approve (Manager endpoint)
 * Approve a Submitted / Resubmitted / Under Review report. Never your own.
 */
router.post(
  "/:id/approve",
  requirePermission("reports.approve"),
  asyncHandler(async (req: any, res) => {
    const { id } = req.params;
    const user = req.user;

    if (!isManagerOrAdmin(user)) {
      throw createError("Only Managers or Admins can approve reports.", 403);
    }

    const { updated, ownerId } = await db.transaction(async (tx) => {
      const existing = await lockReport(tx, id);
      assertReportAccess(existing, user);
      assertNotOwnReport(existing, user, "approve");
      applyTransition("approve", existing.status, STATUS.APPROVED);

      const [row] = await tx
        .update(workReportsTable)
        .set({
          status: STATUS.APPROVED,
          approvedAt: new Date(),
          reopenRequested: false,
          reopenStatus: "None",
          updatedAt: new Date(),
          updatedBy: user.id,
        })
        .where(eq(workReportsTable.id, id))
        .returning();

      await logAuditEvent(tx, {
        reportId: id,
        actorId: user.id,
        actorName: user.name,
        actorRole: user.role || "Manager",
        action: "APPROVED",
      });
      return { updated: row, ownerId: existing.userId };
    });

    await sendNotices([{
      userId: ownerId,
      senderId: user.id,
      title: "Work Report Approved",
      message: "Your report has been approved.",
      reportId: id,
    }]);

    return res.json(updated);
  })
);

/**
 * POST /api/work-reports/:id/request-reopen (Employee endpoint)
 * Request reopening an Approved report.
 */
router.post(
  "/:id/request-reopen",
  validateBody(RequestWorkReportReopenBody, "A valid reason for reopening the report is required."),
  asyncHandler(async (req: any, res) => {
    const { id } = req.params;
    const user = req.user;
    const { reason } = req.body || {};

    if (typeof reason !== "string" || !reason.trim()) {
      throw createError("A valid reason for reopening the report is required.", 400);
    }
    const cleanReason = reason.trim();

    const updated = await db.transaction(async (tx) => {
      const existing = await lockReport(tx, id);

      assertOwnerOrReviewer(req, existing);

      if (existing.status !== STATUS.APPROVED) {
        throw createError("Only Approved reports can be requested for reopening.", 400);
      }

      if (existing.reopenStatus === "Pending") {
        throw createError("A reopen request is already pending for this report.", 409, "REOPEN_ALREADY_PENDING");
      }

      await tx.insert(workReportReopenRequestsTable).values({
        id: crypto.randomUUID(),
        reportId: id,
        requestedBy: user.id,
        requestedByName: user.name || "Employee",
        reason: cleanReason,
        status: "Pending",
      });

      const [row] = await tx
        .update(workReportsTable)
        .set({
          reopenRequested: true,
          reopenReason: cleanReason,
          reopenStatus: "Pending",
          updatedAt: new Date(),
          updatedBy: user.id,
        })
        .where(eq(workReportsTable.id, id))
        .returning();

      await logAuditEvent(tx, {
        reportId: id,
        actorId: user.id,
        actorName: user.name,
        actorRole: user.role || "Employee",
        action: "REOPEN_REQUESTED",
        managerComments: `Reopen reason: ${cleanReason}`,
      });
      return row;
    });

    await notifyManagers({
      senderId: user.id,
      title: "Report Reopening Requested",
      message: `${user.name || "An employee"} requested report reopening. Reason: ${cleanReason}`,
      reportId: id,
    });

    return res.json(updated);
  })
);

/**
 * POST /api/work-reports/:id/review-reopen (Manager endpoint)
 * Approve or Reject a pending Reopen Request on an Approved report.
 */
router.post(
  "/:id/review-reopen",
  requirePermission("reports.approve"),
  validateBody(ReviewWorkReportReopenBody),
  asyncHandler(async (req: any, res) => {
    const { id } = req.params;
    const user = req.user;
    const { action, reviewComment } = req.body || {}; // action: 'approve' | 'reject'

    if (!isManagerOrAdmin(user)) {
      throw createError("Only Managers or Admins can review reopen requests.", 403);
    }
    const decision = assertOneOf(action, ["approve", "reject"] as const, "action");
    const isApprove = decision === "approve";
    const comment = typeof reviewComment === "string" ? reviewComment : "";

    const { updated, ownerId } = await db.transaction(async (tx) => {
      const existing = await lockReport(tx, id);
      assertReportAccess(existing, user);
      assertNotOwnReport(existing, user, "review a reopen request on");

      if (existing.status !== STATUS.APPROVED) {
        throw createError(
          `Only Approved reports have reopen requests (this report is "${existing.status}")`,
          409,
          "INVALID_TRANSITION",
          "status",
          { from: existing.status, action: "review-reopen" },
        );
      }
      const [pending] = await tx
        .select({ id: workReportReopenRequestsTable.id })
        .from(workReportReopenRequestsTable)
        .where(and(eq(workReportReopenRequestsTable.reportId, id), eq(workReportReopenRequestsTable.status, "Pending")))
        .limit(1);
      if (!pending) {
        throw createError("There is no pending reopen request for this report.", 409, "NO_PENDING_REOPEN");
      }
      if (isApprove) applyTransition("reopen-approve", existing.status, STATUS.NEEDS_CHANGES);

      const newStatus = isApprove ? STATUS.NEEDS_CHANGES : existing.status;
      const reopenStatus = isApprove ? "Approved" : "Rejected";

      await tx
        .update(workReportReopenRequestsTable)
        .set({
          status: reopenStatus,
          reviewedBy: user.id,
          reviewedByName: user.name || "Manager",
          reviewComment: comment || null,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(workReportReopenRequestsTable.reportId, id),
            eq(workReportReopenRequestsTable.status, "Pending")
          )
        );

      const [row] = await tx
        .update(workReportsTable)
        .set({
          status: newStatus,
          reopenRequested: false,
          reopenStatus,
          managerFeedback: isApprove
            ? `Report reopened by Manager. ${comment}`.trim()
            : existing.managerFeedback,
          updatedAt: new Date(),
          updatedBy: user.id,
        })
        .where(eq(workReportsTable.id, id))
        .returning();

      await logAuditEvent(tx, {
        reportId: id,
        actorId: user.id,
        actorName: user.name,
        actorRole: user.role || "Manager",
        action: isApprove ? "REOPEN_APPROVED" : "REOPEN_REJECTED",
        managerComments: comment || null,
      });
      return { updated: row, ownerId: existing.userId };
    });

    await sendNotices([{
      userId: ownerId,
      senderId: user.id,
      title: isApprove ? "Report Reopening Approved" : "Report Reopening Rejected",
      message: isApprove
        ? "Your request to reopen report was approved. You may now edit and resubmit."
        : `Your request to reopen report was rejected. Comment: ${comment || "No comment."}`,
      reportId: id,
    }]);

    return res.json(updated);
  })
);

/**
 * POST /api/work-reports/:id/archive
 * Archive an Approved report. The status it came from is recorded so restore can put it back exactly.
 */
router.post(
  "/:id/archive",
  asyncHandler(async (req: any, res) => {
    const { id } = req.params;
    const user = req.user;

    const updated = await db.transaction(async (tx) => {
      const existing = await lockReport(tx, id);
      assertOwnerOrReviewer(req, existing);
      applyTransition("archive", existing.status, STATUS.ARCHIVED);

      const [row] = await tx
        .update(workReportsTable)
        .set({
          status: STATUS.ARCHIVED,
          updatedAt: new Date(),
          updatedBy: user.id,
        })
        .where(eq(workReportsTable.id, id))
        .returning();

      await logAuditEvent(tx, {
        reportId: id,
        actorId: user.id,
        actorName: user.name,
        actorRole: user.role || "Employee",
        action: "ARCHIVED",
        fieldsChanged: [{ field: "status", oldValue: existing.status, newValue: STATUS.ARCHIVED }],
      });
      return row;
    });

    return res.json(updated);
  })
);

/**
 * POST /api/work-reports/:id/restore
 * Restore an Archived report to the status it had before (never to an editable one it did not have).
 */
router.post(
  "/:id/restore",
  asyncHandler(async (req: any, res) => {
    const { id } = req.params;
    const user = req.user;

    const updated = await db.transaction(async (tx) => {
      const existing = await lockReport(tx, id);
      assertOwnerOrReviewer(req, existing);

      const restoredStatus = await statusBeforeArchive(tx, existing);
      applyTransition("restore", existing.status, restoredStatus);

      const [row] = await tx
        .update(workReportsTable)
        .set({
          status: restoredStatus,
          updatedAt: new Date(),
          updatedBy: user.id,
        })
        .where(eq(workReportsTable.id, id))
        .returning();

      await logAuditEvent(tx, {
        reportId: id,
        actorId: user.id,
        actorName: user.name,
        actorRole: user.role || "Employee",
        action: "RESTORED",
        fieldsChanged: [{ field: "status", oldValue: STATUS.ARCHIVED, newValue: restoredStatus }],
      });
      return row;
    });

    return res.json(updated);
  })
);

/**
 * DELETE /api/work-reports/:id
 * Delete a report (reviewers: anyone else's; owners: their own Draft). Soft delete: `deleted_at`/`deleted_by` are set,
 * the report disappears from every list and lookup, and its versions and audit rows are kept. An
 * `audit_logs` row with the full report is written in the same transaction.
 */
router.delete(
  "/:id",
  asyncHandler(async (req: any, res) => {
    const { id } = req.params;
    const user = req.user;

    await db.transaction(async (tx) => {
      const existing = await lockReport(tx, id);
      assertOwnerOrReviewer(req, existing);
      if (existing.userId === user.id && existing.status !== STATUS.DRAFT) {
        throw createError("Only your own Draft reports can be deleted.", 400);
      }

      await tx.insert(auditLogsTable).values({
        id: crypto.randomUUID(),
        adminUserId: user.id,
        adminUserName: user.name,
        targetUserId: existing.userId,
        action: "WORK_REPORT_DELETED",
        reason: `Work report "${existing.title}" (${existing.status}) deleted`,
        details: JSON.stringify(existing),
      });
      await tx
        .update(workReportsTable)
        .set({ deletedAt: new Date(), deletedBy: user.id })
        .where(eq(workReportsTable.id, id));
      await logAuditEvent(tx, {
        reportId: id,
        actorId: user.id,
        actorName: user.name,
        actorRole: user.role || "Employee",
        action: "DELETED",
        fieldsChanged: [{ field: "deletedAt", oldValue: null, newValue: "now" }],
      });
    });

    return res.json({ message: "Work report deleted successfully." });
  })
);

/**
 * GET /api/work-reports/:id/pdf
 * Render printable PDF HTML view with the company letterhead from Settings > Company.
 */
router.get(
  "/:id/pdf",
  asyncHandler(async (req: any, res) => {
    const { id } = req.params;
    const user = req.user;

    const [report] = await db
      .select({
        report: workReportsTable,
        userName: usersTable.name,
        userEmail: usersTable.email,
      })
      .from(workReportsTable)
      .leftJoin(usersTable, eq(workReportsTable.userId, usersTable.id))
      .where(and(eq(workReportsTable.id, id), isNull(workReportsTable.deletedAt)));

    if (!report) {
      return res.status(404).send("Work report not found");
    }

    assertReportAccess(report.report, user);

    const r = report.report;
    const projects = Array.isArray(r.projects) ? (r.projects as any[]) : [];
    const empName = r.employeeName || report.userName || "Employee";
    const empEmail = report.userEmail || "N/A";

    const attendanceRows =
      r.userId && r.startDate && r.endDate
        ? await db
            .select({ status: attendanceTable.status })
            .from(attendanceTable)
            .where(and(eq(attendanceTable.userId, r.userId), gte(attendanceTable.date, String(r.startDate)), sql`${attendanceTable.date} <= ${String(r.endDate)}`))
        : [];
    const attendanceSummary = summarizeAttendance(attendanceRows);

    const totalHours = projects.reduce((acc: number, p: any) => acc + (Number(p.hoursSpent) || 0), 0);
    const completedProjects = projects.filter((p: any) => p.status === "Completed" || Number(p.completionPercentage) === 100);
    const pendingProjects = projects.filter((p: any) => p.status !== "Completed" && Number(p.completionPercentage) < 100);
    const completedCount = completedProjects.length;
    const pendingCount = pendingProjects.length;
    const completionRate = projects.length > 0 ? Math.round(projects.reduce((acc: number, p: any) => acc + (Number(p.completionPercentage) || 0), 0) / projects.length) : 0;
    const uniqueClients = Array.from(new Set(projects.map((p: any) => p.clientName).filter(Boolean)));
    const clientsListStr = uniqueClients.length > 0 ? uniqueClients.join(", ") : (r.clientHandled || "N/A");
    const clientCount = uniqueClients.length > 0 ? uniqueClients.length : (r.clientHandled && r.clientHandled !== "N/A" ? r.clientHandled.split(',').filter(Boolean).length : 0);

    function esc(str: any): string {
      return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    }

    // Letterhead comes from Settings > Company (no hard-coded issuer); empty fields are simply left out.
    const company = await getCompanySettings();
    const brandName = company.legalName || "Company name not set (Settings > Company)";
    const logoUrl = safeHttpUrl(company.logoUrl);
    const addressLine = [company.address, company.city, company.state, company.pincode].filter(Boolean).join(", ");
    const contactLine = [company.phone, company.email].filter(Boolean).join(" | ");
    const footerLine = [company.legalName, company.email, company.website, company.phone].filter(Boolean).join(" | ");

    const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>${esc(empName)}_Work_Report_${esc((r.period || 'Period').replace(/\s+/g, '_'))}</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body {
      font-family: 'Segoe UI', system-ui, -apple-system, BlinkMacSystemFont, Roboto, sans-serif;
      font-size: 12px;
      color: #1f2937;
      background: #f3f4f6;
      -webkit-print-color-adjust: exact !important;
      print-color-adjust: exact !important;
    }

    @page {
      size: A4 portrait;
      margin: 0;
    }

    @media print {
      html, body {
        background: #ffffff !important;
        margin: 0 !important;
        padding: 0 !important;
      }
      .page-container {
        box-shadow: none !important;
        margin: 0 !important;
        max-width: 100% !important;
        width: 100% !important;
        border-radius: 0 !important;
        min-height: 100vh !important;
      }
      .no-print {
        display: none !important;
      }
      thead.document-header-group {
        display: table-header-group !important;
      }
      tfoot.document-footer-group {
        display: table-footer-group !important;
      }
      tr {
        page-break-inside: avoid !important;
      }
    }

    .page-container {
      max-width: 820px;
      margin: 20px auto;
      background: #ffffff;
      box-shadow: 0 10px 25px -5px rgba(0,0,0,0.1), 0 8px 10px -6px rgba(0,0,0,0.05);
      position: relative;
      overflow: hidden;
      min-height: 1120px;
    }

    table.document-layout-table {
      width: 100%;
      border-collapse: collapse;
      border: none;
    }

    td.layout-cell {
      padding: 0;
      border: none;
    }

    .letterhead-header {
      padding: 24px 32px 14px 32px;
      background: #ffffff;
    }

    .header-content {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding-bottom: 14px;
      border-bottom: 2px solid #EDE9FE;
      box-shadow: 0 4px 6px -2px rgba(52, 81, 255, 0.12);
    }

    .brand-group {
      display: flex;
      align-items: center;
      gap: 12px;
    }

    .brand-title {
      font-size: 22px;
      font-weight: 900;
      color: #6D28D9;
      letter-spacing: -0.5px;
      line-height: 1;
    }

    .brand-subtitle {
      font-size: 10px;
      font-weight: 600;
      color: #374151;
      margin-top: 3px;
      letter-spacing: 0.2px;
      text-transform: uppercase;
    }

    .contact-details {
      text-align: right;
      font-size: 10px;
      font-weight: 700;
      color: #111827;
      line-height: 1.45;
      letter-spacing: 0.2px;
    }

    .document-body {
      padding: 20px 32px 28px 32px;
    }

    .letterhead-footer {
      width: 100%;
      background: #ffffff;
      padding: 12px 0 0 0;
    }

    .footer-bar {
      width: 100%;
      background: #6D28D9;
      padding: 10px 16px;
      text-align: center;
      color: #ffffff;
      font-size: 10px;
      font-weight: 700;
      letter-spacing: 0.8px;
      text-transform: uppercase;
    }

    .thank-you-note {
      text-align: center;
      font-size: 11px;
      color: #64748b;
      font-style: italic;
      margin-bottom: 10px;
    }

    .letterhead-watermark {
      position: fixed;
      top: 50%;
      left: 50%;
      transform: translate(-50%, -50%) rotate(-25deg);
      font-size: 78px;
      font-weight: 900;
      color: #6D28D9;
      opacity: 0.08;
      letter-spacing: 12px;
      z-index: 0;
      pointer-events: none;
      white-space: nowrap;
      text-transform: uppercase;
      user-select: none;
    }

    .items-table {
      width: 100%;
      border-collapse: collapse;
      margin-bottom: 18px;
      font-size: 11px;
      border: 1px solid #cbd5e1;
    }

    .items-table th {
      background-color: #6D28D9;
      color: #ffffff;
      padding: 9px 8px;
      font-size: 10px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.4px;
      border: 1px solid #2840d8;
    }

    .items-table td {
      padding: 8px;
      border: 1px solid #e2e8f0;
      vertical-align: middle;
    }

    .items-table tr:nth-child(even) {
      background-color: #f8fafc;
    }

    .section-box {
      background: #f8fafc;
      border-radius: 6px;
      border: 1px solid #e2e8f0;
      padding: 14px 18px;
      margin-bottom: 20px;
    }

    .section-box-title {
      font-size: 11px;
      font-weight: 800;
      text-transform: uppercase;
      letter-spacing: 0.5px;
      color: #6D28D9;
      margin-bottom: 8px;
    }

    .section-header {
      font-size: 12px;
      font-weight: 800;
      text-transform: uppercase;
      letter-spacing: 0.5px;
      color: #0f172a;
      border-bottom: 2px solid #6D28D9;
      padding-bottom: 4px;
      margin-top: 22px;
      margin-bottom: 12px;
    }

    .badge {
      display: inline-block;
      padding: 3px 9px;
      border-radius: 12px;
      font-size: 10px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.3px;
    }

    .badge-Approved { background: #dcfce7; color: #15803d; border: 1px solid #bbf7d0; }
    .badge-Submitted { background: #dbeafe; color: #1d4ed8; border: 1px solid #bfdbfe; }
    .badge-Draft { background: #f1f5f9; color: #475569; border: 1px solid #e2e8f0; }
    .badge-NeedsChanges { background: #fef3c7; color: #b45309; border: 1px solid #fde68a; }
    .badge-UnderReview { background: #f3e8ff; color: #7e22ce; border: 1px solid #e9d5ff; }
    .badge-Archived { background: #e2e8f0; color: #475569; border: 1px solid #cbd5e1; }

    .grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
    .grid-3 { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 12px; }
    .grid-4 { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; }

    .stat-card {
      background: #ffffff;
      border: 1px solid #e2e8f0;
      border-radius: 6px;
      padding: 10px 12px;
      text-align: center;
    }

    .stat-value {
      font-size: 16px;
      font-weight: 800;
      color: #6D28D9;
    }

    .stat-label {
      font-size: 9.5px;
      font-weight: 700;
      color: #64748b;
      text-transform: uppercase;
      margin-top: 2px;
    }

    .text-content {
      background: #ffffff;
      border: 1px solid #e2e8f0;
      border-radius: 6px;
      padding: 12px;
      font-size: 11.5px;
      line-height: 1.6;
      color: #334155;
      white-space: pre-wrap;
    }

    .signature-grid {
      display: flex;
      justify-content: space-between;
      margin-top: 32px;
      padding-top: 16px;
      border-top: 1px solid #e2e8f0;
    }

    .signature-box {
      width: 45%;
      text-align: center;
    }

    .signature-line {
      border-top: 1.5px solid #0f172a;
      margin-top: 40px;
      padding-top: 6px;
      font-weight: 700;
      font-size: 11px;
      color: #0f172a;
    }

    .signature-sub {
      font-size: 10px;
      color: #64748b;
      margin-top: 2px;
    }

    .toolbar {
      max-width: 820px;
      margin: 16px auto 0 auto;
      display: flex;
      justify-content: flex-end;
      gap: 12px;
    }

    .btn-print {
      background: #6D28D9;
      color: #ffffff;
      border: none;
      padding: 10px 18px;
      border-radius: 6px;
      font-weight: 700;
      font-size: 12px;
      cursor: pointer;
      box-shadow: 0 2px 4px rgba(52, 81, 255, 0.2);
    }
  </style>
</head>
<body>
  <div class="page-container">
    <div class="letterhead-watermark">${esc(brandName)}</div>

    <table class="document-layout-table">
      <thead class="document-header-group">
        <tr>
          <td class="layout-cell">
            <div class="letterhead-header">
              <div class="header-content">
                <div class="brand-group">
                  ${logoUrl ? `<img src="${esc(logoUrl)}" alt="${esc(brandName)}" style="height: 44px; width: 44px; object-fit: contain; display: block;" />` : ""}
                  <div>
                    <div class="brand-title">${esc(brandName)}</div>
                    <div class="brand-subtitle">Website | Social Media | Marketing</div>
                  </div>
                </div>
                <div class="contact-details">
                  ${addressLine ? `<div>${esc(addressLine)}</div>` : ""}
                  ${contactLine ? `<div>${esc(contactLine)}</div>` : ""}
                  ${company.website ? `<div>${esc(company.website)}</div>` : ""}
                </div>
              </div>
            </div>
          </td>
        </tr>
      </thead>

      <tfoot class="document-footer-group">
        <tr>
          <td class="layout-cell">
            <div class="letterhead-footer">
              <div class="thank-you-note">Official Employee Work Performance &amp; Activity Report</div>
              <div class="footer-bar">
                ${esc(footerLine)}
              </div>
            </div>
          </td>
        </tr>
      </tfoot>

      <tbody>
        <tr>
          <td class="layout-cell">
            <div class="document-body">
              <!-- Document Title & Main Meta Header -->
              <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:20px">
                <div>
                  <div style="font-size:24px;font-weight:900;color:#6D28D9;letter-spacing:1px;line-height:1">EMPLOYEE WORK REPORT</div>
                  <div style="font-size:14px;font-weight:700;color:#0f172a;margin-top:4px">${esc(r.title)}</div>
                  <div style="font-size:11.5px;color:#64748b;margin-top:3px">
                    Reporting Period: <strong style="color:#334155">${esc(r.period)}</strong> (${esc(r.startDate || "N/A")} to ${esc(r.endDate || "N/A")})
                  </div>
                </div>
                <div style="text-align:right">
                  <span class="badge badge-${r.status.replace(/\s+/g, '')}">${esc(r.status)}</span>
                  <div style="font-size:11px;font-family:monospace;color:#64748b;margin-top:6px">Report ID: #${esc(r.id.slice(0, 8).toUpperCase())}</div>
                  <div style="font-size:11px;color:#64748b;margin-top:2px">Version v${r.currentVersion}</div>
                </div>
              </div>

              <!-- 1. Employee Information -->
              <div class="section-box">
                <div class="section-box-title">Employee Information</div>
                <div class="grid-3" style="font-size:11.5px">
                  <div>
                    <span style="color:#64748b">Employee Name:</span>
                    <div style="font-weight:700;color:#0f172a;margin-top:2px">${esc(empName)}</div>
                  </div>
                  <div>
                    <span style="color:#64748b">Employee Email:</span>
                    <div style="font-weight:700;color:#0f172a;margin-top:2px">${esc(empEmail || "N/A")}</div>
                  </div>
                  <div>
                    <span style="color:#64748b">Designation:</span>
                    <div style="font-weight:700;color:#0f172a;margin-top:2px">${esc(r.employeeDesignation || "Team Member")}</div>
                  </div>
                  <div>
                    <span style="color:#64748b">Reporting Manager:</span>
                    <div style="font-weight:600;color:#334155;margin-top:2px">Not specified</div>
                  </div>
                  <div>
                    <span style="color:#64748b">Reporting Period:</span>
                    <div style="font-weight:600;color:#334155;margin-top:2px">${esc(r.period)}</div>
                  </div>
                  <div>
                    <span style="color:#64748b">Submission Date:</span>
                    <div style="font-weight:600;color:#334155;margin-top:2px">${r.submittedAt ? new Date(r.submittedAt).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : 'Not Submitted'}</div>
                  </div>
                </div>
              </div>

              <!-- 2. Client Summary -->
              <div class="section-box">
                <div class="section-box-title">Client Summary</div>
                <div class="grid-3" style="font-size:11.5px">
                  <div>
                    <span style="color:#64748b">Clients Handled This Month:</span>
                    <div style="font-weight:700;color:#0f172a;margin-top:2px">${esc(r.clientHandled || "N/A")}</div>
                  </div>
                  <div>
                    <span style="color:#64748b">Client Names:</span>
                    <div style="font-weight:600;color:#334155;margin-top:2px">${esc(clientsListStr)}</div>
                  </div>
                  <div>
                    <span style="color:#64748b">Number of Clients:</span>
                    <div style="font-weight:700;color:#6D28D9;margin-top:2px">${clientCount}</div>
                  </div>
                </div>
              </div>

              <!-- 3. Projects & Deliverables -->
              <div class="section-header">Projects &amp; Deliverables</div>
              <table class="items-table">
                <thead>
                  <tr>
                    <th style="width:28px;text-align:center">#</th>
                    <th style="text-align:left">Project</th>
                    <th style="text-align:left">Client</th>
                    <th style="text-align:left">Description / Deliverables</th>
                    <th style="text-align:right">Hours</th>
                    <th style="text-align:center">Completion %</th>
                    <th style="text-align:center">Status</th>
                    <th style="text-align:left">Remarks</th>
                  </tr>
                </thead>
                <tbody>
                  ${
                    projects.length > 0
                      ? projects.map((p: any, idx: number) => {
                          const pStatus = p.status || "In Progress";
                          const stBadgeClass = pStatus === "Completed" ? "badge-Approved" : (pStatus === "In Progress" ? "badge-Submitted" : "badge-Draft");
                          return `
                        <tr>
                          <td style="color:#64748b;text-align:center">${idx + 1}</td>
                          <td style="font-weight:700;color:#0f172a">${esc(p.projectName || "Unassigned")}</td>
                          <td style="color:#475569">${esc(p.clientName || "—")}</td>
                          <td style="color:#334155">${esc(p.taskDescription || "—")}</td>
                          <td style="text-align:right;font-weight:600">${Number(p.hoursSpent || 0)} hrs</td>
                          <td style="text-align:center;font-weight:700;color:#6D28D9">${Number(p.completionPercentage || 0)}%</td>
                          <td style="text-align:center"><span class="badge ${stBadgeClass}">${esc(pStatus)}</span></td>
                          <td style="color:#64748b;font-size:10.5px">${esc(p.managerComment || p.remarks || "—")}</td>
                        </tr>`;
                        }).join("")
                      : `<tr><td colspan="8" style="text-align:center;color:#64748b;font-style:italic">No projects or deliverables recorded.</td></tr>`
                  }
                </tbody>
              </table>

              <!-- 4. Attendance Summary -->
              <div class="section-box">
                <div class="section-box-title">Attendance Summary</div>
                <div class="grid-3" style="font-size:11.5px">
                  <div>
                    <span style="color:#64748b">Active Reporting Window:</span>
                    <div style="font-weight:600;color:#0f172a;margin-top:2px">${esc(r.startDate || "N/A")} to ${esc(r.endDate || "N/A")}</div>
                  </div>
                  <div>
                    <span style="color:#64748b">Logged Work Hours:</span>
                    <div style="font-weight:700;color:#6D28D9;margin-top:2px">${totalHours} Hours</div>
                  </div>
                  <div>
                    <span style="color:#64748b">Attendance Status:</span>
                    <div style="font-weight:600;color:#0f172a;margin-top:2px">${esc(attendanceSummary)}</div>
                  </div>
                </div>
              </div>

              <!-- 5. Performance Summary -->
              <div class="section-header">Performance Summary</div>
              <div class="grid-4" style="margin-bottom:20px">
                <div class="stat-card">
                  <div class="stat-value">${projects.length}</div>
                  <div class="stat-label">Total Projects</div>
                </div>
                <div class="stat-card">
                  <div class="stat-value" style="color:#059669">${completedCount}</div>
                  <div class="stat-label">Projects Completed</div>
                </div>
                <div class="stat-card">
                  <div class="stat-value" style="color:#d97706">${pendingCount}</div>
                  <div class="stat-label">Projects Pending</div>
                </div>
                <div class="stat-card">
                  <div class="stat-value">${completionRate}%</div>
                  <div class="stat-label">Completion Rate</div>
                </div>
              </div>

              <!-- 6. Self Assessment -->
              <div class="section-header">Self Assessment</div>
              <div class="text-content" style="margin-bottom:20px">
                ${esc(r.selfAssessment) || "<span style='color:#94a3b8;font-style:italic'>No self assessment notes provided for this period.</span>"}
              </div>

              <!-- 7. Manager Feedback (CONDITIONAL: Hidden if empty) -->
              ${
                r.managerFeedback && r.managerFeedback.trim() !== ""
                  ? `
              <div class="section-header">Manager Feedback</div>
              <div class="text-content" style="background:#eff6ff;border-color:#bfdbfe;color:#1e3a8a;margin-bottom:20px">
                <div style="font-weight:700;color:#1d4ed8;margin-bottom:4px">Manager Remarks:</div>
                ${esc(r.managerFeedback)}
              </div>
              `
                  : ""
              }

              <!-- 8. Approval Information -->
              <div class="section-box">
                <div class="section-box-title">Approval Information</div>
                <div class="grid-4" style="font-size:11px">
                  <div>
                    <span style="color:#64748b">Approved By:</span>
                    <div style="font-weight:700;color:#0f172a;margin-top:2px">${esc(r.status === 'Approved' ? `${company.legalName || 'Company'} Management` : 'N/A')}</div>
                  </div>
                  <div>
                    <span style="color:#64748b">Approval Date:</span>
                    <div style="font-weight:600;color:#334155;margin-top:2px">${r.approvedAt ? new Date(r.approvedAt).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : 'Pending Approval'}</div>
                  </div>
                  <div>
                    <span style="color:#64748b">Report Status:</span>
                    <div style="margin-top:2px"><span class="badge badge-${r.status.replace(/\s+/g, '')}">${esc(r.status)}</span></div>
                  </div>
                  <div>
                    <span style="color:#64748b">Manager Remarks:</span>
                    <div style="font-weight:600;color:#334155;margin-top:2px">${esc(r.managerFeedback || "None")}</div>
                  </div>
                </div>
              </div>

              <!-- 9. Signatures -->
              <div class="signature-grid">
                <div class="signature-box">
                  <div class="signature-line">${esc(empName)}</div>
                  <div style="font-weight:600;color:#334155;font-size:10.5px;margin-top:2px">Employee Signature</div>
                  <div class="signature-sub">${esc(r.employeeDesignation || "Team Member")}</div>
                  <div class="signature-sub">Date: ${r.submittedAt ? new Date(r.submittedAt).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '________________'}</div>
                </div>

                <div class="signature-box">
                  <div class="signature-line">${esc(company.legalName || "Company")} Management</div>
                  <div style="font-weight:600;color:#334155;font-size:10.5px;margin-top:2px">Manager Signature</div>
                  <div class="signature-sub">Authorised Signatory</div>
                  <div class="signature-sub">Date: ${r.approvedAt ? new Date(r.approvedAt).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : 'Pending Approval'}</div>
                </div>
              </div>

            </div>
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</body>
</html>`;

    return sendSandboxedHtml(res, html);
  })
);

export default router;
