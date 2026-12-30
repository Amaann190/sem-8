import { db } from "@workspace/db";
import {
  attendanceTable,
  tasksTable,
  taskEventsTable,
  projectsTable,
  clientsTable,
  usersTable,
  contentPostsTable,
  shootsTable,
  dailyOpsReportsTable,
  dailyOpsSettingsTable,
  leaveRequestsTable,
  holidaysTable,
  agencySettingsTable,
} from "@workspace/db/schema";
import { and, asc, desc, eq, gte, isNull, lte, sql } from "drizzle-orm";
import OpenAI from "openai";
import { logger } from "../lib/logger";
import { addDays, istDate } from "../lib/ist";

const DONE_STATUSES = new Set(["DONE", "COMPLETED"]);
const IN_PROGRESS_STATUSES = new Set(["IN_PROGRESS", "DOING", "ACTIVE"]);
const PENDING_STATUSES = new Set(["TODO", "PENDING", "BACKLOG", "OPEN"]);
const BLOCKED_STATUSES = new Set(["BLOCKED", "ON_HOLD"]);

/**
 * Compute UTC Date for a given YYYY-MM-DD and HH:mm in an IANA timezone.
 */
export function resolveZonedDateTime(dateStr: string, timeStr: string, timeZone: string): Date {
  const [y, m, d] = dateStr.split("-").map(Number);
  const [hh, mm] = timeStr.split(":").map(Number);
  // Start with UTC guess
  const utcGuess = new Date(Date.UTC(y, m - 1, d, hh, mm, 0, 0));
  // Format guess in target timezone to measure offset
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(utcGuess);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value || 0);
  const tzAsUtc = Date.UTC(
    get("year"),
    get("month") - 1,
    get("day"),
    get("hour") === 24 ? 0 : get("hour"),
    get("minute"),
    get("second")
  );
  const offsetMs = tzAsUtc - utcGuess.getTime();
  return new Date(utcGuess.getTime() - offsetMs);
}

export function getZonedDateString(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

export function getZonedTimeString(date: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const hh = parts.find((p) => p.type === "hour")?.value || "00";
  const mm = parts.find((p) => p.type === "minute")?.value || "00";
  return `${hh}:${mm}`;
}

export interface GenerateReportOptions {
  reportingDate?: string;
  cutoffTime?: string;
  timezone?: string;
  triggerType?: "SCHEDULED" | "MANUAL" | "CORRECTION";
  generatedBy?: string | null;
  correctionReason?: string | null;
  filters?: {
    employeeId?: string;
    department?: string;
    clientId?: string;
    projectId?: string;
  };
}

export async function calculateDailyOpsData(opts: GenerateReportOptions = {}) {
  const [[settings], [agency]] = await Promise.all([
    db.select().from(dailyOpsSettingsTable).where(eq(dailyOpsSettingsTable.id, "default")),
    db
      .select({ workingDays: agencySettingsTable.workingDays })
      .from(agencySettingsTable)
      .where(eq(agencySettingsTable.id, "default")),
  ]);

  const timezone = opts.timezone || settings?.timezone || "Asia/Kolkata";
  const cutoffTime = opts.cutoffTime || settings?.cutoffTime || "19:00";
  const reportingDate = opts.reportingDate || getZonedDateString(new Date(), timezone);

  const dayStartUtc = resolveZonedDateTime(reportingDate, "00:00", timezone);
  const cutoffUtc = resolveZonedDateTime(reportingDate, cutoffTime, timezone);
  // Due dates are calendar days: compare IST days, so work due on the reporting day is not overdue yet.
  const approachingLimitDay = addDays(reportingDate, 2);
  const isPastDue = (due: Date | string) => istDate(due) < reportingDate;
  const isDueSoon = (due: Date | string) => istDate(due) >= reportingDate && istDate(due) <= approachingLimitDay;

  // Only the columns the report uses, in two waves of five so one report never takes the whole pool.
  // Lists shown or cut below start with the oldest row (created_at, then id).
  const [allTasks, allProjects, allClients, allUsers, allPosts] = await Promise.all([
    db
      .select({
        id: tasksTable.id,
        title: tasksTable.title,
        status: tasksTable.status,
        approvalStatus: tasksTable.approvalStatus,
        projectId: tasksTable.projectId,
        assigneeId: tasksTable.assigneeId,
        dueDate: tasksTable.dueDate,
        // "tasks"."id" is written out: Drizzle drops the table name of a column in a select-list fragment, and a bare
        // "id" would mean task_events.id here.
        hasHistory: sql<boolean>`EXISTS (SELECT 1 FROM task_events te WHERE te.task_id = "tasks"."id" AND te.occurred_at <= ${cutoffUtc.toISOString()}::timestamptz)`,
      })
      .from(tasksTable)
      .where(isNull(tasksTable.deletedAt))
      .orderBy(asc(tasksTable.createdAt), asc(tasksTable.id)),
    db
      .select({
        id: projectsTable.id,
        name: projectsTable.name,
        status: projectsTable.status,
        clientId: projectsTable.clientId,
        dueDate: projectsTable.dueDate,
      })
      .from(projectsTable)
      .where(isNull(projectsTable.deletedAt))
      .orderBy(asc(projectsTable.createdAt), asc(projectsTable.id)),
    db
      .select({ id: clientsTable.id, companyName: clientsTable.companyName })
      .from(clientsTable)
      .where(isNull(clientsTable.deletedAt))
      .orderBy(asc(clientsTable.createdAt), asc(clientsTable.id)),
    db
      .select({
        id: usersTable.id,
        name: usersTable.name,
        role: usersTable.role,
        systemRole: usersTable.systemRole,
        department: usersTable.department,
        isActive: usersTable.isActive,
      })
      .from(usersTable)
      .orderBy(asc(usersTable.createdAt), asc(usersTable.id)),
    db
      .select({
        title: contentPostsTable.title,
        clientId: contentPostsTable.clientId,
        status: contentPostsTable.status,
        taskDueDate: contentPostsTable.taskDueDate,
        scheduledAt: contentPostsTable.scheduledAt,
        finalUploadStatus: contentPostsTable.finalUploadStatus,
        assetsLink: contentPostsTable.assetsLink,
        assigneeId: contentPostsTable.assigneeId,
        publisherId: contentPostsTable.publisherId,
      })
      .from(contentPostsTable)
      .orderBy(asc(contentPostsTable.createdAt), asc(contentPostsTable.id)),
  ]);
  const [dayAttendance, dayShoots, dayEvents, approvedLeaves, [holiday]] = await Promise.all([
    db
      .select({ userId: attendanceTable.userId, status: attendanceTable.status, workMode: attendanceTable.workMode })
      .from(attendanceTable)
      .where(eq(attendanceTable.date, reportingDate)),
    db
      .select({ status: shootsTable.status, crewAssignees: shootsTable.crewAssignees })
      .from(shootsTable)
      .where(eq(shootsTable.shootDate, reportingDate)),
    db
      .select({
        taskId: taskEventsTable.taskId,
        eventType: taskEventsTable.eventType,
        actorId: taskEventsTable.actorId,
        toStatus: taskEventsTable.toStatus,
        toAssigneeId: taskEventsTable.toAssigneeId,
        completedBy: taskEventsTable.completedBy,
        occurredAt: taskEventsTable.occurredAt,
      })
      .from(taskEventsTable)
      .where(and(gte(taskEventsTable.occurredAt, dayStartUtc), lte(taskEventsTable.occurredAt, cutoffUtc))),
    // Anyone with an approved leave covering the day is on leave, even before an ON_LEAVE attendance row exists.
    db
      .select({ userId: leaveRequestsTable.userId })
      .from(leaveRequestsTable)
      .where(
        and(
          eq(leaveRequestsTable.status, "APPROVED"),
          lte(leaveRequestsTable.startDate, reportingDate),
          gte(leaveRequestsTable.endDate, reportingDate),
        ),
      ),
    db.select({ name: holidaysTable.name }).from(holidaysTable).where(eq(holidaysTable.date, reportingDate)),
  ]);

  const clientMap = new Map(allClients.map((c) => [c.id, c]));
  const userMap = new Map(allUsers.map((u) => [u.id, u]));

  // Filter out archived/cancelled projects & inactive test records
  const archivedProjectIds = new Set(
    allProjects
      .filter((p) => ["ARCHIVED", "CANCELLED"].includes(String(p.status || "").toUpperCase()))
      .map((p) => p.id)
  );

  let excludedArchivedOrTest = 0;
  const isTestRecordTitle = (title?: string | null) => {
    const t = String(title || "").trim();
    return /^test\b/i.test(t) || /\btest[\s_-]*(post|task)\b/i.test(t);
  };
  const activeTasks = allTasks.filter((t) => {
    if (t.projectId && archivedProjectIds.has(t.projectId)) {
      excludedArchivedOrTest++;
      return false;
    }
    if (String(t.status || "").toUpperCase() === "ARCHIVED" || isTestRecordTitle(t.title)) {
      excludedArchivedOrTest++;
      return false;
    }
    return true;
  });
  const livePosts = allPosts.filter((p) => !isTestRecordTitle(p.title));

  const taskMap = new Map(activeTasks.map((t) => [t.id, t]));
  const tasksByAssignee = new Map<string, typeof activeTasks>();
  const tasksByProject = new Map<string, typeof activeTasks>();
  const addTo = (groups: Map<string, typeof activeTasks>, key: string | null, t: (typeof activeTasks)[0]) => {
    if (!key) return;
    const group = groups.get(key);
    if (group) group.push(t);
    else groups.set(key, [t]);
  };
  for (const t of activeTasks) {
    addTo(tasksByAssignee, t.assigneeId, t);
    addTo(tasksByProject, t.projectId, t);
  }

  // Group day events by taskId sorted chronologically, deduplicating identical events within 2s
  const eventsByTask = new Map<string, typeof dayEvents>();
  for (const ev of dayEvents.sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime())) {
    if (!taskMap.has(ev.taskId)) continue;
    const list = eventsByTask.get(ev.taskId) || [];
    const prev = list[list.length - 1];
    if (
      prev &&
      prev.eventType === ev.eventType &&
      prev.toStatus === ev.toStatus &&
      prev.toAssigneeId === ev.toAssigneeId &&
      Math.abs(ev.occurredAt.getTime() - prev.occurredAt.getTime()) < 2000
    ) {
      continue; // Deduplicate duplicate status events
    }
    list.push(ev);
    eventsByTask.set(ev.taskId, list);
  }

  // Determine per-task daily state at cutoffUtc
  const completedTodayTasks: Array<{ task: typeof activeTasks[0]; completedBy: string | null }> = [];
  const reopenedTodayTasks: typeof activeTasks = [];
  const startedTodayTaskIds = new Set<string>();
  const assignedTodayByEmp = new Map<string, Set<string>>();
  let missingHistoryCount = 0;

  for (const t of activeTasks) {
    if (!t.hasHistory) missingHistoryCount++;

    const evs = eventsByTask.get(t.id) || [];
    let completedEvent: (typeof dayEvents)[0] | null = null;
    let wasReopenedAfterComplete = false;

    for (const ev of evs) {
      if (ev.eventType === "COMPLETED") {
        completedEvent = ev;
        wasReopenedAfterComplete = false;
      } else if (ev.eventType === "REOPENED") {
        if (completedEvent) {
          wasReopenedAfterComplete = true;
          completedEvent = null;
        }
      } else if (
        ev.eventType === "STATUS_CHANGED" &&
        IN_PROGRESS_STATUSES.has(String(ev.toStatus || "").toUpperCase())
      ) {
        startedTodayTaskIds.add(t.id);
      }

      if ((ev.eventType === "ASSIGNED" || ev.eventType === "REASSIGNED") && ev.toAssigneeId) {
        if (!assignedTodayByEmp.has(ev.toAssigneeId)) {
          assignedTodayByEmp.set(ev.toAssigneeId, new Set());
        }
        assignedTodayByEmp.get(ev.toAssigneeId)!.add(t.id);
      }
    }

    if (wasReopenedAfterComplete) {
      reopenedTodayTasks.push(t);
    }
    if (completedEvent && DONE_STATUSES.has(String(t.status || "").toUpperCase())) {
      completedTodayTasks.push({
        task: t,
        completedBy: completedEvent.completedBy || completedEvent.actorId || null,
      });
    }
  }

  const completedTodayIds = new Set(completedTodayTasks.map((x) => x.task.id));

  // Agency-wide counts
  const inProgressTasks = activeTasks.filter((t) =>
    IN_PROGRESS_STATUSES.has(String(t.status || "").toUpperCase())
  );
  const pendingTasks = activeTasks.filter((t) =>
    PENDING_STATUSES.has(String(t.status || "").toUpperCase())
  );
  const blockedTasks = activeTasks.filter((t) =>
    BLOCKED_STATUSES.has(String(t.status || "").toUpperCase())
  );
  const awaitingApprovalTasks = activeTasks.filter(
    (t) =>
      String(t.status || "").toUpperCase() === "IN_REVIEW" ||
      String(t.approvalStatus || "").toUpperCase() === "PENDING"
  );
  const overdueTasks = activeTasks.filter(
    (t) =>
      !DONE_STATUSES.has(String(t.status || "").toUpperCase()) &&
      t.dueDate &&
      isPastDue(t.dueDate)
  );
  const overdueIds = new Set(overdueTasks.map((t) => t.id));
  const approachingDeadlineTasks = activeTasks.filter(
    (t) =>
      !DONE_STATUSES.has(String(t.status || "").toUpperCase()) &&
      t.dueDate &&
      isDueSoon(t.dueDate)
  );
  const unassignedTasks = activeTasks.filter(
    (t) => !DONE_STATUSES.has(String(t.status || "").toUpperCase()) && !t.assigneeId
  );

  // Projects with significant delays (>=2 overdue tasks or overdue project deadline)
  const delayedProjects = allProjects
    .filter((p) => !archivedProjectIds.has(p.id) && String(p.status || "").toUpperCase() !== "COMPLETED")
    .map((p) => {
      const projOverdue = (tasksByProject.get(p.id) ?? []).filter((t) => overdueIds.has(t.id)).length;
      const pastEnd = p.dueDate ? isPastDue(p.dueDate) : false;
      return { projectId: p.id, projectName: p.name, overdueTasks: projOverdue, pastDeadline: pastEnd };
    })
    .filter((p) => p.overdueTasks >= 2 || p.pastDeadline);

  const agencyMetrics = {
    reportingDate,
    timezone,
    cutoffTimestamp: cutoffUtc.toISOString(),
    totalActiveTasks: activeTasks.length,
    completedToday: completedTodayTasks.length,
    startedToday: startedTodayTaskIds.size,
    reopenedToday: reopenedTodayTasks.length,
    inProgress: inProgressTasks.length,
    pending: pendingTasks.length,
    overdueAtCutoff: overdueTasks.length,
    blocked: blockedTasks.length,
    awaitingApproval: awaitingApprovalTasks.length,
    missingOwner: unassignedTasks.length,
    approachingDeadlines: approachingDeadlineTasks.length,
    delayedProjectsCount: delayedProjects.length,
    delayedProjects,
    unassignedTaskItems: unassignedTasks.slice(0, 15).map((t) => ({ id: t.id, title: t.title, status: t.status })),
    overdueTaskItems: overdueTasks.slice(0, 20).map((t) => ({
      id: t.id,
      title: t.title,
      assigneeName: t.assigneeId ? userMap.get(t.assigneeId)?.name || "Unknown" : "Unassigned",
      dueDate: t.dueDate,
    })),
    blockedTaskItems: blockedTasks.slice(0, 15).map((t) => ({
      id: t.id,
      title: t.title,
      assigneeName: t.assigneeId ? userMap.get(t.assigneeId)?.name || "Unknown" : "Unassigned",
    })),
  };

  // Employee-wise metrics (active employees/users, excluding CLIENT role)
  const activeEmployees = allUsers.filter(
    (u) => u.isActive !== false && String(u.systemRole || "").toUpperCase() !== "CLIENT"
  );

  const employeeMetrics = activeEmployees.map((emp) => {
    const ownedTasks = tasksByAssignee.get(emp.id) ?? [];
    const completedByMeToday = completedTodayTasks.filter((x) => x.completedBy === emp.id);
    const assignedCompletedToday = completedTodayTasks.filter((x) => x.task.assigneeId === emp.id);
    const empInProgress = ownedTasks.filter((t) => IN_PROGRESS_STATUSES.has(String(t.status || "").toUpperCase()));
    const empPending = ownedTasks.filter((t) => PENDING_STATUSES.has(String(t.status || "").toUpperCase()));
    const empOverdue = ownedTasks.filter(
      (t) => !DONE_STATUSES.has(String(t.status || "").toUpperCase()) && t.dueDate && isPastDue(t.dueDate)
    );
    const empBlocked = ownedTasks.filter((t) => BLOCKED_STATUSES.has(String(t.status || "").toUpperCase()));
    const empAwaitingApproval = ownedTasks.filter(
      (t) => String(t.status || "").toUpperCase() === "IN_REVIEW" || String(t.approvalStatus || "").toUpperCase() === "PENDING"
    );
    const assignedTodayCount = assignedTodayByEmp.get(emp.id)?.size || 0;

    // Significant activity performed by this employee today (actorId === emp.id)
    const actorEvents = dayEvents.filter((ev) => ev.actorId === emp.id && taskMap.has(ev.taskId));
    const activityLines = Array.from(
      new Set(
        actorEvents.map((ev) => {
          const tTitle = taskMap.get(ev.taskId)?.title || ev.taskId;
          return `${ev.eventType}: ${tTitle}${ev.toStatus ? ` (${ev.toStatus})` : ""}`;
        })
      )
    ).slice(0, 10);

    return {
      employeeId: emp.id,
      employeeName: emp.name,
      department: emp.department || "General",
      role: emp.systemRole || emp.role,
      completedByEmployeeToday: completedByMeToday.length,
      assignedTasksCompletedToday: assignedCompletedToday.length,
      inProgress: empInProgress.length,
      pending: empPending.length,
      overdue: empOverdue.length,
      blocked: empBlocked.length,
      awaitingApproval: empAwaitingApproval.length,
      assignedToday: assignedTodayCount,
      totalAssigned: ownedTasks.length,
      activityLines,
      completedTasks: completedByMeToday.map((x) => ({ id: x.task.id, title: x.task.title })),
      overdueTasks: empOverdue.map((t) => ({ id: t.id, title: t.title, dueDate: t.dueDate })),
      blockedTasks: empBlocked.map((t) => ({ id: t.id, title: t.title })),
    };
  }).sort((a, b) => {
    const aActiveScore = a.completedByEmployeeToday * 3 + a.inProgress * 2 + a.pending + a.overdue + a.blocked + a.totalAssigned;
    const bActiveScore = b.completedByEmployeeToday * 3 + b.inProgress * 2 + b.pending + b.overdue + b.blocked + b.totalAssigned;
    const aHasWork = aActiveScore > 0 ? 1 : 0;
    const bHasWork = bActiveScore > 0 ? 1 : 0;
    if (bHasWork !== aHasWork) return bHasWork - aHasWork;
    if (b.completedByEmployeeToday !== a.completedByEmployeeToday) {
      return b.completedByEmployeeToday - a.completedByEmployeeToday;
    }
    if (bActiveScore !== aActiveScore) return bActiveScore - aActiveScore;
    const aIsFounder = String(a.role || "").toUpperCase() === "SUPER_ADMIN" ? 1 : 0;
    const bIsFounder = String(b.role || "").toUpperCase() === "SUPER_ADMIN" ? 1 : 0;
    if (aIsFounder !== bIsFounder) return aIsFounder - bIsFounder;
    return String(a.employeeName || "").localeCompare(String(b.employeeName || ""));
  });

  // Client-wise metrics
  const clientMetrics = allClients.map((client) => {
    const clientProjects = allProjects.filter(
      (p) => p.clientId === client.id && !archivedProjectIds.has(p.id)
    );
    const clientTasks = clientProjects.flatMap((p) => tasksByProject.get(p.id) ?? []);
    const clientCompletedToday = clientTasks.filter((t) => completedTodayIds.has(t.id)).length;
    const clientRemaining = clientTasks.filter((t) => !DONE_STATUSES.has(String(t.status || "").toUpperCase())).length;
    const clientOverdue = clientTasks.filter(
      (t) => !DONE_STATUSES.has(String(t.status || "").toUpperCase()) && t.dueDate && isPastDue(t.dueDate)
    ).length;
    const clientPendingApprovals = clientTasks.filter(
      (t) => String(t.status || "").toUpperCase() === "IN_REVIEW" || String(t.approvalStatus || "").toUpperCase() === "PENDING"
    ).length;
    const clientUpcoming = clientTasks.filter(
      (t) =>
        !DONE_STATUSES.has(String(t.status || "").toUpperCase()) &&
        t.dueDate &&
        isDueSoon(t.dueDate)
    ).length;
    const clientPosts = livePosts.filter((cp) => cp.clientId === client.id);
    const publishedPosts = clientPosts.filter((cp) => cp.status === "PUBLISHED").length;

    return {
      clientId: client.id,
      clientName: client.companyName,
      activeProjects: clientProjects.filter((p) => String(p.status || "").toUpperCase() !== "COMPLETED").length,
      completedToday: clientCompletedToday,
      remainingTasks: clientRemaining,
      overdueDeliverables: clientOverdue,
      pendingApprovals: clientPendingApprovals,
      upcomingDeadlines: clientUpcoming,
      contentTotal: clientPosts.length,
      contentPublished: publishedPosts,
    };
  });

  // ── Short, Plain-English Management & Telegram Brief ─────────────────────────
  const tomorrowDate = addDays(reportingDate, 1);

  // 1. Attendance snapshot (exclude SUPER_ADMIN / CLIENT / inactive users)
  const staffUsers = allUsers.filter((u) => {
    if (u.isActive === false) return false;
    const sr = String(u.systemRole || "").toUpperCase();
    return sr !== "SUPER_ADMIN" && sr !== "CLIENT";
  });
  const attByUser = new Map(dayAttendance.map((a) => [a.userId, a]));
  const presentList: string[] = [];
  const shootList: string[] = [];
  const wfhList: string[] = [];
  const absentList: string[] = [];
  const onLeaveList: string[] = [];

  const onLeaveUserIds = new Set(approvedLeaves.map((l) => l.userId));

  // Nobody is expected to check in on a weekly off or a company holiday (same rule as the absent sweep).
  const workingDays = (agency?.workingDays || "1,2,3,4,5").split(",").map((d) => Number(d.trim()));
  const nonWorkingDay = holiday
    ? `Holiday: ${holiday.name}`
    : workingDays.includes(new Date(`${reportingDate}T00:00:00Z`).getUTCDay())
      ? null
      : "Weekly off";

  const shootCrewSet = new Set<string>();
  const shootCrewNameSet = new Set<string>();
  for (const s of dayShoots) {
    if (String(s.status || "").toUpperCase() === "CANCELLED") continue;
    if (Array.isArray(s.crewAssignees)) {
      for (const c of s.crewAssignees) {
        // Crew entries are objects `{ userId, userName, role }` (older rows may hold a bare user id string).
        const val = typeof c === "string" ? c : (c as { userId?: unknown } | null)?.userId;
        if (typeof val !== "string" || !val) continue;
        shootCrewSet.add(val);
        const uName = userMap.get(val)?.name;
        if (uName) shootCrewNameSet.add(uName);
        else if (typeof c === "object" && c && typeof (c as { userName?: unknown }).userName === "string") {
          shootCrewNameSet.add((c as { userName: string }).userName);
        }
      }
    }
  }

  for (const u of staffUsers) {
    const att = attByUser.get(u.id);
    const st = String(att?.status || "").toUpperCase();
    const wm = String(att?.workMode || "").toUpperCase();
    if (st === "ON_LEAVE" || (!att && onLeaveUserIds.has(u.id))) {
      // On leave is not absence: reported on its own line and kept out of the "not checked in" list.
      onLeaveList.push(u.name);
    } else if (shootCrewSet.has(u.id) || wm === "CLIENT_SHOOT") {
      shootList.push(u.name);
      presentList.push(u.name);
    } else if (att && ["PRESENT", "LATE", "HALF_DAY"].includes(st)) {
      presentList.push(u.name);
      if (wm === "WFH") wfhList.push(u.name);
    } else if (!nonWorkingDay) {
      absentList.push(u.name);
    }
  }

  // 2. Assigned-only employee progress (skip people with zero assigned/completed work)
  const activeAssignedEmployees = employeeMetrics.filter(
    (e) =>
      e.completedByEmployeeToday > 0 ||
      e.assignedTasksCompletedToday > 0 ||
      e.inProgress > 0 ||
      e.pending > 0 ||
      e.overdue > 0 ||
      e.blocked > 0
  );

  // 3. Content readiness (3-day-prior due date) & upload status
  const READY_STATUSES = new Set([
    "ADMIN_APPROVED",
    "CLIENT_APPROVED",
    "SCHEDULED",
    "PUBLISHED",
    "POSTED",
    "COMPLETED",
  ]);
  const UPLOADED_STATUSES = new Set(["PUBLISHED", "POSTED", "COMPLETED"]);

  const contentDueToday = livePosts.filter(
    (p) => String(p.taskDueDate || "").slice(0, 10) === reportingDate
  );
  const contentDueTodayReady = contentDueToday.filter(
    (p) => READY_STATUSES.has(String(p.status || "").toUpperCase()) || p.finalUploadStatus === "UPLOADED" || Boolean(p.assetsLink)
  );
  const contentDueTodayPending = contentDueToday.filter(
    (p) => !READY_STATUSES.has(String(p.status || "").toUpperCase()) && p.finalUploadStatus !== "UPLOADED" && !p.assetsLink
  );

  const uploadsToday = livePosts.filter(
    (p) => String(p.scheduledAt || "").slice(0, 10) === reportingDate
  );
  const uploadsTodayDone = uploadsToday.filter((p) =>
    UPLOADED_STATUSES.has(String(p.status || "").toUpperCase())
  );
  const uploadsTodayPending = uploadsToday.filter(
    (p) => !UPLOADED_STATUSES.has(String(p.status || "").toUpperCase())
  );

  const contentDueTomorrow = livePosts.filter(
    (p) =>
      String(p.taskDueDate || "").slice(0, 10) === tomorrowDate &&
      !READY_STATUSES.has(String(p.status || "").toUpperCase())
  );
  const uploadsTomorrow = livePosts.filter(
    (p) => String(p.scheduledAt || "").slice(0, 10) === tomorrowDate
  );

  // 4. Lagging items & actionable fixes
  const laggingItems: string[] = [];
  for (const p of uploadsTodayPending.slice(0, 3)) {
    const clientName = p.clientId ? clientMap.get(p.clientId)?.companyName : null;
    const ownerName = p.publisherId
      ? userMap.get(p.publisherId)?.name
      : p.assigneeId
        ? userMap.get(p.assigneeId)?.name
        : "Unassigned";
    laggingItems.push(
      `• Upload pending today: ${clientName ? `${clientName} — ` : ""}${p.title} (${ownerName}) -> Remind to upload & mark posted.`
    );
  }
  for (const p of contentDueTodayPending.slice(0, 3)) {
    const clientName = p.clientId ? clientMap.get(p.clientId)?.companyName : null;
    const ownerName = p.assigneeId ? userMap.get(p.assigneeId)?.name : "Unassigned";
    const onShoot = p.assigneeId && shootCrewSet.has(p.assigneeId);
    const fix = onShoot
      ? `${ownerName} is on shoot — shift to a free editor`
      : `Follow up with ${ownerName} to finish today`;
    laggingItems.push(
      `• Content due today (${p.scheduledAt || "upcoming"} post): ${clientName ? `${clientName} — ` : ""}${p.title} -> ${fix}.`
    );
  }
  if (laggingItems.length < 4 && agencyMetrics.overdueTaskItems.length > 0) {
    for (const ot of agencyMetrics.overdueTaskItems.slice(0, 4 - laggingItems.length)) {
      const ownerName = ot.assigneeName || "Unassigned";
      const onShoot = shootCrewNameSet.has(ownerName);
      const fix =
        ownerName === "Unassigned"
          ? "Assign an owner"
          : onShoot
            ? `${ownerName} is on shoot — reassign if urgent`
            : `Check in with ${ownerName}`;
      laggingItems.push(`• Delayed: ${ot.title} (${ownerName}) -> ${fix}.`);
    }
  }

  const totalLaggingCount =
    uploadsTodayPending.length + contentDueTodayPending.length + agencyMetrics.overdueAtCutoff;
  const dayStatusLine =
    totalLaggingCount === 0
      ? `✅ Smooth day — assigned work is on track.`
      : `⚠️ Needs attention — ${totalLaggingCount} item(s) lagging or pending today.`;

  const consolidatedLines: string[] = [
    `📋 Agency OS Daily Update — ${reportingDate}`,
    dayStatusLine,
    `• Finished today: ${agencyMetrics.completedToday} | Working on: ${agencyMetrics.inProgress}`,
    ``,
    nonWorkingDay
      ? `👥 Attendance — ${nonWorkingDay}, no check-in expected`
      : `👥 Attendance (${presentList.length}/${staffUsers.length} present)`,
  ];

  if (staffUsers.length === 0) {
    consolidatedLines.push(`• No staff accounts found.`);
  } else {
    const attParts: string[] = [];
    if (presentList.length > 0) attParts.push(`Present: ${presentList.length}`);
    if (wfhList.length > 0) attParts.push(`WFH: ${wfhList.join(", ")}`);
    if (shootList.length > 0) attParts.push(`On Shoot: ${shootList.join(", ")}`);
    if (attParts.length > 0 || !nonWorkingDay) consolidatedLines.push(`• ${attParts.join(" | ") || "No check-ins yet"}`);
    if (onLeaveList.length > 0) {
      consolidatedLines.push(`• On leave: ${onLeaveList.length <= 8 ? onLeaveList.join(", ") : `${onLeaveList.length} staff`}`);
    }
    if (absentList.length > 0 && absentList.length <= 8) {
      consolidatedLines.push(`• Not checked in: ${absentList.join(", ")}`);
    } else if (absentList.length > 8) {
      consolidatedLines.push(`• Not checked in: ${absentList.length} staff`);
    }
  }

  consolidatedLines.push(``, `🧑‍💻 Assigned Team Progress`);
  if (activeAssignedEmployees.length === 0) {
    consolidatedLines.push(`• No tasks assigned to team members right now.`);
  } else {
    for (const e of activeAssignedEmployees) {
      const bits: string[] = [];
      if (e.completedByEmployeeToday > 0) bits.push(`${e.completedByEmployeeToday} done today`);
      if (e.inProgress > 0) bits.push(`${e.inProgress} in progress`);
      if (e.pending > 0) bits.push(`${e.pending} to do`);
      if (e.overdue > 0) bits.push(`${e.overdue} lagging`);
      const icon = e.overdue > 0 || e.blocked > 0 ? "⚠️" : e.completedByEmployeeToday > 0 && e.pending === 0 && e.inProgress === 0 ? "✅" : "⏳";
      consolidatedLines.push(`${icon} ${e.employeeName}: ${bits.join(", ")}`);
    }
  }

  if (contentDueToday.length > 0 || uploadsToday.length > 0 || contentDueTomorrow.length > 0 || uploadsTomorrow.length > 0) {
    consolidatedLines.push(``, `🎬 Content & Upload Reminders`);
    if (contentDueToday.length > 0) {
      consolidatedLines.push(
        `• Ready today (3-day rule): ${contentDueTodayReady.length}/${contentDueToday.length} ready${contentDueTodayPending.length > 0 ? ` (${contentDueTodayPending.length} still building)` : " ✅"}`
      );
    }
    if (uploadsToday.length > 0) {
      consolidatedLines.push(
        `• Today's uploads: ${uploadsTodayDone.length}/${uploadsToday.length} posted${uploadsTodayPending.length > 0 ? ` (${uploadsTodayPending.length} pending upload)` : " ✅"}`
      );
    }
    if (contentDueTomorrow.length > 0 || uploadsTomorrow.length > 0) {
      const remBits: string[] = [];
      if (contentDueTomorrow.length > 0) remBits.push(`${contentDueTomorrow.length} content to finish`);
      if (uploadsTomorrow.length > 0) remBits.push(`${uploadsTomorrow.length} scheduled upload(s)`);
      consolidatedLines.push(`• Tomorrow's reminder: ${remBits.join(" & ")}`);
    }
  }

  if (laggingItems.length > 0) {
    consolidatedLines.push(``, `🔧 Lagging & What To Do`, ...laggingItems);
  } else {
    consolidatedLines.push(``, `✨ Everything is on track — no blockers.`);
  }

  // Short normal-language human summary at the end
  const plainParts: string[] = [];
  const turnout = nonWorkingDay ? "" : `${presentList.length} of ${staffUsers.length} team members present`;
  if (totalLaggingCount === 0) {
    plainParts.push(turnout ? `Today went smoothly with ${turnout}.` : `Today went smoothly.`);
  } else {
    plainParts.push(`Today had a few delays (${totalLaggingCount} item(s) lagging)${turnout ? `, with ${turnout}` : ""}.`);
  }
  plainParts.push(
    `${agencyMetrics.completedToday} task(s) were finished and ${agencyMetrics.inProgress} are still being worked on.`
  );
  if (uploadsTodayPending.length > 0 || contentDueTodayPending.length > 0) {
    const issueBits: string[] = [];
    if (uploadsTodayPending.length > 0) {
      issueBits.push(`${uploadsTodayPending.length} upload(s) still pending for today`);
    }
    if (contentDueTodayPending.length > 0) {
      issueBits.push(`${contentDueTodayPending.length} content piece(s) due today still in progress`);
    }
    plainParts.push(`Main check: ${issueBits.join(" and ")}.`);
  } else if (laggingItems.length > 0) {
    plainParts.push(`Please check the delayed item(s) above so tomorrow stays smooth.`);
  } else {
    plainParts.push(`Everyone with assigned work is on track and all uploads are clear.`);
  }

  consolidatedLines.push(``, `💬 In short: ${plainParts.join(" ")}`);

  const employeeReports = activeAssignedEmployees.map((e) => ({
    employeeId: e.employeeId,
    employeeName: e.employeeName,
    metrics: e,
    reportText: [
      `👤 ${e.employeeName} — ${reportingDate}`,
      `• Done today: ${e.completedByEmployeeToday} | In progress: ${e.inProgress} | To do: ${e.pending}${e.overdue > 0 ? ` | Lagging: ${e.overdue}` : ""}`,
      e.completedTasks.length > 0 ? `✅ Finished: ${e.completedTasks.map((t) => t.title).join(", ")}` : ``,
      e.overdueTasks.length > 0 ? `⚠️ Lagging: ${e.overdueTasks.map((t) => t.title).join(", ")}` : ``,
    ]
      .filter(Boolean)
      .join("\n"),
  }));

  let aiSummary: string | null = null;
  if (settings?.aiSummaryEnabled) {
    aiSummary = await tryGenerateOptionalAISummary(agencyMetrics, employeeMetrics);
  }

  return {
    reportingDate,
    timezone,
    cutoffTimestamp: cutoffUtc,
    agencyMetrics,
    employeeMetrics,
    clientMetrics,
    consolidatedText: consolidatedLines.join("\n"),
    employeeReports,
    aiSummary,
    attendanceSnapshot: {
      staffCount: staffUsers.length,
      present: presentList,
      onShoot: shootList,
      wfh: wfhList,
      onLeave: onLeaveList,
      absent: absentList,
    },
    sourceMetadata: {
      sourceVersion: "1.0",
      totalActiveTasksEvaluated: activeTasks.length,
      excludedArchivedOrTest,
      tasksWithoutEventHistory: missingHistoryCount,
      historyCoverageNote:
        missingHistoryCount > 0
          ? `${missingHistoryCount} active task(s) have no historical task_events; historical transitions are not fabricated.`
          : "Full event history available",
      dayStartUtc: dayStartUtc.toISOString(),
      cutoffUtc: cutoffUtc.toISOString(),
    },
  };
}

async function tryGenerateOptionalAISummary(agencyMetrics: any, employeeMetrics: any[]): Promise<string | null> {
  const openRouterKey = process.env.OPENROUTER_API_KEY;
  const openAiKey = process.env.OPENAI_API_KEY;
  if (!openRouterKey && !openAiKey) return null;

  try {
    const client = openRouterKey
      ? new OpenAI({ apiKey: openRouterKey, baseURL: "https://openrouter.ai/api/v1" })
      : new OpenAI({ apiKey: openAiKey, baseURL: "https://api.openai.com/v1" });
    const model = openRouterKey ? "google/gemini-2.0-flash-001" : "gpt-4o-mini";

    const completion = await client.chat.completions.create({
      model,
      temperature: 0.2,
      max_tokens: 300,
      messages: [
        {
          role: "system",
          content:
            "Summarize these deterministic daily agency metrics for management in 3-4 concise bullet points. NEVER invent numbers, tasks, or productivity scores.",
        },
        {
          role: "user",
          content: JSON.stringify({
            agency: {
              completedToday: agencyMetrics.completedToday,
              inProgress: agencyMetrics.inProgress,
              overdue: agencyMetrics.overdueAtCutoff,
              blocked: agencyMetrics.blocked,
              awaitingApproval: agencyMetrics.awaitingApproval,
              missingOwner: agencyMetrics.missingOwner,
            },
            employeesWithBlockersOrOverdue: employeeMetrics
              .filter((e) => e.overdue > 0 || e.blocked > 0)
              .map((e) => ({ name: e.employeeName, overdue: e.overdue, blocked: e.blocked })),
          }),
        },
      ],
    }, { timeout: 15_000, maxRetries: 0 });
    return completion.choices[0]?.message?.content?.trim() || null;
  } catch (err) {
    logger.warn({ err }, "[DailyOps] Optional AI summary skipped");
    return null;
  }
}

export async function generateAndSaveDailySnapshot(opts: GenerateReportOptions = {}) {
  const calculated = await calculateDailyOpsData(opts);

  return await db.transaction(async (tx) => {
    const existing = await tx
      .select()
      .from(dailyOpsReportsTable)
      .where(
        and(
          eq(dailyOpsReportsTable.reportingDate, calculated.reportingDate),
          eq(dailyOpsReportsTable.isLatest, true)
        )
      )
      .orderBy(desc(dailyOpsReportsTable.version))
      .limit(1);

    // A scheduled run reuses the day's snapshot only if that one covers the cutoff (its own retry, or one saved after
    // the cutoff). A snapshot saved earlier in the day must not stand in for the end-of-day report.
    if (
      existing.length > 0 &&
      opts.triggerType === "SCHEDULED" &&
      (existing[0].triggerType === "SCHEDULED" || existing[0].generatedAt >= calculated.cutoffTimestamp)
    ) {
      return { report: existing[0], created: false };
    }

    let nextVersion = 1;
    let supersedesReportId: string | null = null;
    if (existing.length > 0) {
      nextVersion = existing[0].version + 1;
      supersedesReportId = existing[0].id;
      await tx
        .update(dailyOpsReportsTable)
        .set({ isLatest: false })
        .where(eq(dailyOpsReportsTable.id, existing[0].id));
    }

    const [created] = await tx
      .insert(dailyOpsReportsTable)
      .values({
        id: crypto.randomUUID(),
        reportingDate: calculated.reportingDate,
        version: nextVersion,
        isLatest: true,
        supersedesReportId,
        correctionReason: opts.correctionReason || null,
        timezone: calculated.timezone,
        cutoffTimestamp: calculated.cutoffTimestamp,
        triggerType: opts.triggerType || (supersedesReportId ? "CORRECTION" : "MANUAL"),
        agencyMetrics: calculated.agencyMetrics,
        employeeMetrics: calculated.employeeMetrics,
        clientMetrics: calculated.clientMetrics,
        consolidatedText: calculated.consolidatedText,
        employeeReports: calculated.employeeReports,
        aiSummary: calculated.aiSummary,
        sourceMetadata: calculated.sourceMetadata,
        deliveryStatus: "PENDING",
        generatedBy: opts.generatedBy || "SYSTEM_SCHEDULER",
        generatedAt: new Date(),
      })
      .returning();

    return { report: created, created: true };
  });
}
