import { db } from "@workspace/db";
import {
  clientsTable,
  contentPostsTable,
  employeeExpensesTable,
  invoicesTable,
  projectsTable,
  tasksTable,
  usersTable,
} from "@workspace/db/schema";
import { eq, isNull } from "drizzle-orm";
import { addDays, istDate, todayIST } from "../../lib/ist";

export async function getAiBusinessInsights() {
  const [clients, projects, tasks, posts, users, invoices, expenses] = await Promise.all([
    db.select().from(clientsTable).where(isNull(clientsTable.deletedAt)),
    db.select().from(projectsTable).where(isNull(projectsTable.deletedAt)),
    db.select().from(tasksTable).where(isNull(tasksTable.deletedAt)),
    db.select().from(contentPostsTable),
    db.select().from(usersTable).where(eq(usersTable.isActive, true)),
    db.select().from(invoicesTable).where(isNull(invoicesTable.deletedAt)),
    db.select().from(employeeExpensesTable),
  ]);

  const now = new Date();
  // Business dates are IST calendar dates (review 5.2-12): "72 hours" is today plus three days.
  const todayStr = todayIST(now);
  const in72h = addDays(todayStr, 3);

  // 1. Client Health & Renewal Risk (deterministic)
  const activeClients = clients.filter((c) => !c.status || c.status === "ACTIVE");
  const clientHealth = activeClients.map((c) => {
    const cProjIds = new Set(projects.filter((p) => p.clientId === c.id).map((p) => p.id));
    const cTasks = tasks.filter((t) => t.projectId && cProjIds.has(t.projectId));
    const overdueCount = cTasks.filter(
      (t) => !["DONE", "COMPLETED", "CANCELLED"].includes(String(t.status || "")) && t.dueDate && new Date(t.dueDate) < now
    ).length;
    const cPosts = posts.filter((p) => p.clientId === c.id);
    const revisionCount = cPosts.filter((p) => p.needsRevision === "true" || p.approvalStatus === "NEEDS_CHANGES").length;
    const atRiskPosts72h = cPosts.filter(
      (p) =>
        p.scheduledAt &&
        p.scheduledAt >= todayStr &&
        p.scheduledAt <= in72h &&
        !["ADMIN_APPROVED", "SCHEDULED", "PUBLISHED", "POSTED"].includes(String(p.status || ""))
    ).length;

    const riskLevel =
      overdueCount >= 3 || atRiskPosts72h >= 2 || revisionCount >= 3
        ? "HIGH"
        : overdueCount >= 1 || atRiskPosts72h >= 1
        ? "MEDIUM"
        : "HEALTHY";

    return {
      clientId: c.id,
      companyName: c.companyName,
      overdueTasks: overdueCount,
      revisionCount,
      atRiskPosts72h,
      riskLevel,
    };
  });

  // 2. Capacity Forecast
  const nonClientUsers = users.filter((u) => String(u.systemRole || "").toUpperCase() !== "CLIENT");
  const overloadedEmployees = nonClientUsers
    .map((u) => {
      const active = tasks.filter(
        (t) => t.assigneeId === u.id && !["DONE", "COMPLETED", "CANCELLED"].includes(String(t.status || ""))
      );
      const estHrs = active.reduce((s, t) => s + (Number(t.estimatedHours) || 2), 0);
      const cap = Number(u.capacityHoursPerWeek) || 40;
      const pct = Math.round((estHrs / cap) * 100);
      return { userId: u.id, name: u.name, activeTasks: active.length, utilizationPct: pct };
    })
    .filter((e) => e.utilizationPct > 85)
    .sort((a, b) => b.utilizationPct - a.utilizationPct);

  // 3. Financial Summary (this month)
  const monthPrefix = todayStr.slice(0, 7);
  const monthInvoices = invoices.filter((i) => String(i.invoiceDate || (i.createdAt ? istDate(i.createdAt) : "")).startsWith(monthPrefix));
  const monthExpenses = expenses.filter((e) => String(e.spendDate || (e.createdAt ? istDate(e.createdAt) : "")).startsWith(monthPrefix));
  const billedThisMonth = monthInvoices.reduce((s, i) => s + (Number(i.total) || 0), 0);
  const spentThisMonth = monthExpenses.reduce((s, e) => s + (Number(e.amount) || 0), 0);

  return {
    generatedAt: now.toISOString(),
    clientHealth: clientHealth.sort((a, b) => (a.riskLevel === "HIGH" ? -1 : b.riskLevel === "HIGH" ? 1 : 0)),
    overloadedEmployees,
    financials: {
      month: monthPrefix,
      billedThisMonth,
      spentThisMonth,
      netMarginEstimate: billedThisMonth - spentThisMonth,
    },
    bottleneckCount72h: clientHealth.reduce((s, c) => s + c.atRiskPosts72h, 0),
  };
}
