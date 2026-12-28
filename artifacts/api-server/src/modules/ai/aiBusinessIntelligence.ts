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
import { MANAGER_DEFAULT_PERMISSIONS, getModulePermissions } from "@workspace/permissions";
import { addDays, istDate, monthIST, todayIST } from "../../lib/ist";
import { isManagerRole } from "../../middleware/auth";
import { resolveUserRbacPermissions } from "../../services/rbacService";

export interface FinanceAccess {
  invoices: boolean;
  expenses: boolean;
}

/** Which money figures a user may see, resolved like the permission middleware does (the chat bot has no request). */
export async function financeAccessFor(userId: string): Promise<FinanceAccess> {
  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, userId));
  if (!user || !user.isActive) return { invoices: false, expenses: false };
  if (user.systemRole === "SUPER_ADMIN" || user.role === "SUPER_ADMIN") return { invoices: true, expenses: true };
  const isManager = isManagerRole(user.systemRole) || isManagerRole(user.role) || Boolean(user.isDelegatedAdmin);
  const permissions = new Set<string>(getModulePermissions(user.allowedModules, { includeManage: isManager }));
  if (isManager) for (const p of MANAGER_DEFAULT_PERMISSIONS) permissions.add(p);
  const rbac = await resolveUserRbacPermissions(userId);
  for (const p of rbac.granted) permissions.add(p);
  for (const p of rbac.denied) permissions.delete(p);
  return { invoices: permissions.has("invoices.view"), expenses: permissions.has("expenses.view") };
}

/** This month's billing: issued tax invoices only (the GST ledger's rule), never added across currencies. */
export async function getMonthlyBilling(month: string = monthIST()) {
  const invoices = await db.select().from(invoicesTable).where(isNull(invoicesTable.deletedAt));
  const issued = invoices.filter(
    (i) =>
      !["DRAFT", "CANCELLED"].includes(i.status ?? "DRAFT") &&
      (i.invoiceType ?? "TAX_INVOICE") !== "PROFORMA" &&
      String(i.invoiceDate || (i.createdAt ? istDate(i.createdAt) : "")).startsWith(month),
  );
  const byCurrency: Record<string, number> = {};
  for (const i of issued) {
    const currency = i.currency || "INR";
    byCurrency[currency] = Math.round(((byCurrency[currency] ?? 0) + (Number(i.total) || 0)) * 100) / 100;
  }
  return { month, count: issued.length, byCurrency };
}

export async function getAiBusinessInsights(access: FinanceAccess) {
  const [clients, projects, tasks, posts, users, billing, expenses] = await Promise.all([
    db.select().from(clientsTable).where(isNull(clientsTable.deletedAt)),
    db.select().from(projectsTable).where(isNull(projectsTable.deletedAt)),
    db.select().from(tasksTable).where(isNull(tasksTable.deletedAt)),
    db.select().from(contentPostsTable),
    db.select().from(usersTable).where(eq(usersTable.isActive, true)),
    getMonthlyBilling(),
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
      (t) => !["DONE", "COMPLETED", "CANCELLED"].includes(String(t.status || "")) && t.dueDate && istDate(t.dueDate) < todayStr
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
  const monthExpenses = expenses.filter((e) => String(e.spendDate || (e.createdAt ? istDate(e.createdAt) : "")).startsWith(monthPrefix));
  // null = this viewer may not see the figure.
  const billedThisMonth = access.invoices ? billing.byCurrency.INR ?? 0 : null;
  const spentThisMonth = access.expenses ? monthExpenses.reduce((s, e) => s + (Number(e.amount) || 0), 0) : null;

  return {
    generatedAt: now.toISOString(),
    clientHealth: clientHealth.sort((a, b) => (a.riskLevel === "HIGH" ? -1 : b.riskLevel === "HIGH" ? 1 : 0)),
    overloadedEmployees,
    financials: {
      month: monthPrefix,
      billedThisMonth,
      spentThisMonth,
      netMarginEstimate: billedThisMonth !== null && spentThisMonth !== null ? billedThisMonth - spentThisMonth : null,
    },
    bottleneckCount72h: clientHealth.reduce((s, c) => s + c.atRiskPosts72h, 0),
  };
}
