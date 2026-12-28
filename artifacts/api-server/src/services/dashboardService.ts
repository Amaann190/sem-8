import { db } from "@workspace/db";
import {
  clientsTable, projectsTable, leadsTable, tasksTable, invoicesTable,
  quotationsTable, purchaseOrdersTable, leaveRequestsTable, usersTable,
  fileAttachmentsTable,
} from "@workspace/db/schema";
import { eq, gte, sql, and, or, desc, inArray, isNull } from "drizzle-orm";
import { round2, toMoney } from "../lib/money";
import { getEffectiveModules } from "../middleware/moduleAccess";
import { isManagerRole } from "../middleware/auth";
import { projectClientAlive, taskClientAlive } from "../lib/clientAlive";
import { isTaskDone, isProjectCompleted, PROJECT_STALLED_STATUSES } from "../lib/statusConstants";
import { addDays, istDate, monthIST, startOfDayIST, todayIST } from "../lib/ist";

// Due dates are calendar days, so they are compared as IST days: work due today is never overdue.

/** Whole days from `today` (YYYY-MM-DD) to the IST day of a due date; negative once it has passed. */
export function daysUntilDue(due: Date | string, today: string): number {
  return Math.round((Date.parse(istDate(due)) - Date.parse(today)) / 86_400_000);
}

/** Issued tax invoice with money still unpaid and its due day behind us (or marked Overdue by hand). */
export function isInvoiceOverdue(
  invoice: { status: string | null; invoiceType?: string | null; dueDate: string | null; total?: unknown },
  paid: number,
  today: string = todayIST(),
): boolean {
  if (invoice.invoiceType === "PROFORMA" || ["DRAFT", "PAID", "CANCELLED"].includes(invoice.status ?? "")) return false;
  if (toMoney(invoice.total) - paid <= 0) return false;
  return invoice.status === "OVERDUE" || (!!invoice.dueDate && String(invoice.dueDate).slice(0, 10) < today);
}

/** The next deadlines for a dashboard card: overdue ones never crowd out what is coming up. Input sorted by date. */
export function pickDeadlines<T extends { overdue: boolean }>(items: T[], limit = 10): T[] {
  const overdue = items.filter((i) => i.overdue);
  const upcoming = items.filter((i) => !i.overdue);
  const shown = overdue.slice(0, Math.max(limit / 2, limit - upcoming.length));
  return [...shown, ...upcoming.slice(0, limit - shown.length)];
}

function toIso(val: any): string | null {
  if (!val) return null;
  if (val instanceof Date) {
    return isNaN(val.getTime()) ? null : val.toISOString();
  }
  const d = new Date(val);
  return isNaN(d.getTime()) ? null : d.toISOString();
}

export async function getDashboardStatsService(userId: string) {
  const [user] = await db
    .select({
      name: usersTable.name,
      role: usersTable.role,
      systemRole: usersTable.systemRole,
      allowedModules: usersTable.allowedModules,
    })
    .from(usersTable)
    .where(eq(usersTable.id, userId));

  const now = new Date();
  const today = todayIST(now);

  if (user?.systemRole !== "SUPER_ADMIN") {
    const modules = getEffectiveModules(user?.allowedModules);
    const canViewTasks = modules.includes("tasks");
    const canViewProjects = modules.includes("projects");
    const canViewLeaves = modules.includes("leaves") || modules.includes("leave");

    // 1. Employee Work Summary — include all tasks directly assigned or co-assigned to this employee
    const employeeTasks = await db
      .select({
        id: tasksTable.id,
        title: tasksTable.title,
        status: tasksTable.status,
        priority: tasksTable.priority,
        dueDate: tasksTable.dueDate,
        projectId: tasksTable.projectId,
        approvalStatus: tasksTable.approvalStatus,
        requestedBy: tasksTable.requestedBy,
        rejectionReason: tasksTable.rejectionReason,
        createdAt: tasksTable.createdAt,
        updatedAt: tasksTable.updatedAt,
        approvedAt: tasksTable.approvedAt,
      })
      .from(tasksTable)
      .where(and(isNull(tasksTable.deletedAt), or(
        eq(tasksTable.assigneeId, userId),
        sql`${tasksTable.coAssignees}::text LIKE ${`%"${userId}"%`}`
      )));

    const employeeTaskRequests = await db
      .select({
        id: tasksTable.id,
        title: tasksTable.title,
        status: tasksTable.status,
        priority: tasksTable.priority,
        dueDate: tasksTable.dueDate,
        projectId: tasksTable.projectId,
        approvalStatus: tasksTable.approvalStatus,
        requestedBy: tasksTable.requestedBy,
        rejectionReason: tasksTable.rejectionReason,
        createdAt: tasksTable.createdAt,
        updatedAt: tasksTable.updatedAt,
        requestedAt: tasksTable.requestedAt,
        approvedAt: tasksTable.approvedAt,
      })
      .from(tasksTable)
      .where(and(eq(tasksTable.requestedBy, userId), isNull(tasksTable.deletedAt)));

    const activeEmployeeTasks = employeeTasks.filter((t) =>
      t.approvalStatus === "APPROVED" ||
      t.approvalStatus === "MODIFIED" ||
      !t.approvalStatus
    );

    const allProjects = canViewProjects ? await db
      .select({
        id: projectsTable.id,
        name: projectsTable.name,
        status: projectsTable.status,
        priority: projectsTable.priority,
        dueDate: projectsTable.dueDate,
        createdBy: projectsTable.createdBy,
        assignedTo: projectsTable.assignedTo,
        assignmentStatus: projectsTable.assignmentStatus,
        assignmentDescription: projectsTable.assignmentDescription,
        rejectionReason: projectsTable.rejectionReason,
        assignmentActionAt: projectsTable.assignmentActionAt,
        createdAt: projectsTable.createdAt,
      })
      .from(projectsTable)
      .where(projectClientAlive) : [];

    const assignedProjectIds = Array.from(new Set(activeEmployeeTasks.map((t) => t.projectId).filter(Boolean))) as string[];
    const myProjects = allProjects.filter((p) => p.createdBy === userId || p.assignedTo === userId || assignedProjectIds.includes(p.id));

    const allProjectTasks = canViewProjects ? await db
      .select({
        id: tasksTable.id,
        status: tasksTable.status,
        projectId: tasksTable.projectId,
      })
      .from(tasksTable)
      .where(and(sql`${tasksTable.projectId} is not null`, isNull(tasksTable.deletedAt))) : [];

    const myProjectsWithCompletion = myProjects.map((p) => {
      const projectTasks = allProjectTasks.filter((t) => t.projectId === p.id);
      const totalTasks = projectTasks.length;
      const completedTasks = projectTasks.filter((t) => isTaskDone(t.status)).length;
      const completion = isProjectCompleted(p.status) ? 100 : totalTasks > 0 ? Math.round((completedTasks / totalTasks) * 100) : 0;
      return {
        id: p.id,
        name: p.name,
        status: p.status,
        priority: p.priority,
        dueDate: toIso(p.dueDate),
        assignedTo: p.assignedTo,
        assignmentStatus: p.assignmentStatus,
        assignmentDescription: p.assignmentDescription,
        rejectionReason: p.rejectionReason,
        assignmentActionAt: toIso(p.assignmentActionAt),
        completion,
      };
    });

    const totalAssignedTasks = activeEmployeeTasks.length;
    const approvedTasksCount = activeEmployeeTasks.length;
    const runningTasksCount = activeEmployeeTasks.filter((t) => t.status === "IN_PROGRESS").length;
    const completedTasksCount = activeEmployeeTasks.filter(
      (t) => isTaskDone(t.status)
    ).length;

    const tasksDueTodayCount = activeEmployeeTasks.filter(
      (t) => !isTaskDone(t.status) && t.dueDate && istDate(t.dueDate) === today,
    ).length;

    const overdueTasksCount = activeEmployeeTasks.filter(
      (t) => !isTaskDone(t.status) && t.dueDate && istDate(t.dueDate) < today,
    ).length;

    const projectsAssignedToMeCount = myProjects.length;

    const pendingTaskRequestsCount = employeeTaskRequests.filter(
      (t) => t.approvalStatus === "PENDING"
    ).length;

    const approvedRequestsCount = employeeTaskRequests.filter(
      (t) => t.approvalStatus === "APPROVED" || t.approvalStatus === "MODIFIED"
    ).length;

    const rejectedRequestsCount = employeeTaskRequests.filter(
      (t) => t.approvalStatus === "REJECTED"
    ).length;

    // Upcoming Deadlines
    const upcomingDeadlines: any[] = [];
    for (const t of activeEmployeeTasks) {
      if (t.dueDate && !isTaskDone(t.status)) {
        const iso = toIso(t.dueDate);
        if (iso) {
          upcomingDeadlines.push({
            id: `task-${t.id}`,
            type: "task",
            title: t.title,
            date: iso,
            status: t.status,
            overdue: istDate(t.dueDate) < today,
            extraInfo: `Priority: ${t.priority}`,
          });
        }
      }
    }

    for (const p of myProjectsWithCompletion) {
      if (p.dueDate && !isProjectCompleted(p.status)) {
        upcomingDeadlines.push({
          id: `project-${p.id}`,
          type: "project",
          title: p.name,
          date: p.dueDate,
          status: p.status,
          overdue: istDate(p.dueDate) < today,
          extraInfo: `Status: ${p.status}`,
        });
      }
    }

    const myLeaves = canViewLeaves ? await db
      .select()
      .from(leaveRequestsTable)
      .where(eq(leaveRequestsTable.userId, userId)) : [];

    // Only leave that is still ahead (or running) is a date worth showing.
    for (const lv of myLeaves) {
      if (lv.startDate && lv.status !== "REJECTED" && String(lv.endDate).slice(0, 10) >= today) {
        const startIso = toIso(lv.startDate);
        if (startIso) {
          upcomingDeadlines.push({
            id: `leave-${lv.id}`,
            type: "leave",
            title: `Personal Leave Request`,
            date: startIso,
            status: lv.status,
            overdue: false,
            extraInfo: `${lv.type} (${lv.status})`,
          });
        }
      }
    }

    upcomingDeadlines.sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());

    // My Tasks — include directly assigned and co-assigned tasks with project names
    const myTasksList = await db
      .select({
        id: tasksTable.id,
        title: tasksTable.title,
        status: tasksTable.status,
        priority: tasksTable.priority,
        dueDate: tasksTable.dueDate,
        projectId: tasksTable.projectId,
        projectName: projectsTable.name,
        approvalStatus: tasksTable.approvalStatus,
        rejectionReason: tasksTable.rejectionReason,
      })
      .from(tasksTable)
      .leftJoin(projectsTable, eq(tasksTable.projectId, projectsTable.id))
      .where(and(isNull(tasksTable.deletedAt), or(
        eq(tasksTable.assigneeId, userId),
        sql`${tasksTable.coAssignees}::text LIKE ${`%"${userId}"%`}`
      )));

    const approvedMyTasks = myTasksList.filter((t) =>
      t.approvalStatus === "APPROVED" || t.approvalStatus === "MODIFIED" || !t.approvalStatus
    );

    const formattedMyTasks = approvedMyTasks.map((t) => ({
      id: t.id,
      title: t.title,
      status: t.status,
      priority: t.priority,
      dueDate: toIso(t.dueDate),
      projectName: t.projectName || "Direct Assignment",
    }));

    const formattedTaskRequests = employeeTaskRequests.map((tr) => {
      const proj = allProjects.find((p) => p.id === tr.projectId);
      return {
        id: tr.id,
        title: tr.title,
        status: tr.status,
        priority: tr.priority,
        dueDate: toIso(tr.dueDate),
        approvalStatus: tr.approvalStatus,
        rejectionReason: tr.rejectionReason,
        requestedAt: toIso(tr.requestedAt) || toIso(tr.createdAt),
        approvedAt: toIso(tr.approvedAt),
        projectName: proj ? proj.name : "Direct Request",
      };
    });

    const isManager = isManagerRole(user?.systemRole) || isManagerRole((user as any)?.role);
    let managerTasksInReview: any[] = [];
    if (isManager) {
      const inReviewRows = await db
        .select({
          id: tasksTable.id,
          title: tasksTable.title,
          status: tasksTable.status,
          priority: tasksTable.priority,
          dueDate: tasksTable.dueDate,
          startDate: tasksTable.startDate,
          projectId: tasksTable.projectId,
          projectName: projectsTable.name,
          assigneeId: tasksTable.assigneeId,
          assigneeName: usersTable.name,
          description: tasksTable.description,
          deliverables: tasksTable.deliverables,
          notes: tasksTable.notes,
          assignmentNote: tasksTable.assignmentNote,
          updatedAt: tasksTable.updatedAt,
        })
        .from(tasksTable)
        .leftJoin(usersTable, eq(tasksTable.assigneeId, usersTable.id))
        .leftJoin(projectsTable, eq(tasksTable.projectId, projectsTable.id))
        .where(and(eq(tasksTable.status, "IN_REVIEW"), isNull(tasksTable.deletedAt)))
        .orderBy(desc(tasksTable.updatedAt));

      const inReviewTaskIds = inReviewRows.map((t) => t.id);
      const attachments = inReviewTaskIds.length > 0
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
              inArray(fileAttachmentsTable.entityId, inReviewTaskIds),
            ))
        : [];
      const attMap: Record<string, any[]> = {};
      for (const a of attachments) {
        if (!attMap[a.entityId]) attMap[a.entityId] = [];
        attMap[a.entityId].push(a);
      }

      managerTasksInReview = inReviewRows.map((t) => ({
        ...t,
        dueDate: toIso(t.dueDate),
        startDate: toIso(t.startDate),
        updatedAt: toIso(t.updatedAt),
        attachments: attMap[t.id] || [],
      }));
    }

    return {
      isEmployee: true,
      employeeName: user?.name ?? null,
      isManager,
      tasksInReview: managerTasksInReview,
      employeeSummary: {
        totalAssignedTasks,
        tasksDueToday: tasksDueTodayCount,
        overdueTasks: overdueTasksCount,
        projectsAssignedToMe: projectsAssignedToMeCount,
        pendingTaskRequests: pendingTaskRequestsCount,
        approvedRequests: approvedRequestsCount,
        approvedTasks: approvedTasksCount,
        runningTasks: runningTasksCount,
        completedTasks: completedTasksCount,
        rejectedRequests: rejectedRequestsCount,
        tasksInReview: managerTasksInReview.length,
      },
      assignedProjects: myProjectsWithCompletion,
      myTasks: formattedMyTasks,
      myTaskRequests: formattedTaskRequests,
      upcomingDeadlines: pickDeadlines(upcomingDeadlines),
    };
  }

  // Super Admin view calculations
  const [
    clients,
    projects,
    leads,
    tasks,
    invoices,
    quotations,
    purchaseOrders,
  ] = await Promise.all([
    db.select().from(clientsTable).where(isNull(clientsTable.deletedAt)),
    db.select().from(projectsTable).where(projectClientAlive),
    db.select().from(leadsTable),
    db.select().from(tasksTable).where(taskClientAlive),
    db.select().from(invoicesTable).where(isNull(invoicesTable.deletedAt)),
    db.select().from(quotationsTable).where(isNull(quotationsTable.deletedAt)),
    db.select().from(purchaseOrdersTable).where(isNull(purchaseOrdersTable.deletedAt)),
  ]);

  // Months are IST months, whatever zone the server is in.
  const thisMonth = monthIST(now);
  const startOfMonth = startOfDayIST(`${thisMonth}-01`);

  // Revenue metrics: cash actually collected (payments table) on issued, non-cancelled tax invoices.
  // Outstanding is each issued invoice's total minus what has been paid against it. Proformas are not revenue.
  const prevMonthStart = startOfDayIST(`${monthIST(addDays(`${thisMonth}-01`, -1))}-01`);
  const paymentRows = await db.execute(sql`
    SELECT p.invoice_id, p.payment_date, p.amount + COALESCE(p.tds_amount, 0) AS amount
    FROM payments p JOIN invoices i ON i.id = p.invoice_id
    WHERE p.deleted_at IS NULL AND p.status = 'SUCCESS' AND i.deleted_at IS NULL
      AND i.status <> 'CANCELLED' AND COALESCE(i.invoice_type, 'TAX_INVOICE') <> 'PROFORMA'`);
  let monthlyRevenue = 0;
  let prevMonthRevenue = 0;
  let totalCollected = 0;
  const paidByInvoice = new Map<string, number>();
  for (const r of (paymentRows.rows ?? []) as Array<{ invoice_id: string; payment_date: any; amount: any }>) {
    const amount = toMoney(r.amount);
    const when = r.payment_date ? new Date(r.payment_date) : null;
    totalCollected = round2(totalCollected + amount);
    paidByInvoice.set(r.invoice_id, round2((paidByInvoice.get(r.invoice_id) ?? 0) + amount));
    if (when && when >= startOfMonth) monthlyRevenue = round2(monthlyRevenue + amount);
    else if (when && when >= prevMonthStart) prevMonthRevenue = round2(prevMonthRevenue + amount);
  }

  const outstanding = invoices
    .filter((i) => i.invoiceType !== "PROFORMA" && i.status !== "DRAFT" && i.status !== "CANCELLED")
    .reduce((sum, i) => round2(sum + Math.max(0, toMoney(i.total) - (paidByInvoice.get(i.id) ?? 0))), 0);

  // "Waiting for client approval": sent and not yet turned into an invoice.
  const quotationValue = quotations
    .filter((q) => q.status === "SENT" && !q.convertedInvoiceId)
    .reduce((sum, q) => round2(sum + (q.total ?? 0)), 0);

  const poTotal = purchaseOrders.length;
  const poPending = purchaseOrders.filter((p) => p.status === "PENDING" || p.status === "SUBMITTED" || p.status === "SENT" || p.status === "ORDERED").length;
  const poApproved = purchaseOrders.filter((p) => p.status === "APPROVED").length;
  const poCompleted = purchaseOrders.filter((p) => p.status === "RECEIVED" || isProjectCompleted(p.status)).length;

  // Business summary metrics
  const totalClients = clients.length;
  const activeClients = clients.filter((c: any) => !c.deletedAt && (c.status ? c.status === "ACTIVE" : true)).length;
  const newClientsThisMonth = clients.filter((c) => c.createdAt && new Date(c.createdAt) >= startOfMonth).length;

  const totalProjects = projects.length;
  const runningProjects = projects.filter((p) => p.status === "IN_PROGRESS" || p.status === "PLANNING").length;
  const completedProjects = projects.filter((p) => isProjectCompleted(p.status)).length;
  const startedProjectsThisMonth = projects.filter((p) => p.createdAt && new Date(p.createdAt) >= startOfMonth).length;
  const overdueProjects = projects.filter((p) => !isProjectCompleted(p.status) && p.dueDate && istDate(p.dueDate) < today).length;

  const totalTasks = tasks.length;
  const pendingTasks = tasks.filter((t) => t.status === "TODO").length;
  const inProgressTasks = tasks.filter((t) => t.status === "IN_PROGRESS").length;
  const completedTasks = tasks.filter((t) => isTaskDone(t.status)).length;
  const overdueTasks = tasks.filter((t) => !isTaskDone(t.status) && t.dueDate && istDate(t.dueDate) < today).length;

  const tasksDueToday = tasks.filter((t) => !isTaskDone(t.status) && t.dueDate && istDate(t.dueDate) === today).length;

  // Project health analytics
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

  let projectHealthOnTrack = 0;
  let projectHealthAtRisk = 0;
  let projectHealthDelayed = 0;
  let projectHealthCompleted = 0;

  const projectHealthProjects = projects;
  for (const p of projectHealthProjects) {
    const status = p.status ?? "";
    if (isProjectCompleted(status)) {
      projectHealthCompleted++;
      continue;
    }
    if (PROJECT_STALLED_STATUSES.includes(status)) {
      projectHealthDelayed++;
      continue;
    }

    const taskInfo = projectTasksMap[p.id] || { total: 0, incomplete: 0 };
    const hasIncompleteTasks = taskInfo.incomplete > 0;

    if (p.dueDate) {
      const diffDays = daysUntilDue(p.dueDate, today);

      if (diffDays < 0 || (diffDays <= 7 && hasIncompleteTasks)) {
        projectHealthAtRisk++;
      } else {
        projectHealthOnTrack++;
      }
    } else {
      projectHealthOnTrack++;
    }
  }

  // Invoices breakdown
  const isOverdue = (i: (typeof invoices)[number]) => isInvoiceOverdue(i, paidByInvoice.get(i.id) ?? 0, today);
  const invoicesAnalytics = {
    total: invoices.length,
    draft: invoices.filter((i) => i.status === "DRAFT").length,
    // Overdue follows the due date and the unpaid balance, so those invoices are not counted as merely "sent".
    sent: invoices.filter((i) => (i.status === "SENT" || i.status === "VIEWED") && !isOverdue(i)).length,
    paid: invoices.filter((i) => i.status === "PAID").length,
    overdue: invoices.filter(isOverdue).length,
    partiallyPaid: invoices.filter((i) => i.status === "PARTIALLY_PAID").length,
    cancelled: invoices.filter((i) => i.status === "CANCELLED").length,
    totalValue: invoices.reduce((sum, i) => sum + (i.total ?? 0), 0),
  };

  const quotationsAnalytics = {
    total: quotations.length,
    draft: quotations.filter((q) => q.status === "DRAFT").length,
    sent: quotations.filter((q) => q.status === "SENT").length,
    // The app uses two vocabularies for the same outcome (ACCEPTED / APPROVED, REJECTED / DECLINED), and converting a
    // quotation leaves it APPROVED with convertedInvoiceId set, so each count covers both words (FA-30).
    accepted: quotations.filter((q) => q.status === "ACCEPTED" || q.status === "APPROVED").length,
    rejected: quotations.filter((q) => q.status === "REJECTED" || q.status === "DECLINED").length,
    expired: quotations.filter((q) => q.status === "EXPIRED").length,
    converted: quotations.filter((q) => q.status === "CONVERTED" || Boolean(q.convertedInvoiceId)).length,
    totalValue: quotations.reduce((sum, q) => round2(sum + (q.total ?? 0)), 0),
  };

  const purchaseOrderAnalytics = {
    total: poTotal,
    draft: purchaseOrders.filter((p) => p.status === "DRAFT").length,
    pending: poPending,
    approved: poApproved,
    rejected: purchaseOrders.filter((p) => p.status === "REJECTED").length,
    completed: poCompleted,
    cancelled: purchaseOrders.filter((p) => p.status === "CANCELLED").length,
    totalValue: purchaseOrders.reduce((sum, p) => sum + (p.total ?? 0), 0),
  };

  // Lead Pipeline Stage Breakdown
  const pipelineStagesMap: Record<string, { stage: string; label: string; value: number; count: number }> = {
    LEAD: { stage: "LEAD", label: "New Lead", value: 0, count: 0 },
    CONTACTED: { stage: "CONTACTED", label: "Contacted", value: 0, count: 0 },
    DEMO_GIVEN: { stage: "DEMO_GIVEN", label: "Demo Given", value: 0, count: 0 },
    PROPOSAL_SENT: { stage: "PROPOSAL_SENT", label: "Proposal Sent", value: 0, count: 0 },
    NEGOTIATION: { stage: "NEGOTIATION", label: "Negotiation", value: 0, count: 0 },
    WON: { stage: "WON", label: "Won", value: 0, count: 0 },
    LOST: { stage: "LOST", label: "Lost", value: 0, count: 0 },
  };

  let totalPipelineValue = 0;
  for (const l of leads) {
    const val = l.value ?? 0;
    const stageStr = ((l as any).stage ?? (l as any).status ?? "LEAD").toUpperCase();
    // Won and lost deals are no longer "potential".
    if (stageStr !== "WON" && stageStr !== "LOST") totalPipelineValue += val;
    if (pipelineStagesMap[stageStr]) {
      pipelineStagesMap[stageStr].value += val;
      pipelineStagesMap[stageStr].count++;
    } else if (stageStr === "NEW" || stageStr === "NEW_LEAD") {
      pipelineStagesMap.LEAD.value += val;
      pipelineStagesMap.LEAD.count++;
    } else if (stageStr === "PROPOSAL") {
      pipelineStagesMap.PROPOSAL_SENT.value += val;
      pipelineStagesMap.PROPOSAL_SENT.count++;
    } else {
      pipelineStagesMap.LEAD.value += val;
      pipelineStagesMap.LEAD.count++;
    }
  }

  const pipelineStages = Object.values(pipelineStagesMap);

  // Monthly comparison indicators
  const projectsCompletedThisMonth = projects.filter((p) => isProjectCompleted(p.status) && p.updatedAt && new Date(p.updatedAt) >= startOfMonth).length;
  const invoicesGeneratedThisMonth = invoices.filter((i) => i.createdAt && new Date(i.createdAt) >= startOfMonth).length;
  const quotationsGeneratedThisMonth = quotations.filter((q) => q.createdAt && new Date(q.createdAt) >= startOfMonth).length;
  const purchaseOrdersCreatedThisMonth = purchaseOrders.filter((po) => po.createdAt && new Date(po.createdAt) >= startOfMonth).length;
  const tasksCompletedThisMonth = tasks.filter((t) => (isTaskDone(t.status)) && t.updatedAt && new Date(t.updatedAt) >= startOfMonth).length;

  // Upcoming Deadlines
  const upcomingDeadlines: any[] = [];
  const clientNameById = new Map(clients.map((c) => [c.id, c.companyName] as const));
    for (const p of projects) {
      if (p.dueDate && !isProjectCompleted(p.status)) {
        const d = new Date(p.dueDate);
        if (!isNaN(d.getTime())) {
          upcomingDeadlines.push({
            id: `project-${p.id}`,
            type: "project",
            title: p.name,
            date: d.toISOString(),
            status: p.status,
            overdue: istDate(d) < today,
            clientName: p.clientId ? clientNameById.get(p.clientId) ?? null : null,
            extraInfo: `Client: ${p.clientId ? clientNameById.get(p.clientId) ?? "Unknown client" : "Internal"}`,
          });
        }
      }
    }

    for (const t of tasks) {
      if (t.dueDate && !isTaskDone(t.status)) {
        const d = new Date(t.dueDate);
        if (!isNaN(d.getTime())) {
          upcomingDeadlines.push({
            id: `task-${t.id}`,
            type: "task",
            title: t.title,
            date: d.toISOString(),
            status: t.status,
            overdue: istDate(d) < today,
            extraInfo: `Priority: ${t.priority}`,
          });
        }
      }
    }

    for (const i of invoices) {
      const unpaid = toMoney(i.total) - (paidByInvoice.get(i.id) ?? 0) > 0;
      if (i.dueDate && unpaid && i.invoiceType !== "PROFORMA" && !["DRAFT", "PAID", "CANCELLED"].includes(i.status ?? "")) {
        const d = new Date(i.dueDate);
        if (!isNaN(d.getTime())) {
          upcomingDeadlines.push({
            id: `invoice-${i.id}`,
            type: "invoice",
            title: `Invoice #${i.number ?? i.id}`,
            date: d.toISOString(),
            status: i.status,
            overdue: isOverdue(i),
            extraInfo: `Amount: ₹${i.total ?? 0}`,
          });
        }
      }
    }

  upcomingDeadlines.sort((a, b) => {
    const da = new Date(a.date).getTime();
    const db = new Date(b.date).getTime();
    return (isNaN(da) ? 0 : da) - (isNaN(db) ? 0 : db);
  });

  // Quick Insights Generation
  const quickInsights: string[] = [];
  if (overdueProjects > 0) {
    quickInsights.push(`Attention required: ${overdueProjects} project(s) are currently overdue.`);
  } else {
    quickInsights.push("All active projects are progressing on schedule.");
  }

  if (invoicesAnalytics.overdue > 0) {
    quickInsights.push(`Follow-up needed: ${invoicesAnalytics.overdue} invoice(s) are overdue.`);
  }

  if (overdueTasks > 0) {
    quickInsights.push(`Workload alert: ${overdueTasks} task(s) are overdue.`);
  } else {
    quickInsights.push("No tasks are overdue.");
  }

  if (monthlyRevenue > prevMonthRevenue) {
    if (prevMonthRevenue > 0) {
      const pct = Math.round(((monthlyRevenue - prevMonthRevenue) / prevMonthRevenue) * 100);
      quickInsights.push(`Revenue increased by ${pct}% compared to last month!`);
    } else if (monthlyRevenue > 0) {
      quickInsights.push("Revenue increased compared to last month!");
    }
  } else if (monthlyRevenue < prevMonthRevenue && monthlyRevenue > 0) {
    quickInsights.push("Revenue is currently tracking lower than last month's performance.");
  }

  const adminTasksInReviewRows = await db
    .select({
      id: tasksTable.id,
      title: tasksTable.title,
      status: tasksTable.status,
      priority: tasksTable.priority,
      dueDate: tasksTable.dueDate,
      startDate: tasksTable.startDate,
      projectId: tasksTable.projectId,
      projectName: projectsTable.name,
      assigneeId: tasksTable.assigneeId,
      assigneeName: usersTable.name,
      description: tasksTable.description,
      deliverables: tasksTable.deliverables,
      notes: tasksTable.notes,
      assignmentNote: tasksTable.assignmentNote,
      updatedAt: tasksTable.updatedAt,
    })
    .from(tasksTable)
    .leftJoin(usersTable, eq(tasksTable.assigneeId, usersTable.id))
    .leftJoin(projectsTable, eq(tasksTable.projectId, projectsTable.id))
    .where(and(eq(tasksTable.status, "IN_REVIEW"), isNull(tasksTable.deletedAt)))
    .orderBy(desc(tasksTable.updatedAt));

  const adminReviewTaskIds = adminTasksInReviewRows.map((t) => t.id);
  const adminAttachments = adminReviewTaskIds.length > 0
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
          inArray(fileAttachmentsTable.entityId, adminReviewTaskIds),
        ))
    : [];
  const adminAttMap: Record<string, any[]> = {};
  for (const a of adminAttachments) {
    if (!adminAttMap[a.entityId]) adminAttMap[a.entityId] = [];
    adminAttMap[a.entityId].push(a);
  }

  const formattedAdminTasksInReview = adminTasksInReviewRows.map((t) => ({
    ...t,
    dueDate: toIso(t.dueDate),
    startDate: toIso(t.startDate),
    updatedAt: toIso(t.updatedAt),
    attachments: adminAttMap[t.id] || [],
  }));

  return {
    isEmployee: false,
    tasksInReview: formattedAdminTasksInReview,
    revenueCollected: {
      currentMonth: monthlyRevenue,
      totalCollected: totalCollected,
    },
    outstandingRevenue: outstanding,
    quotationValue: quotationValue,
    purchaseOrders: {
      total: poTotal,
      pending: poPending,
      approved: poApproved,
      completed: poCompleted,
    },
    projectHealth: {
      onTrack: projectHealthOnTrack,
      atRisk: projectHealthAtRisk,
      delayed: projectHealthDelayed,
      completed: projectHealthCompleted,
      total: projectHealthProjects.length,
    },
    businessSummary: {
      clients: {
        total: totalClients,
        active: activeClients,
        newThisMonth: newClientsThisMonth,
      },
      projects: {
        total: totalProjects,
        running: runningProjects,
        completed: completedProjects,
        startedThisMonth: startedProjectsThisMonth,
        overdue: overdueProjects,
      },
      tasks: {
        total: totalTasks,
        pending: pendingTasks,
        inProgress: inProgressTasks,
        inReview: formattedAdminTasksInReview.length,
        completed: completedTasks,
        overdue: overdueTasks,
        dueToday: tasksDueToday,
      }
    },
    invoiceAnalytics: invoicesAnalytics,
    quotationAnalytics: quotationsAnalytics,
    purchaseOrderAnalytics: purchaseOrderAnalytics,
    leadPipeline: {
      stages: pipelineStages,
      totalValue: totalPipelineValue,
    },
    thisMonthOverview: {
      projectsCreated: startedProjectsThisMonth,
      projectsCompleted: projectsCompletedThisMonth,
      clientsAdded: newClientsThisMonth,
      invoicesGenerated: invoicesGeneratedThisMonth,
      quotationsGenerated: quotationsGeneratedThisMonth,
      purchaseOrdersCreated: purchaseOrdersCreatedThisMonth,
      tasksCompleted: tasksCompletedThisMonth,
      revenueCollected: monthlyRevenue,
    },
    upcomingDeadlines: pickDeadlines(upcomingDeadlines),
    quickInsights,
  };
}
