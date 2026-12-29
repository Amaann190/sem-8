import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import crypto from "crypto";
import request from "supertest";
import app from "../../artifacts/api-server/src/app";
import { db, pool } from "@workspace/db";
import {
  clientsTable,
  contentPostsTable,
  employeeExpensesTable,
  invoicesTable,
  permissionsTable,
  projectsTable,
  tasksTable,
  userPermissionOverridesTable,
  usersTable,
} from "@workspace/db/schema";
import { asc, eq, inArray } from "drizzle-orm";
import { bearer, createUser } from "../security/helpers";
import { addDays, monthIST, startOfDayIST, todayIST } from "../../artifacts/api-server/src/lib/ist";
import {
  getAiBusinessInsights,
  getMonthlyBilling,
} from "../../artifacts/api-server/src/modules/ai/aiBusinessIntelligence";

/**
 * AI business insights: the figures of GET /api/ai-ops/insights and of the chat's billing reply.
 * Company-wide figures are checked as before/after differences or in a far-future month.
 */
describe("AI business insights figures", () => {
  const FULL = { invoices: true, expenses: true };
  const clientIds: string[] = [];
  const projectIds: string[] = [];
  const taskIds: string[] = [];
  const postIds: string[] = [];
  const userIds: string[] = [];
  const invoiceIds: string[] = [];
  const expenseIds: string[] = [];
  /** Only permission rows this file had to add itself. */
  const permissionIds: string[] = [];
  let spender = "";

  const today = todayIST();
  const overdueAt = new Date(startOfDayIST(today).getTime() - 1);

  async function addClient(values: Partial<typeof clientsTable.$inferInsert> = {}): Promise<string> {
    const [row] = await db
      .insert(clientsTable)
      .values({ companyName: `Insight Client ${crypto.randomUUID()}`, ...values })
      .returning({ id: clientsTable.id });
    clientIds.push(row.id);
    return row.id;
  }
  async function addProject(clientId: string | null, values: Partial<typeof projectsTable.$inferInsert> = {}): Promise<string> {
    const [row] = await db
      .insert(projectsTable)
      .values({ name: "Insight project", clientId, ...values })
      .returning({ id: projectsTable.id });
    projectIds.push(row.id);
    return row.id;
  }
  async function addTasks(rows: Array<Partial<typeof tasksTable.$inferInsert>>): Promise<void> {
    const out = await db
      .insert(tasksTable)
      .values(rows.map((r) => ({ title: "Insight task", ...r })))
      .returning({ id: tasksTable.id });
    taskIds.push(...out.map((r) => r.id));
  }
  async function addPosts(rows: Array<Partial<typeof contentPostsTable.$inferInsert>>): Promise<void> {
    const out = await db
      .insert(contentPostsTable)
      .values(rows.map((r) => ({ title: "Insight post", ...r })))
      .returning({ id: contentPostsTable.id });
    postIds.push(...out.map((r) => r.id));
  }
  async function addInvoices(rows: Array<Partial<typeof invoicesTable.$inferInsert>>): Promise<void> {
    const out = await db
      .insert(invoicesTable)
      .values(rows.map((r) => ({ status: "SENT", subtotal: r.total ?? 0, ...r })))
      .returning({ id: invoicesTable.id });
    invoiceIds.push(...out.map((r) => r.id));
  }
  async function addExpenses(rows: Array<Partial<typeof employeeExpensesTable.$inferInsert> & { amount: number }>): Promise<void> {
    const out = await db
      .insert(employeeExpensesTable)
      .values(rows.map((r) => ({ userId: spender, category: "TRAVEL", description: "Insight expense", spendDate: today, ...r })))
      .returning({ id: employeeExpensesTable.id });
    expenseIds.push(...out.map((r) => r.id));
  }
  async function addUser(values: Partial<typeof usersTable.$inferInsert> = {}): Promise<string> {
    const user = await createUser({ name: "Insight worker" });
    userIds.push(user.id);
    if (Object.keys(values).length) await db.update(usersTable).set(values).where(eq(usersTable.id, user.id));
    return user.id;
  }
  const healthOf = async (id: string) => (await getAiBusinessInsights(FULL)).clientHealth.find((c) => c.clientId === id);

  beforeAll(async () => {
    spender = await addUser();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    if (expenseIds.length) await db.delete(employeeExpensesTable).where(inArray(employeeExpensesTable.id, expenseIds));
    if (invoiceIds.length) await db.delete(invoicesTable).where(inArray(invoicesTable.id, invoiceIds));
    if (postIds.length) await db.delete(contentPostsTable).where(inArray(contentPostsTable.id, postIds));
    if (taskIds.length) await db.delete(tasksTable).where(inArray(tasksTable.id, taskIds));
    if (projectIds.length) await db.delete(projectsTable).where(inArray(projectsTable.id, projectIds));
    if (clientIds.length) await db.delete(clientsTable).where(inArray(clientsTable.id, clientIds));
    if (userIds.length) {
      await db.delete(userPermissionOverridesTable).where(inArray(userPermissionOverridesTable.userId, userIds));
      await db.delete(usersTable).where(inArray(usersTable.id, userIds));
    }
    if (permissionIds.length) await db.delete(permissionsTable).where(inArray(permissionsTable.id, permissionIds));
  });

  // -------------------------------------------------------------------------------------------
  // Client health
  // -------------------------------------------------------------------------------------------

  it("pin: the overdue count takes open tasks of live projects due before 00:00 IST today", async () => {
    const id = await addClient();
    const live = await addProject(id);
    const second = await addProject(id, { status: "COMPLETED" });
    const deleted = await addProject(id, { deletedAt: new Date() });
    const due = { projectId: live, dueDate: overdueAt };
    await addTasks([
      { ...due, status: "TODO" }, // counted
      { ...due, status: null }, // counted
      { ...due, status: "done" }, // counted: only the exact upper-case words close a task
      { projectId: second, dueDate: overdueAt, status: "IN_PROGRESS", approvalStatus: "REJECTED" }, // counted
      { ...due, status: "DONE" },
      { ...due, status: "COMPLETED" },
      { ...due, status: "CANCELLED" },
      { ...due, status: "TODO", deletedAt: new Date() },
      { projectId: live, dueDate: startOfDayIST(today), status: "TODO" }, // due today
      { projectId: live, dueDate: null, status: "TODO" },
      { projectId: deleted, dueDate: overdueAt, status: "TODO" },
      { projectId: null, dueDate: overdueAt, status: "TODO" },
    ]);
    const [row] = await db.select().from(clientsTable).where(eq(clientsTable.id, id));
    expect(await healthOf(id)).toEqual({
      clientId: id,
      companyName: row.companyName,
      overdueTasks: 4,
      revisionCount: 0,
      atRiskPosts72h: 0,
      riskLevel: "HIGH",
    });
  });

  it("pin: 1 or 2 overdue tasks are MEDIUM, 3 are HIGH, and a client without work is HEALTHY with zeros", async () => {
    const seen: Array<[number, string | undefined]> = [];
    for (const n of [0, 1, 2, 3]) {
      const id = await addClient();
      const projectId = await addProject(id);
      if (n) await addTasks(Array.from({ length: n }, () => ({ projectId, dueDate: overdueAt, status: "TODO" })));
      const health = await healthOf(id);
      seen.push([health?.overdueTasks ?? -1, health?.riskLevel]);
    }
    expect(seen).toEqual([[0, "HEALTHY"], [1, "MEDIUM"], [2, "MEDIUM"], [3, "HIGH"]]);
  });

  it("pin: a post is at risk from today up to the plain date three days ahead, unless it is approved or out", async () => {
    const id = await addClient();
    const last = addDays(today, 3);
    await addPosts([
      { clientId: id, scheduledAt: today, status: "IDEA" }, // counted
      { clientId: id, scheduledAt: `${today}T09:00`, status: null }, // counted
      { clientId: id, scheduledAt: last, status: "REJECTED" }, // counted
      { clientId: id, scheduledAt: `${last}T00:00`, status: "IDEA" }, // later than the plain date as text
      { clientId: id, scheduledAt: addDays(today, 4), status: "IDEA" },
      { clientId: id, scheduledAt: addDays(today, -1), status: "IDEA" },
      { clientId: id, scheduledAt: "", status: "IDEA" },
      { clientId: id, scheduledAt: null, status: "IDEA" },
      { clientId: id, scheduledAt: today, status: "ADMIN_APPROVED" },
      { clientId: id, scheduledAt: today, status: "SCHEDULED" },
      { clientId: id, scheduledAt: today, status: "PUBLISHED" },
      { clientId: id, scheduledAt: today, status: "POSTED" },
    ]);
    expect(await healthOf(id)).toMatchObject({ atRiskPosts72h: 3, revisionCount: 0, overdueTasks: 0, riskLevel: "HIGH" });

    const medium = await addClient();
    await addPosts([{ clientId: medium, scheduledAt: addDays(today, 1), status: "IDEA" }]);
    expect(await healthOf(medium)).toMatchObject({ atRiskPosts72h: 1, riskLevel: "MEDIUM" });

    const high = await addClient();
    await addPosts([1, 2].map((d) => ({ clientId: high, scheduledAt: addDays(today, d), status: "IDEA" })));
    expect(await healthOf(high)).toMatchObject({ atRiskPosts72h: 2, riskLevel: "HIGH" });
  });

  it("pin: a post in revision counts once whatever its date or status, 2 stay HEALTHY and 3 are HIGH", async () => {
    const id = await addClient();
    await addPosts([
      { clientId: id, needsRevision: "true", approvalStatus: "NEEDS_CHANGES", status: "POSTED" },
      { clientId: id, needsRevision: "true", approvalStatus: null },
      { clientId: id, needsRevision: "false", approvalStatus: "PENDING" },
      { clientId: id, needsRevision: null, approvalStatus: null },
    ]);
    expect(await healthOf(id)).toMatchObject({ revisionCount: 2, atRiskPosts72h: 0, riskLevel: "HEALTHY" });
    await addPosts([{ clientId: id, needsRevision: null, approvalStatus: "NEEDS_CHANGES", scheduledAt: "2020-01-01" }]);
    expect(await healthOf(id)).toMatchObject({ revisionCount: 3, atRiskPosts72h: 0, riskLevel: "HIGH" });
  });

  it("pin: only live ACTIVE clients (or ones with an empty status) are listed and counted in the 72-hour total", async () => {
    const before = await getAiBusinessInsights(FULL);
    const active = await addClient();
    const blank = await addClient({ status: "" });
    const paused = await addClient({ status: "PAUSED" });
    const deleted = await addClient({ deletedAt: new Date() });
    await addPosts([active, active, blank, paused, deleted, null].map((clientId) => ({ clientId, scheduledAt: today, status: "IDEA" })));
    const after = await getAiBusinessInsights(FULL);
    const listed = after.clientHealth.map((c) => c.clientId);
    expect(listed).toEqual(expect.arrayContaining([active, blank]));
    expect(listed).not.toContain(paused);
    expect(listed).not.toContain(deleted);
    expect(after.clientHealth.length - before.clientHealth.length).toBe(2);
    expect(after.bottleneckCount72h - before.bottleneckCount72h).toBe(3);
  });

  it("pin: every HIGH client is listed before every other client", async () => {
    const levels = (await getAiBusinessInsights(FULL)).clientHealth.map((c) => c.riskLevel === "HIGH");
    const highs = levels.filter(Boolean).length;
    expect(highs).toBeGreaterThan(0);
    expect(levels.slice(0, highs).every(Boolean)).toBe(true);
  });

  // -------------------------------------------------------------------------------------------
  // Capacity
  // -------------------------------------------------------------------------------------------

  it("pin: load counts open assigned tasks, 2 hours for a missing or zero estimate, over a 40 hour default week", async () => {
    const tenHours = await addUser({ capacityHoursPerWeek: 10 });
    const exactly85 = await addUser({ capacityHoursPerWeek: 10 });
    const noWeek = await addUser({ capacityHoursPerWeek: null });
    const zeroWeek = await addUser({ capacityHoursPerWeek: 0 });
    const portal = await addUser({ systemRole: "client", capacityHoursPerWeek: 1 });
    const left = await addUser({ isActive: false, capacityHoursPerWeek: 1 });
    const deletedProject = await addProject(null, { deletedAt: new Date() });
    await addTasks([
      { assigneeId: tenHours, estimatedHours: null, status: "TODO" },
      { assigneeId: tenHours, estimatedHours: 0, status: null },
      { assigneeId: tenHours, estimatedHours: 0.1, status: "BLOCKED" },
      { assigneeId: tenHours, estimatedHours: 5.7, status: "TODO", projectId: deletedProject },
      { assigneeId: tenHours, estimatedHours: 50, status: "DONE" },
      { assigneeId: tenHours, estimatedHours: 50, status: "COMPLETED" },
      { assigneeId: tenHours, estimatedHours: 50, status: "CANCELLED" },
      { assigneeId: tenHours, estimatedHours: 50, status: "TODO", deletedAt: new Date() },
      { assigneeId: null, coAssignees: [tenHours], estimatedHours: 50, status: "TODO" },
      { assigneeId: exactly85, estimatedHours: 8.5, status: "TODO" },
      { assigneeId: noWeek, estimatedHours: 36, status: "TODO" },
      { assigneeId: zeroWeek, estimatedHours: 44, status: "TODO" },
      { assigneeId: portal, estimatedHours: 50, status: "TODO" },
      { assigneeId: left, estimatedHours: 50, status: "TODO" },
    ]);
    const { overloadedEmployees } = await getAiBusinessInsights(FULL);
    const mine = overloadedEmployees.filter((e) => [tenHours, exactly85, noWeek, zeroWeek, portal, left].includes(e.userId));
    expect(mine).toEqual([
      { userId: zeroWeek, name: "Insight worker", activeTasks: 1, utilizationPct: 110 },
      { userId: tenHours, name: "Insight worker", activeTasks: 4, utilizationPct: 98 },
      { userId: noWeek, name: "Insight worker", activeTasks: 1, utilizationPct: 90 },
    ]);
    const pcts = overloadedEmployees.map((e) => e.utilizationPct);
    expect(pcts).toEqual([...pcts].sort((a, b) => b - a));
  });

  // -------------------------------------------------------------------------------------------
  // Billing
  // -------------------------------------------------------------------------------------------

  it("pin: billing takes issued tax invoices of the month and keeps currencies apart", async () => {
    const month = "2093-04";
    expect(await getMonthlyBilling(month)).toEqual({ month, count: 0, byCurrency: {} });
    const invoiceDate = "2093-04-10";
    await addInvoices([
      { invoiceDate, total: 0.1 },
      { invoiceDate, total: 0.2, currency: null },
      { invoiceDate, total: 1000.05, currency: "", status: "PAID" },
      { invoiceDate: "2093-04-30", total: 10, status: "", invoiceType: null },
      { invoiceDate, total: null },
      { invoiceDate, total: 250.5, currency: "USD" },
      { invoiceDate, total: 7, status: "DRAFT" },
      { invoiceDate, total: 7, status: null },
      { invoiceDate, total: 7, status: "CANCELLED" },
      { invoiceDate, total: 7, invoiceType: "PROFORMA" },
      { invoiceDate, total: 7, deletedAt: new Date() },
      { invoiceDate: "2093-05-01", total: 7 },
      { invoiceDate: "2093-03-31", total: 7, createdAt: new Date("2093-04-15T00:00:00Z") },
    ]);
    expect(await getMonthlyBilling(month)).toEqual({ month, count: 6, byCurrency: { INR: 1010.35, USD: 250.5 } });
  });

  it("pin: an invoice without a date is billed in the IST month it was created in", async () => {
    await addInvoices([
      { invoiceDate: null, total: 1, createdAt: new Date("2094-06-30T18:29:59.999Z") }, // 30 June 23:59 IST
      { invoiceDate: null, total: 2, createdAt: new Date("2094-06-30T18:30:00.000Z") }, // 1 July 00:00 IST
      { invoiceDate: "", total: 4, createdAt: new Date("2094-07-31T18:29:59.999Z") }, // 31 July 23:59 IST
      { invoiceDate: "", total: 8, createdAt: new Date("2094-07-31T18:30:00.000Z") }, // 1 August 00:00 IST
    ]);
    expect(await getMonthlyBilling("2094-06")).toEqual({ month: "2094-06", count: 1, byCurrency: { INR: 1 } });
    expect(await getMonthlyBilling("2094-07")).toEqual({ month: "2094-07", count: 2, byCurrency: { INR: 6 } });
    expect(await getMonthlyBilling("2094-08")).toEqual({ month: "2094-08", count: 1, byCurrency: { INR: 8 } });
  });

  // -------------------------------------------------------------------------------------------
  // Financial summary
  // -------------------------------------------------------------------------------------------

  it("pin: the month's billing (INR only) and spend, with deleted and rejected expenses included in the spend", async () => {
    const before = (await getAiBusinessInsights(FULL)).financials;
    const month = monthIST();
    const firstInstant = startOfDayIST(`${month}-01`);
    await addInvoices([
      { invoiceDate: `${month}-01`, total: 500.25 },
      { invoiceDate: `${month}-01`, total: 90, currency: "USD" },
    ]);
    await addExpenses([
      { amount: 100.5 },
      { amount: 20, status: "REJECTED" },
      { amount: 3, deletedAt: new Date() },
      { amount: 0.25, spendDate: "", createdAt: firstInstant },
      { amount: 1000, spendDate: "", createdAt: new Date(firstInstant.getTime() - 1) },
      { amount: 1000, spendDate: addDays(`${month}-01`, -1) },
      { amount: 1000, spendDate: addDays(`${month}-28`, 7) },
    ]);
    const after = (await getAiBusinessInsights(FULL)).financials;
    expect(Object.keys(after)).toEqual(["month", "billedThisMonth", "spentThisMonth", "netMarginEstimate"]);
    expect(after.month).toBe(month);
    expect(after.billedThisMonth! - before.billedThisMonth!).toBeCloseTo(500.25, 6);
    expect(after.spentThisMonth! - before.spentThisMonth!).toBeCloseTo(123.75, 6);
    expect(after.netMarginEstimate).toBe(after.billedThisMonth! - after.spentThisMonth!);
  });

  it("pin: a figure the viewer may not see is null, and so is the margin", async () => {
    const full = (await getAiBusinessInsights(FULL)).financials;
    expect((await getAiBusinessInsights({ invoices: true, expenses: false })).financials).toEqual({
      ...full, spentThisMonth: null, netMarginEstimate: null,
    });
    expect((await getAiBusinessInsights({ invoices: false, expenses: true })).financials).toEqual({
      ...full, billedThisMonth: null, netMarginEstimate: null,
    });
    expect((await getAiBusinessInsights({ invoices: false, expenses: false })).financials).toEqual({
      month: full.month, billedThisMonth: null, spentThisMonth: null, netMarginEstimate: null,
    });
  });

  it("pin: over HTTP a manager without expenses.view gets the billing but null for the spend", async () => {
    const manager = await createUser({ systemRole: "MANAGER", role: "MANAGER", allowedModules: ["invoices"] });
    userIds.push(manager.id);
    const added = await db
      .insert(permissionsTable)
      .values({ code: "expenses.view", name: "expenses.view", module: "expenses", action: "view" })
      .onConflictDoNothing({ target: permissionsTable.code })
      .returning({ id: permissionsTable.id });
    permissionIds.push(...added.map((p) => p.id));
    const [permission] = await db.select().from(permissionsTable).where(eq(permissionsTable.code, "expenses.view"));
    await db.insert(userPermissionOverridesTable).values({ userId: manager.id, permissionId: permission.id, effect: "DENY" });
    const res = await request(app).get("/api/ai-ops/insights").set(bearer(manager.token));
    expect(res.status).toBe(200);
    expect(Object.keys(res.body)).toEqual([
      "generatedAt", "clientHealth", "overloadedEmployees", "financials", "bottleneckCount72h",
    ]);
    const full = (await getAiBusinessInsights(FULL)).financials;
    expect(res.body.financials).toEqual({
      month: full.month, billedThisMonth: full.billedThisMonth, spentThisMonth: null, netMarginEstimate: null,
    });
  });

  // -------------------------------------------------------------------------------------------
  // New behaviour
  // -------------------------------------------------------------------------------------------

  /** Runs `fn` and returns the text of every query it sent. */
  async function queriesOf(fn: () => Promise<unknown>): Promise<string[]> {
    const spy = vi.spyOn(pool, "query");
    await fn();
    const texts = spy.mock.calls.map((call) => {
      const q = call[0] as unknown as string | { text: string };
      return typeof q === "string" ? q : q.text;
    });
    spy.mockRestore();
    return texts;
  }

  it("new: seven queries at most, no whole rows, and no money query for a viewer who may not see the figure", async () => {
    const all = await queriesOf(() => getAiBusinessInsights(FULL));
    expect(all).toHaveLength(7);
    expect(all.filter((q) => /"(script|description|password|line_items|brand_kit|activity_timeline)"/.test(q))).toEqual([]);

    const noExpenses = await queriesOf(() => getAiBusinessInsights({ invoices: true, expenses: false }));
    expect(noExpenses).toHaveLength(6);
    expect(noExpenses.some((q) => q.includes("employee_expenses"))).toBe(false);

    const noMoney = await queriesOf(() => getAiBusinessInsights({ invoices: false, expenses: false }));
    expect(noMoney).toHaveLength(5);
    expect(noMoney.some((q) => q.includes("employee_expenses") || q.includes('"invoices"'))).toBe(false);
  });

  it("new: clients enter the risk sort by creation date, then id", async () => {
    const createdAt = new Date("2001-01-01T00:00:00Z");
    await addClient({ createdAt: new Date("2001-01-02T00:00:00Z") });
    await addClient({ createdAt });
    await addClient({ createdAt });
    const { clientHealth } = await getAiBusinessInsights(FULL);
    const order = (
      await db.select({ id: clientsTable.id }).from(clientsTable).orderBy(asc(clientsTable.createdAt), asc(clientsTable.id))
    ).map((c) => c.id);
    const expected = [...clientHealth]
      .sort((a, b) => order.indexOf(a.clientId) - order.indexOf(b.clientId))
      .sort((a, b) => (a.riskLevel === "HIGH" ? -1 : b.riskLevel === "HIGH" ? 1 : 0));
    expect(clientHealth.map((c) => c.clientId)).toEqual(expected.map((c) => c.clientId));
  });

  it("new: people with the same load are listed by creation date", async () => {
    const newer = await addUser({ capacityHoursPerWeek: 1, createdAt: new Date("2001-01-02T00:00:00Z") });
    const older = await addUser({ capacityHoursPerWeek: 1, createdAt: new Date("2001-01-01T00:00:00Z") });
    await addTasks([newer, older].map((assigneeId) => ({ assigneeId, estimatedHours: 3, status: "TODO" })));
    const { overloadedEmployees } = await getAiBusinessInsights(FULL);
    expect(overloadedEmployees.map((e) => e.userId).filter((id) => id === newer || id === older)).toEqual([older, newer]);
  });

  it("new: billing lists currencies by the first invoice created in the month", async () => {
    const invoiceDate = "2095-04-10";
    await addInvoices([
      { invoiceDate, total: 1, currency: "INR", createdAt: new Date("2001-01-03T00:00:00Z") },
      { invoiceDate, total: 2, currency: "AED", createdAt: new Date("2001-01-02T00:00:00Z") },
      { invoiceDate, total: 3, currency: "USD", createdAt: new Date("2001-01-01T00:00:00Z") },
    ]);
    const { byCurrency } = await getMonthlyBilling("2095-04");
    expect(Object.entries(byCurrency)).toEqual([["USD", 3], ["AED", 2], ["INR", 1]]);
  });
});
