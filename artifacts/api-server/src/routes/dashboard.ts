import { Router } from "express";
import { db } from "@workspace/db";
import {
  clientsTable, projectsTable, tasksTable, invoicesTable,
  leaveRequestsTable, usersTable,
} from "@workspace/db/schema";
import { eq, sql, and, isNull } from "drizzle-orm";
import { projectClientAlive, taskClientAlive } from "../lib/clientAlive";
import { isTaskDone, isProjectCompleted, PROJECT_STALLED_STATUSES } from "../lib/statusConstants";
import { asyncHandler } from "../lib/asyncHandler";
import {
  requirePermission,
  requireAuth,
  requireRole,
  canManageProjectWorkspace,
  isPrivilegedRole,
} from "../middleware/auth";
import { daysUntilDue, getDashboardStatsService } from "../services/dashboardService";
import { getSetupChecklist } from "../services/setupChecklistService";
import { getEffectiveModules } from "../middleware/moduleAccess";
import { mapPgError } from "../middleware/errorHandler";
import { logger } from "../lib/logger";
import { round2, toMoney } from "../lib/money";
import { monthIST, startOfDayIST, todayIST } from "../lib/ist";

const router = Router();

router.get("/stats", requireAuth, asyncHandler(async (req, res) => {
  const userId = (req as any).userId;
  try {
    const result = await getDashboardStatsService(userId);
    return res.json(result);
  } catch (err: any) {
    // A clash with another request: the shared handler answers 409 and asks to try again. Its other
    // translations blame the caller's input, and this request has none.
    if (mapPgError(err)?.status === 409) throw err;
    // The detail goes to the server log only; the client gets a generic message.
    logger.error({ err, userId }, "Dashboard stats failed");
    return res.status(500).json({ error: "Could not load dashboard statistics" });
  }
}));

// First-run checklist of the company dashboard, which only a Super Admin sees. Yes/no answers and counts only.
router.get("/setup", requireAuth, requireRole("ADMIN"), asyncHandler(async (_req, res) => {
  return res.json(await getSetupChecklist());
}));

router.get("/revenue-chart", requirePermission("invoices.view"), asyncHandler(async (req, res) => {
  // Calendar arithmetic on the IST month: this Date's local year/month are only used as numbers.
  const [istYear, istMonth] = monthIST().split("-").map(Number);
  const now = new Date(istYear, istMonth - 1, 1);
  const range = (req.query.range as string) ?? "6m";

  let monthCount = 6;
  let startDate: Date;

  if (range === "3m") {
    monthCount = 3;
    startDate = new Date(now.getFullYear(), now.getMonth() - 2, 1);
  } else if (range === "12m") {
    monthCount = 12;
    startDate = new Date(now.getFullYear(), now.getMonth() - 11, 1);
  } else if (range === "ytd") {
    startDate = new Date(now.getFullYear(), 0, 1);
    monthCount = now.getMonth() + 1;
  } else {
    monthCount = 6;
    startDate = new Date(now.getFullYear(), now.getMonth() - 5, 1);
  }

  const months: Record<string, number> = {};
  for (let i = monthCount - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    months[d.toLocaleString("default", { month: "short", year: "2-digit" })] = 0;
  }

  const startStr = `${startDate.getFullYear()}-${String(startDate.getMonth() + 1).padStart(2, "0")}-01`;

  // Revenue is cash collected: successful payments on issued, non-deleted tax invoices, bucketed by payment date.
  const result = await db.execute(sql`
    SELECT to_char(p.payment_date AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM') AS ym, COALESCE(SUM(p.amount + COALESCE(p.tds_amount, 0)), 0) AS amount
    FROM payments p JOIN invoices i ON i.id = p.invoice_id
    WHERE p.deleted_at IS NULL AND p.status = 'SUCCESS' AND i.deleted_at IS NULL
      AND COALESCE(i.status, '') NOT IN ('CANCELLED', 'DRAFT') AND COALESCE(i.invoice_type, 'TAX_INVOICE') <> 'PROFORMA'
      AND p.payment_date >= ${startOfDayIST(startStr)}
    GROUP BY 1`);

  for (const row of (result.rows ?? []) as Array<{ ym: string; amount: any }>) {
    const [y, m] = row.ym.split("-").map(Number);
    const key = new Date(y, m - 1, 1).toLocaleString("default", { month: "short", year: "2-digit" });
    if (key in months) months[key] = round2(months[key] + toMoney(row.amount));
  }
  return res.json(Object.entries(months).map(([month, amount]) => ({ month, amount })));
}));

router.get("/project-health", requirePermission("projects.view"), asyncHandler(async (req, res) => {
  const userId = (req as any).userId;
  const [user] = await db
    .select({ systemRole: usersTable.systemRole, allowedModules: usersTable.allowedModules })
    .from(usersTable)
    .where(eq(usersTable.id, userId));

  if (!canManageProjectWorkspace(user?.systemRole, user?.allowedModules)) {
    const employeeTasks = await db
      .select({ projectId: tasksTable.projectId })
      .from(tasksTable)
      .where(and(eq(tasksTable.assigneeId, userId), isNull(tasksTable.deletedAt)));

    const assignedProjectIds = Array.from(new Set(employeeTasks.map((t) => t.projectId).filter(Boolean))) as string[];

    const projects = await db
      .select({
        id: projectsTable.id,
        status: projectsTable.status,
        dueDate: projectsTable.dueDate,
        createdBy: projectsTable.createdBy,
      })
      .from(projectsTable)
      .where(projectClientAlive);

    const myProjects = projects.filter((p) => p.createdBy === userId || assignedProjectIds.includes(p.id));
    const myProjectIds = myProjects.map((p) => p.id);

    const tasks = await db
      .select({
        projectId: tasksTable.projectId,
        status: tasksTable.status,
      })
      .from(tasksTable)
      .where(and(sql`${tasksTable.projectId} is not null`, isNull(tasksTable.deletedAt)));

    const myTasks = tasks.filter((t) => t.projectId && myProjectIds.includes(t.projectId));

    const projectTasksMap: Record<string, { total: number; incomplete: number }> = {};
    for (const t of myTasks) {
      if (t.projectId) {
        if (!projectTasksMap[t.projectId]) {
          projectTasksMap[t.projectId] = { total: 0, incomplete: 0 };
        }
        projectTasksMap[t.projectId].total++;
        if (!isTaskDone(t.status)) {
          projectTasksMap[t.projectId].incomplete++;
        }
      }
    }

    let onTrack = 0;
    let atRisk = 0;
    let delayed = 0;
    let completed = 0;

    const today = todayIST();

    for (const p of myProjects) {
      const status = p.status ?? "";
      if (isProjectCompleted(status)) {
        completed++;
        continue;
      }
      if (PROJECT_STALLED_STATUSES.includes(status)) {
        delayed++;
        continue;
      }

      const taskInfo = projectTasksMap[p.id] || { total: 0, incomplete: 0 };
      const hasIncompleteTasks = taskInfo.incomplete > 0;

      if (p.dueDate) {
        const diffDays = daysUntilDue(p.dueDate, today);

        if (diffDays < 0) {
          atRisk++;
        } else if (diffDays <= 7 && hasIncompleteTasks) {
          atRisk++;
        } else {
          onTrack++;
        }
      } else {
        onTrack++;
      }
    }

    return res.json({ onTrack, atRisk, delayed, completed, total: myProjects.length });
  }

  const [projects, tasks] = await Promise.all([
    db
      .select({
        id: projectsTable.id,
        status: projectsTable.status,
        dueDate: projectsTable.dueDate,
      })
      .from(projectsTable)
      .where(projectClientAlive),
    db
      .select({
        projectId: tasksTable.projectId,
        status: tasksTable.status,
      })
      .from(tasksTable)
      .where(taskClientAlive),
  ]);

  const projectTasksMap: Record<string, { total: number; incomplete: number }> = {};
  for (const t of tasks) {
    if (t.projectId) {
      if (!projectTasksMap[t.projectId]) {
        projectTasksMap[t.projectId] = { total: 0, incomplete: 0 };
      }
      projectTasksMap[t.projectId].total++;
      if (!isTaskDone(t.status)) {
        projectTasksMap[t.projectId].incomplete++;
      }
    }
  }

  let onTrack = 0;
  let atRisk = 0;
  let delayed = 0;
  let completed = 0;

  const today = todayIST();

  for (const p of projects) {
    const status = p.status ?? "";
    if (isProjectCompleted(status)) {
      completed++;
      continue;
    }
    if (PROJECT_STALLED_STATUSES.includes(status)) {
      delayed++;
      continue;
    }

    const taskInfo = projectTasksMap[p.id] || { total: 0, incomplete: 0 };
    const hasIncompleteTasks = taskInfo.incomplete > 0;

    if (p.dueDate) {
      const diffDays = daysUntilDue(p.dueDate, today);

      if (diffDays < 0) {
        atRisk++;
      } else if (diffDays <= 7 && hasIncompleteTasks) {
        atRisk++;
      } else {
        onTrack++;
      }
    } else {
      onTrack++;
    }
  }

  return res.json({ onTrack, atRisk, delayed, completed, total: projects.length });
}));

router.get("/recent-activity", requirePermission("tasks.view"), asyncHandler(async (req, res) => {
  const userId = (req as any).userId;
  const [user] = await db
    .select({
      systemRole: usersTable.systemRole,
      allowedModules: usersTable.allowedModules,
    })
    .from(usersTable)
    .where(eq(usersTable.id, userId));

  if (!isPrivilegedRole(user?.systemRole)) {
    const userModules = getEffectiveModules(user?.allowedModules);
    const canViewLeaves = userModules.includes("leaves") || userModules.includes("leave");
    const canViewProjects = userModules.includes("projects");

    const employeeTasks = await db
      .select({
        id: tasksTable.id,
        title: tasksTable.title,
        status: tasksTable.status,
        projectId: tasksTable.projectId,
        approvalStatus: tasksTable.approvalStatus,
        createdAt: tasksTable.createdAt,
        updatedAt: tasksTable.updatedAt,
        approvedAt: tasksTable.approvedAt,
      })
      .from(tasksTable)
      .where(and(eq(tasksTable.assigneeId, userId), isNull(tasksTable.deletedAt)));

    const employeeTaskRequests = await db
      .select({
        id: tasksTable.id,
        title: tasksTable.title,
        approvalStatus: tasksTable.approvalStatus,
        createdAt: tasksTable.createdAt,
        updatedAt: tasksTable.updatedAt,
        requestedAt: tasksTable.requestedAt,
        approvedAt: tasksTable.approvedAt,
      })
      .from(tasksTable)
      .where(and(eq(tasksTable.requestedBy, userId), isNull(tasksTable.deletedAt)));

    const myLeaves = canViewLeaves ? await db
      .select()
      .from(leaveRequestsTable)
      .where(eq(leaveRequestsTable.userId, userId)) : [];

    const allProjects = canViewProjects ? await db
      .select({
        id: projectsTable.id,
        name: projectsTable.name,
        createdBy: projectsTable.createdBy,
        createdAt: projectsTable.createdAt,
      })
      .from(projectsTable)
      .where(projectClientAlive) : [];

    const assignedProjectIds = Array.from(new Set(employeeTasks.map((t) => t.projectId).filter(Boolean))) as string[];
    const myProjects = allProjects.filter((p) => p.createdBy === userId || assignedProjectIds.includes(p.id));

    const activities: any[] = [];
    for (const t of employeeTasks) {
      const tCreatedAt = t.createdAt ? new Date(t.createdAt) : new Date();
      const tUpdatedAt = t.updatedAt ? new Date(t.updatedAt) : new Date();

      if (t.approvalStatus === "APPROVED") {
        const approvedDate = t.approvedAt ? new Date(t.approvedAt) : tCreatedAt;
        activities.push({
          id: `task-assigned-${t.id}`,
          type: "task",
          message: `Task assigned: "${t.title}"`,
          createdAt: approvedDate.toISOString(),
        });

        if (t.status === "IN_PROGRESS" || isTaskDone(t.status)) {
          activities.push({
            id: `task-status-${t.id}`,
            type: "task",
            message: `Task status updated to ${t.status.replace("_", " ")}: "${t.title}"`,
            createdAt: tUpdatedAt.toISOString(),
          });
        }
      }
    }

    for (const tr of employeeTaskRequests) {
      const trCreatedAt = tr.requestedAt ? new Date(tr.requestedAt) : (tr.createdAt ? new Date(tr.createdAt) : new Date());
      const trUpdatedAt = tr.updatedAt ? new Date(tr.updatedAt) : new Date();

      activities.push({
        id: `task-req-submitted-${tr.id}`,
        type: "task",
        message: `Submitted task request: "${tr.title}"`,
        createdAt: trCreatedAt.toISOString(),
      });

      if (tr.approvalStatus === "APPROVED") {
        const approvedDate = tr.approvedAt ? new Date(tr.approvedAt) : trUpdatedAt;
        activities.push({
          id: `task-req-approved-${tr.id}`,
          type: "task",
          message: `Task request approved: "${tr.title}"`,
          createdAt: approvedDate.toISOString(),
        });
      } else if (tr.approvalStatus === "REJECTED") {
        activities.push({
          id: `task-req-rejected-${tr.id}`,
          type: "task",
          message: `Task request rejected: "${tr.title}"`,
          createdAt: trUpdatedAt.toISOString(),
        });
      }
    }

    // A worked day inside approved leave splits the request into two rows that keep its submission and approval times:
    // that is still one request, shown with its first start and last end.
    const myRequests = new Map<string, (typeof myLeaves)[number]>();
    for (const lv of myLeaves) {
      const key = lv.reviewedAt ? [lv.type, lv.createdAt?.getTime(), lv.reviewedAt.getTime(), lv.reason].join("|") : lv.id;
      const seen = myRequests.get(key);
      myRequests.set(key, seen
        ? { ...seen, startDate: seen.startDate < lv.startDate ? seen.startDate : lv.startDate, endDate: seen.endDate > lv.endDate ? seen.endDate : lv.endDate }
        : lv);
    }
    for (const lv of myRequests.values()) {
      const lvCreatedAt = lv.createdAt ? new Date(lv.createdAt) : new Date();
      activities.push({
        id: `leave-submitted-${lv.id}`,
        type: "leave",
        message: `Leave request submitted: ${lv.type} (${lv.startDate} to ${lv.endDate})`,
        createdAt: lvCreatedAt.toISOString(),
      });
    }

    for (const p of myProjects) {
      const pCreatedAt = p.createdAt ? new Date(p.createdAt) : new Date();
      activities.push({
        id: `project-assigned-${p.id}`,
        type: "project",
        message: `Project assigned: "${p.name}"`,
        createdAt: pCreatedAt.toISOString(),
      });
    }

    activities.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    return res.json(activities.slice(0, 10));
  }

  const [clients, projects, invoices] = await Promise.all([
    db.select({ id: clientsTable.id, companyName: clientsTable.companyName, createdAt: clientsTable.createdAt }).from(clientsTable).where(isNull(clientsTable.deletedAt)).orderBy(sql`created_at desc`).limit(3),
    db.select({ id: projectsTable.id, name: projectsTable.name, createdAt: projectsTable.createdAt }).from(projectsTable).where(projectClientAlive).orderBy(sql`created_at desc`).limit(3),
    db.select({ id: invoicesTable.id, number: invoicesTable.number, status: invoicesTable.status, createdAt: invoicesTable.createdAt }).from(invoicesTable).where(isNull(invoicesTable.deletedAt)).orderBy(sql`created_at desc`).limit(3),
  ]);

  const activity = [
    ...clients.map((c) => ({ id: `client-${c.id}`, type: "client", message: `Client ${c.companyName} added`, createdAt: c.createdAt?.toISOString() ?? new Date().toISOString() })),
    ...projects.map((p) => ({ id: `project-${p.id}`, type: "project", message: `Project "${p.name}" created`, createdAt: p.createdAt?.toISOString() ?? new Date().toISOString() })),
    ...invoices.map((i) => ({ id: `invoice-${i.id}`, type: "invoice", message: `Invoice ${i.number ?? ""} ${i.status?.toLowerCase()}`, createdAt: i.createdAt?.toISOString() ?? new Date().toISOString() })),
  ].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()).slice(0, 10);

  return res.json(activity);
}));

export default router;
