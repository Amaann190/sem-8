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
import { and, asc, eq, isNotNull, isNull, lt, sql, type SQL } from "drizzle-orm";
import { MANAGER_DEFAULT_PERMISSIONS, getModulePermissions } from "@workspace/permissions";
import { addDays, monthIST, startOfDayIST, todayIST } from "../../lib/ist";
import { toMoney } from "../../lib/money";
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

/** "This text date falls in `month`"; a row without a date falls in the IST month it was created in. */
const inMonth = (dateText: SQL, createdAt: SQL, month: string) =>
  sql`COALESCE(NULLIF(${dateText}, ''), to_char(${createdAt} AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD')) LIKE ${`${month}%`}`;

/** A task that is not finished. A task without a status is open. */
const openTask = sql`COALESCE(${tasksTable.status}, '') NOT IN ('DONE', 'COMPLETED', 'CANCELLED')`;

/** This month's billing: issued tax invoices only (the GST ledger's rule), never added across currencies. */
export async function getMonthlyBilling(month: string = monthIST()) {
  const currency = sql<string>`COALESCE(NULLIF(${invoicesTable.currency}, ''), 'INR')`;
  const rows = await db
    .select({ currency, count: sql<number>`count(*)::int`, total: sql<string | null>`sum(${invoicesTable.total})` })
    .from(invoicesTable)
    .where(
      and(
        isNull(invoicesTable.deletedAt),
        sql`COALESCE(${invoicesTable.status}, 'DRAFT') NOT IN ('DRAFT', 'CANCELLED')`,
        sql`COALESCE(${invoicesTable.invoiceType}, 'TAX_INVOICE') <> 'PROFORMA'`,
        inMonth(sql`${invoicesTable.invoiceDate}`, sql`${invoicesTable.createdAt}`, month),
      ),
    )
    .groupBy(currency)
    .orderBy(sql`min(${invoicesTable.createdAt})`, currency);
  const byCurrency: Record<string, number> = {};
  let count = 0;
  for (const row of rows) {
    byCurrency[row.currency] = toMoney(row.total);
    count += row.count;
  }
  return { month, count, byCurrency };
}

export async function getAiBusinessInsights(access: FinanceAccess) {
  const now = new Date();
  // Business dates are IST calendar dates (review 5.2-12): "72 hours" is today plus three days.
  const todayStr = todayIST(now);
  const in72h = addDays(todayStr, 3);
  const monthPrefix = todayStr.slice(0, 7);
  // scheduled_at is text and compared by character code, whatever the database's own sort order is.
  const scheduledAt = sql`${contentPostsTable.scheduledAt} COLLATE "C"`;

  const [activeClients, overdueRows, postRows, users, openTasks, billing, monthExpenses] = await Promise.all([
    // The risk sort below depends on the order the clients arrive in.
    db
      .select({ id: clientsTable.id, companyName: clientsTable.companyName })
      .from(clientsTable)
      .where(and(isNull(clientsTable.deletedAt), sql`COALESCE(${clientsTable.status}, '') IN ('', 'ACTIVE')`))
      .orderBy(asc(clientsTable.createdAt), asc(clientsTable.id)),
    db
      .select({ clientId: projectsTable.clientId, overdue: sql<number>`count(*)::int` })
      .from(tasksTable)
      .innerJoin(projectsTable, eq(projectsTable.id, tasksTable.projectId))
      .where(
        and(
          isNull(tasksTable.deletedAt),
          isNull(projectsTable.deletedAt),
          isNotNull(projectsTable.clientId),
          openTask,
          lt(tasksTable.dueDate, startOfDayIST(todayStr)),
        ),
      )
      .groupBy(projectsTable.clientId),
    db
      .select({
        clientId: contentPostsTable.clientId,
        revisions: sql<number>`(count(*) FILTER (WHERE ${contentPostsTable.needsRevision} = 'true' OR ${contentPostsTable.approvalStatus} = 'NEEDS_CHANGES'))::int`,
        atRisk72h: sql<number>`(count(*) FILTER (WHERE ${scheduledAt} >= ${todayStr} AND ${scheduledAt} <= ${in72h}
          AND COALESCE(${contentPostsTable.status}, '') NOT IN ('ADMIN_APPROVED', 'SCHEDULED', 'PUBLISHED', 'POSTED')))::int`,
      })
      .from(contentPostsTable)
      .where(isNotNull(contentPostsTable.clientId))
      .groupBy(contentPostsTable.clientId),
    db
      .select({
        id: usersTable.id,
        name: usersTable.name,
        systemRole: usersTable.systemRole,
        capacityHoursPerWeek: usersTable.capacityHoursPerWeek,
      })
      .from(usersTable)
      .where(eq(usersTable.isActive, true))
      .orderBy(asc(usersTable.createdAt), asc(usersTable.id)),
    // Summed below, not in SQL: the column is `real`, and a SQL sum of it rounds differently.
    db
      .select({ assigneeId: tasksTable.assigneeId, estimatedHours: tasksTable.estimatedHours })
      .from(tasksTable)
      .where(and(isNull(tasksTable.deletedAt), isNotNull(tasksTable.assigneeId), openTask)),
    access.invoices ? getMonthlyBilling(monthPrefix) : null,
    access.expenses
      ? db
          .select({ amount: employeeExpensesTable.amount })
          .from(employeeExpensesTable)
          .where(inMonth(sql`${employeeExpensesTable.spendDate}`, sql`${employeeExpensesTable.createdAt}`, monthPrefix))
      : null,
  ]);

  // 1. Client Health & Renewal Risk (deterministic)
  const overdueByClient = new Map(overdueRows.map((r) => [r.clientId, r.overdue]));
  const postsByClient = new Map(postRows.map((r) => [r.clientId, r]));
  const clientHealth = activeClients.map((c) => {
    const overdueCount = overdueByClient.get(c.id) ?? 0;
    const revisionCount = postsByClient.get(c.id)?.revisions ?? 0;
    const atRiskPosts72h = postsByClient.get(c.id)?.atRisk72h ?? 0;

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
  const hoursByAssignee = new Map<string | null, Array<number | null>>();
  for (const t of openTasks) {
    const hours = hoursByAssignee.get(t.assigneeId);
    if (hours) hours.push(t.estimatedHours);
    else hoursByAssignee.set(t.assigneeId, [t.estimatedHours]);
  }
  const nonClientUsers = users.filter((u) => String(u.systemRole || "").toUpperCase() !== "CLIENT");
  const overloadedEmployees = nonClientUsers
    .map((u) => {
      const active = hoursByAssignee.get(u.id) ?? [];
      const estHrs = active.reduce<number>((s, h) => s + (Number(h) || 2), 0);
      const cap = Number(u.capacityHoursPerWeek) || 40;
      const pct = Math.round((estHrs / cap) * 100);
      return { userId: u.id, name: u.name, activeTasks: active.length, utilizationPct: pct };
    })
    .filter((e) => e.utilizationPct > 85)
    .sort((a, b) => b.utilizationPct - a.utilizationPct);

  // 3. Financial Summary (this month)
  // null = this viewer may not see the figure.
  const billedThisMonth = billing ? billing.byCurrency.INR ?? 0 : null;
  const spentThisMonth = monthExpenses ? monthExpenses.reduce((s, e) => s + (Number(e.amount) || 0), 0) : null;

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
