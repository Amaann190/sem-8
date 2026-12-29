// Dashboard statistics, project health and recent activity: the figures stay the same while less data is read.
// Company-wide figures are compared before and after, because the test files share one database.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { eq, inArray } from "drizzle-orm";
import { db, pool } from "@workspace/db";
import {
  clientsTable, fileAttachmentsTable, invoicesTable, leadsTable, leaveRequestsTable, paymentsTable, permissionsTable, projectsTable,
  purchaseOrdersTable, quotationsTable, tasksTable, userPermissionOverridesTable, usersTable,
} from "@workspace/db/schema";
import app from "../../artifacts/api-server/src/app";
import { addDays, monthIST, startOfDayIST, todayIST } from "../../artifacts/api-server/src/lib/ist";
import { bearer, createRoot, createUser, type SeededUser } from "../security/helpers";

const today = todayIST();
const monthStart = startOfDayIST(`${monthIST()}-01`);
const prevMonthStart = startOfDayIST(`${monthIST(addDays(`${monthIST()}-01`, -1))}-01`);
const justBefore = (d: Date) => new Date(d.getTime() - 1);
const dayStart = (offset: number) => startOfDayIST(addDays(today, offset));
const OLD = new Date("2020-01-15T06:00:00Z");
/** Distinct creation times in the order of the calls. */
let tick = 0;
const nextCreated = () => new Date(OLD.getTime() + ++tick * 60_000);

const made = { users: [] as string[], clients: [] as string[], projects: [] as string[], tasks: [] as string[], invoices: [] as string[], quotations: [] as string[], orders: [] as string[], leads: [] as string[], files: [] as string[] };
let root: SeededUser;

async function user(opts: Parameters<typeof createUser>[0] = {}) {
  const u = await createUser({ systemRole: "EMPLOYEE", ...opts });
  made.users.push(u.id);
  return u;
}
async function client(values: Partial<typeof clientsTable.$inferInsert> = {}) {
  const [row] = await db.insert(clientsTable).values({ companyName: "Perf Dash Client", createdAt: OLD, ...values }).returning();
  made.clients.push(row.id);
  return row.id;
}
async function project(name: string, values: Partial<typeof projectsTable.$inferInsert> = {}) {
  const [row] = await db.insert(projectsTable).values({ name, status: "IN_PROGRESS", createdAt: nextCreated(), updatedAt: OLD, ...values }).returning();
  made.projects.push(row.id);
  return row.id;
}
async function task(title: string, values: Partial<typeof tasksTable.$inferInsert> = {}) {
  const [row] = await db.insert(tasksTable).values({ title, createdAt: nextCreated(), updatedAt: OLD, ...values }).returning();
  made.tasks.push(row.id);
  return row.id;
}
async function invoice(total: number, values: Partial<typeof invoicesTable.$inferInsert> = {}) {
  const [row] = await db.insert(invoicesTable).values({ subtotal: total, total, status: "SENT", createdAt: OLD, ...values }).returning();
  made.invoices.push(row.id);
  return row.id;
}
async function quotation(total: number, values: Partial<typeof quotationsTable.$inferInsert> = {}) {
  const [row] = await db.insert(quotationsTable).values({ subtotal: total, total, createdAt: OLD, ...values }).returning();
  made.quotations.push(row.id);
}
async function order(total: number, values: Partial<typeof purchaseOrdersTable.$inferInsert> = {}) {
  const [row] = await db.insert(purchaseOrdersTable).values({ subtotal: total, total, createdAt: OLD, ...values }).returning();
  made.orders.push(row.id);
}
async function lead(stage: string, value: number | null, values: Partial<typeof leadsTable.$inferInsert> = {}) {
  const [row] = await db.insert(leadsTable).values({ title: `Perf ${stage}`, stage, value, ...values }).returning();
  made.leads.push(row.id);
}
/** Gives one user a permission that the account does not have by its sections. */
async function allow(userId: string, code: string) {
  const [module, action] = code.split(".");
  await db.insert(permissionsTable).values({ code, name: code, module, action }).onConflictDoNothing({ target: permissionsTable.code });
  const [perm] = await db.select({ id: permissionsTable.id }).from(permissionsTable).where(eq(permissionsTable.code, code));
  await db.insert(userPermissionOverridesTable).values({ userId, permissionId: perm.id, effect: "ALLOW" });
}

async function get(u: SeededUser, path: string) {
  const res = await request(app).get(`/api/dashboard${path}`).set(bearer(u.token));
  expect(res.status, res.text).toBe(200);
  return res.body;
}
const stats = (u: SeededUser = root) => get(u, "/stats");
/** Every number in `after` minus the same number in `before`; zero differences are left out. */
function changed(before: any, after: any): any {
  const out: any = {};
  for (const [key, value] of Object.entries(after)) {
    if (typeof value === "number") {
      const diff = Math.round((value - before[key]) * 100) / 100;
      if (diff !== 0) out[key] = diff;
    } else if (value && typeof value === "object" && !Array.isArray(value)) {
      const inner = changed(before[key], value);
      if (Object.keys(inner).length) out[key] = inner;
    }
  }
  return out;
}
const byTitle = (list: any[], key = "title") => Object.fromEntries(list.map((x) => [x[key], x]));

beforeAll(async () => {
  root = await createRoot();
  made.users.push(root.id);
});

afterAll(async () => {
  const remove = async (table: any, column: any, ids: string[]) => { if (ids.length) await db.delete(table).where(inArray(column, ids)); };
  await remove(fileAttachmentsTable, fileAttachmentsTable.id, made.files);
  await remove(paymentsTable, paymentsTable.invoiceId, made.invoices);
  await remove(quotationsTable, quotationsTable.id, made.quotations);
  await remove(purchaseOrdersTable, purchaseOrdersTable.id, made.orders);
  await remove(invoicesTable, invoicesTable.id, made.invoices);
  await remove(leadsTable, leadsTable.id, made.leads);
  await remove(tasksTable, tasksTable.id, made.tasks);
  await remove(projectsTable, projectsTable.id, made.projects);
  await remove(clientsTable, clientsTable.id, made.clients);
  await remove(leaveRequestsTable, leaveRequestsTable.userId, made.users);
  await remove(userPermissionOverridesTable, userPermissionOverridesTable.userId, made.users);
  for (const id of made.users) await db.delete(usersTable).where(eq(usersTable.id, id)).catch(() => {});
});

describe("GET /dashboard/stats for an employee", () => {
  let me: SeededUser;
  let bare: SeededUser;
  let other: SeededUser;
  let body: any;
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    me = await user({ name: "Perf Employee", allowedModules: ["tasks", "projects", "leaves"] });
    bare = await user({ name: "Perf Bare" });
    other = await user({ name: "Perf Other" });
    const goneClient = await client({ deletedAt: new Date() });

    ids.created = await project("Created by me", { createdBy: me.id, dueDate: dayStart(3) });
    ids.assigned = await project("Assigned to me", { assignedTo: me.id, status: "COMPLETED", dueDate: dayStart(-3), assignmentStatus: "ACCEPTED", assignmentDescription: "Do it", assignmentActionAt: OLD });
    ids.third = await project("Through a task");
    ids.co = await project("Through a co-assigned task", { status: null, dueDate: justBefore(dayStart(0)) });
    ids.pending = await project("Only a pending task");
    ids.request = await project("Only a request");
    ids.gone = await project("Client deleted", { clientId: goneClient, createdBy: me.id });
    ids.foreign = await project("Not mine", { createdBy: other.id, assignedTo: other.id, coAssignees: [me.id] });

    await task("Mine done", { assigneeId: me.id, projectId: ids.third, status: "DONE" });
    await task("Someone else open", { assigneeId: other.id, projectId: ids.third, approvalStatus: "PENDING" });
    await task("Nobody open", { projectId: ids.third, status: null });
    await task("Deleted in project", { projectId: ids.third, status: "DONE", deletedAt: new Date() });
    await task("Co-assigned", { assigneeId: other.id, coAssignees: [other.id, me.id], projectId: ids.co, status: "IN_PROGRESS", approvalStatus: "APPROVED", dueDate: dayStart(0) });
    await task("Mine modified", { assigneeId: me.id, approvalStatus: "MODIFIED", dueDate: justBefore(dayStart(0)), priority: "HIGH" });
    await task("Mine pending", { assigneeId: me.id, approvalStatus: "PENDING", projectId: ids.pending, dueDate: dayStart(-5) });
    await task("Mine rejected", { assigneeId: me.id, approvalStatus: "REJECTED", projectId: ids.pending });
    await task("Mine, client deleted", { assigneeId: me.id, projectId: ids.gone, status: "COMPLETED", dueDate: dayStart(-9) });
    await task("Mine late today", { assigneeId: me.id, approvalStatus: "", dueDate: justBefore(dayStart(1)) });
    await task("Mine tomorrow", { assigneeId: me.id, dueDate: dayStart(1), status: "IN_REVIEW" });
    await task("Mine deleted", { assigneeId: me.id, deletedAt: new Date(), projectId: ids.foreign });

    await task("Asked pending", { requestedBy: me.id, approvalStatus: "PENDING", projectId: ids.request, requestedAt: OLD, dueDate: dayStart(2) });
    await task("Asked rejected", { requestedBy: me.id, approvalStatus: "REJECTED", rejectionReason: "No", projectId: ids.gone, createdAt: OLD });
    await task("Asked modified", { requestedBy: me.id, approvalStatus: "MODIFIED", projectId: ids.created, approvedAt: OLD });
    await task("Asked approved", { requestedBy: me.id, approvalStatus: "APPROVED", assigneeId: other.id });
    await task("Asked and deleted", { requestedBy: me.id, approvalStatus: "PENDING", deletedAt: new Date() });

    await task("Bare task", { assigneeId: bare.id, projectId: ids.foreign });
    await task("Bare request", { requestedBy: bare.id, approvalStatus: "PENDING", projectId: ids.foreign });
    await db.insert(leaveRequestsTable).values([
      { userId: me.id, type: "CASUAL", startDate: addDays(today, 4), endDate: addDays(today, 5) },
      { userId: me.id, type: "SICK", startDate: addDays(today, -2), endDate: today, status: "APPROVED" },
      { userId: me.id, type: "SICK", startDate: addDays(today, -4), endDate: addDays(today, -1), status: "APPROVED" },
      { userId: me.id, type: "EARNED", startDate: addDays(today, 6), endDate: addDays(today, 6), status: "REJECTED" },
    ]);
    body = await stats(me);
  });

  it("pin: the summary counts own and co-assigned active tasks and own requests", () => {
    expect(body).toMatchObject({ isEmployee: true, employeeName: "Perf Employee", isManager: false, tasksInReview: [] });
    expect(body.employeeSummary).toEqual({
      totalAssignedTasks: 6, tasksDueToday: 2, overdueTasks: 1, projectsAssignedToMe: 4, pendingTaskRequests: 1,
      approvedRequests: 2, approvedTasks: 6, runningTasks: 1, completedTasks: 2, rejectedRequests: 1, tasksInReview: 0,
    });
    expect(Object.keys(body).sort()).toEqual(["assignedProjects", "employeeName", "employeeSummary", "isEmployee", "isManager", "myTaskRequests", "myTasks", "tasksInReview", "upcomingDeadlines"]);
  });

  it("pin: own tasks leave out pending, rejected and deleted ones and name the project of a deleted client", () => {
    const tasks = byTitle(body.myTasks);
    expect(Object.keys(tasks).sort()).toEqual(["Co-assigned", "Mine done", "Mine late today", "Mine modified", "Mine tomorrow", "Mine, client deleted"]);
    expect(tasks["Mine modified"]).toEqual({
      id: expect.any(String), title: "Mine modified", status: "TODO", priority: "HIGH", dueDate: justBefore(dayStart(0)).toISOString(), projectName: "Direct Assignment",
    });
    expect(tasks["Mine done"]).toMatchObject({ projectName: "Through a task", dueDate: null });
    expect(tasks["Mine, client deleted"].projectName).toBe("Client deleted");
  });

  it("pin: my projects are those I created, own or work in, with the completion of everybody's tasks", () => {
    const projects = byTitle(body.assignedProjects, "name");
    expect(Object.fromEntries(Object.entries(projects).map(([name, p]: any) => [name, p.completion]))).toEqual({
      "Created by me": 0, "Assigned to me": 100, "Through a task": 33, "Through a co-assigned task": 0,
    });
    expect(projects["Assigned to me"]).toEqual({
      id: ids.assigned, name: "Assigned to me", status: "COMPLETED", priority: "MEDIUM", dueDate: dayStart(-3).toISOString(), assignedTo: me.id,
      assignmentStatus: "ACCEPTED", assignmentDescription: "Do it", rejectionReason: null, assignmentActionAt: OLD.toISOString(), completion: 100,
    });
  });

  it("pin: a request names its project also when the project is not mine, but not when its client is deleted", () => {
    const requests = byTitle(body.myTaskRequests);
    expect(Object.fromEntries(Object.entries(requests).map(([title, r]: any) => [title, r.projectName]))).toEqual({
      "Asked pending": "Only a request", "Asked rejected": "Direct Request", "Asked modified": "Created by me", "Asked approved": "Direct Request",
    });
    expect(requests["Asked rejected"]).toEqual({
      id: expect.any(String), title: "Asked rejected", status: "TODO", priority: "MEDIUM", dueDate: null, approvalStatus: "REJECTED", rejectionReason: "No",
      requestedAt: OLD.toISOString(), approvedAt: null, projectName: "Direct Request",
    });
    expect(requests["Asked modified"].approvedAt).toBe(OLD.toISOString());
  });

  it("pin: overdue work comes first, then tasks, projects and leave in date order", () => {
    expect(body.upcomingDeadlines.map((d: any) => [d.title, d.overdue])).toEqual([
      ["Mine modified", true], ["Through a co-assigned task", true], ["Personal Leave Request", false], ["Co-assigned", false],
      ["Mine late today", false], ["Mine tomorrow", false], ["Created by me", false], ["Personal Leave Request", false],
    ]);
    expect(body.upcomingDeadlines[0]).toEqual({
      id: expect.stringMatching(/^task-/), type: "task", title: "Mine modified", date: justBefore(dayStart(0)).toISOString(), status: "TODO", overdue: true, extraInfo: "Priority: HIGH",
    });
    expect(body.upcomingDeadlines[1]).toMatchObject({ id: `project-${ids.co}`, type: "project", extraInfo: "Status: null" });
    expect(body.upcomingDeadlines[7]).toMatchObject({ type: "leave", extraInfo: "CASUAL (PENDING)" });
  });

  it("pin: without the projects section the task still names its project, the request does not, and no project is listed", async () => {
    const res = await stats(bare);
    expect(res.myTasks.map((t: any) => t.projectName)).toEqual(["Not mine"]);
    expect(res.myTaskRequests.map((t: any) => t.projectName)).toEqual(["Direct Request"]);
    expect(res.assignedProjects).toEqual([]);
    expect(res.employeeSummary.projectsAssignedToMe).toBe(0);
  });

  it("pin: an employee without any work gets empty lists", async () => {
    const res = await stats(await user({ name: "Perf Empty", allowedModules: ["projects"] }));
    expect(res).toMatchObject({ assignedProjects: [], myTasks: [], myTaskRequests: [], upcomingDeadlines: [] });
    expect(Object.values(res.employeeSummary).every((n) => n === 0)).toBe(true);
  });

  it("pin: a manager also sees every live task in review with its files, newest change first", async () => {
    const manager = await user({ name: "Perf Manager", systemRole: "PROJECT_MANAGER" });
    const older = await task("Review older", { status: "IN_REVIEW", assigneeId: other.id, projectId: ids.gone, updatedAt: new Date("2099-01-01T00:00:00Z"), notes: "n" });
    const newer = await task("Review newer", { status: "IN_REVIEW", updatedAt: new Date("2099-01-02T00:00:00Z") });
    await task("Review deleted", { status: "IN_REVIEW", updatedAt: new Date("2099-01-03T00:00:00Z"), deletedAt: new Date() });
    const files = await db.insert(fileAttachmentsTable).values([
      { entityType: "task", entityId: older, filename: "a.pdf", url: "/a.pdf" },
      { entityType: "project", entityId: older, filename: "b.pdf", url: "/b.pdf" },
    ] as any).returning();
    made.files.push(...files.map((f) => f.id));
    const res = await stats(manager);
    expect(res.isManager).toBe(true);
    expect(res.tasksInReview.slice(0, 2).map((t: any) => t.id)).toEqual([newer, older]);
    expect(res.employeeSummary.tasksInReview).toBe(res.tasksInReview.length);
    expect(res.tasksInReview[1]).toEqual({
      id: older, title: "Review older", status: "IN_REVIEW", priority: "MEDIUM", dueDate: null, startDate: null, projectId: ids.gone, projectName: "Client deleted",
      assigneeId: other.id, assigneeName: "Perf Other", description: null, deliverables: null, notes: "n", assignmentNote: null, updatedAt: "2099-01-01T00:00:00.000Z",
      attachments: [{ id: files[0].id, entityId: older, filename: "a.pdf", url: "/a.pdf", createdAt: expect.any(String) }],
    });
    expect((await stats()).tasksInReview).toEqual(res.tasksInReview);
  });

  it("pin: shows at most ten deadlines and keeps the oldest overdue ones", async () => {
    const busy = await user({ name: "Perf Busy" });
    for (let i = 12; i >= 1; i--) await task(`Late ${i}`, { assigneeId: busy.id, dueDate: dayStart(-20 + i) });
    const titles = async () => (await stats(busy)).upcomingDeadlines.map((d: any) => d.title);
    expect(await titles()).toEqual(Array.from({ length: 10 }, (_, i) => `Late ${i + 1}`));
    for (let i = 1; i <= 3; i++) await task(`Next ${i}`, { assigneeId: busy.id, dueDate: dayStart(i) });
    expect(await titles()).toEqual([...Array.from({ length: 7 }, (_, i) => `Late ${i + 1}`), "Next 1", "Next 2", "Next 3"]);
  });
});

describe("GET /dashboard/stats for the Super Admin", () => {
  it("pin: client, project and task counts, project health and this month's figures", async () => {
    const before = await stats();
    const live = await client({ createdAt: monthStart });
    await client({ status: "CLOSED", createdAt: justBefore(monthStart) });
    const gone = await client({ deletedAt: new Date(), createdAt: monthStart });

    await project("Planning, due in 7, all done", { status: "PLANNING", dueDate: dayStart(7), clientId: live, createdAt: monthStart });
    const allDone = made.projects.at(-1)!;
    const open7 = await project("Due in 7, open work", { dueDate: justBefore(dayStart(8)) });
    const open8 = await project("Due in 8, open work", { dueDate: dayStart(8) });
    await project("Late", { status: null, dueDate: justBefore(dayStart(0)), createdAt: justBefore(monthStart) });
    await project("Due today, no work", { status: "NOT_STARTED", dueDate: dayStart(0) });
    await project("No due date", { status: "PLANNING" });
    await project("Held and late", { status: "ON_HOLD", dueDate: dayStart(-4) });
    await project("Cancelled", { status: "CANCELLED" });
    await project("Finished this month, late", { status: "COMPLETED", dueDate: dayStart(-4), updatedAt: monthStart });
    await project("Finished before", { status: "COMPLETED", updatedAt: justBefore(monthStart) });
    const hidden = await project("Client deleted", { clientId: gone, createdAt: monthStart, dueDate: dayStart(-4) });

    await task("a", { projectId: allDone, status: "DONE", updatedAt: monthStart });
    await task("b", { projectId: allDone, status: "COMPLETED", updatedAt: justBefore(monthStart), dueDate: dayStart(-2) });
    await task("c", { projectId: allDone, status: "TODO", deletedAt: new Date(), dueDate: dayStart(-2) });
    await task("d", { projectId: open7, status: "TODO", dueDate: dayStart(0), updatedAt: monthStart });
    await task("e", { projectId: open8, status: null, dueDate: justBefore(dayStart(0)) });
    await task("f", { status: "IN_PROGRESS", dueDate: justBefore(dayStart(1)) });
    await task("g", { status: "IN_REVIEW", dueDate: dayStart(1), approvalStatus: "REJECTED" });
    await task("h", { status: "SOMETHING", dueDate: justBefore(dayStart(0)) });
    await task("i", { status: "TODO", projectId: hidden, dueDate: dayStart(0) });
    await task("j", { status: "IN_REVIEW", projectId: hidden, dueDate: dayStart(-1) });

    expect(changed(before, await stats())).toEqual({
      projectHealth: { onTrack: 4, atRisk: 2, delayed: 2, completed: 2, total: 10 },
      businessSummary: {
        clients: { total: 2, active: 1, newThisMonth: 1 },
        projects: { total: 10, running: 4, completed: 2, startedThisMonth: 1, overdue: 2 },
        // "In review" also counts the task of the deleted client; the other counts do not.
        tasks: { total: 7, pending: 1, inProgress: 1, inReview: 2, completed: 2, overdue: 2, dueToday: 2 },
      },
      thisMonthOverview: { projectsCreated: 1, projectsCompleted: 1, clientsAdded: 1, tasksCompleted: 1 },
    });
    expect((await stats()).tasksInReview.find((t: any) => t.title === "j")?.projectName).toBe("Client deleted");
  });

  it("pin: invoices, quotations, purchase orders and leads", async () => {
    const before = await stats();
    await invoice(100, { status: "DRAFT", dueDate: addDays(today, -5), createdAt: monthStart });
    await invoice(200.1, { status: "SENT", dueDate: today, createdAt: justBefore(monthStart) });
    await invoice(300.2, { status: "VIEWED", dueDate: addDays(today, -1) });
    await invoice(400, { status: "PAID", dueDate: addDays(today, -1) });
    const covered = await invoice(500, { status: "PAID", dueDate: addDays(today, -1) });
    const part = await invoice(600, { status: "PARTIALLY_PAID", dueDate: addDays(today, 9) });
    await invoice(700, { status: "CANCELLED", dueDate: addDays(today, -1) });
    await invoice(800, { status: "SENT", invoiceType: "PROFORMA", dueDate: addDays(today, -1) });
    await invoice(900, { status: "OVERDUE", dueDate: null });
    await invoice(1000, { deletedAt: new Date() });
    const converted = await invoice(50, { status: null, invoiceType: null });
    await db.insert(paymentsTable).values([
      { invoiceId: covered, amount: 450, tdsAmount: 50, paymentDate: OLD },
      { invoiceId: part, amount: 100.1, paymentDate: OLD },
      { invoiceId: part, amount: 0.2, tdsAmount: null, paymentDate: OLD },
    ]);

    await quotation(10.1, { status: "DRAFT" });
    await quotation(20.2, { status: "SENT", createdAt: monthStart });
    await quotation(30, { status: "SENT", convertedInvoiceId: converted });
    await quotation(40, { status: "ACCEPTED", createdAt: justBefore(monthStart) });
    await quotation(50, { status: "APPROVED", convertedInvoiceId: converted });
    await quotation(60, { status: "REJECTED" });
    await quotation(70, { status: "DECLINED" });
    await quotation(80, { status: "EXPIRED" });
    await quotation(90, { status: "CONVERTED" });
    await quotation(99, { status: "SENT", deletedAt: new Date(), createdAt: monthStart });

    for (const status of ["DRAFT", "PENDING", "SUBMITTED", "SENT", "ORDERED", "APPROVED", "REJECTED", "RECEIVED", "COMPLETED", "CANCELLED", null]) await order(1.1, { status });
    await order(5, { status: "APPROVED", deletedAt: new Date() });
    await order(7, { status: "APPROVED", createdAt: monthStart });

    const after = await stats();
    expect(changed(before, after)).toEqual({
      revenueCollected: { totalCollected: 600.3 },
      // 200.10 + 300.20 + 400 + 499.70 + 900 + 50
      outstandingRevenue: 2350,
      quotationValue: 20.2,
      purchaseOrders: { total: 12, pending: 4, approved: 2, completed: 2 },
      invoiceAnalytics: { total: 10, draft: 1, sent: 2, paid: 1, overdue: 3, partiallyPaid: 1, cancelled: 1, totalValue: 4550.3 },
      quotationAnalytics: { total: 9, draft: 1, sent: 2, accepted: 2, rejected: 2, expired: 1, converted: 3, totalValue: 450.3 },
      purchaseOrderAnalytics: { total: 12, draft: 1, pending: 4, approved: 2, rejected: 1, completed: 2, cancelled: 1, totalValue: 19.1 },
      thisMonthOverview: { invoicesGenerated: 1, quotationsGenerated: 1, purchaseOrdersCreated: 1 },
    });
  });

  it("pin: the lead stages, with old and unknown names", async () => {
    const before = await stats();
    await lead("NEW", 1);
    await lead("new_lead", 2);
    await lead("LEAD", null);
    await lead("Unknown stage", 4);
    await lead("PROPOSAL", 8);
    await lead("PROPOSAL_SENT", 16.5);
    await lead("CONTACTED", 32);
    await lead("DEMO_GIVEN", 64);
    await lead("NEGOTIATION", 128, { deletedAt: new Date() });
    await lead("WON", 256);
    await lead("LOST", 512);
    const after = await stats();
    expect(after.leadPipeline.stages.map((s: any, i: number) => {
      const old = before.leadPipeline.stages[i];
      return [s.stage, s.label, s.count - old.count, Math.round((s.value - old.value) * 100) / 100];
    })).toEqual([
      ["LEAD", "New Lead", 4, 7], ["CONTACTED", "Contacted", 1, 32], ["DEMO_GIVEN", "Demo Given", 1, 64], ["PROPOSAL_SENT", "Proposal Sent", 2, 24.5],
      ["NEGOTIATION", "Negotiation", 1, 128], ["WON", "Won", 1, 256], ["LOST", "Lost", 1, 512],
    ]);
    expect(changed(before, after)).toEqual({ leadPipeline: { totalValue: 255.5 } });
  });

  it("pin: revenue by IST month, TDS included, only received money on issued tax invoices", async () => {
    const [before, chartBefore] = [await stats(), await get(root, "/revenue-chart")];
    const issued = await invoice(100_000, { status: "SENT" });
    const draft = await invoice(100, { status: "DRAFT" });
    const cancelled = await invoice(100, { status: "CANCELLED" });
    const proforma = await invoice(100, { invoiceType: "PROFORMA" });
    const deleted = await invoice(100, { deletedAt: new Date() });
    await db.insert(paymentsTable).values([
      { invoiceId: issued, amount: 1000.1, tdsAmount: 100.05, paymentDate: monthStart },
      { invoiceId: issued, amount: 0.2, paymentDate: monthStart },
      { invoiceId: issued, amount: 2000, tdsAmount: 200, paymentDate: justBefore(monthStart) },
      { invoiceId: issued, amount: 30, paymentDate: prevMonthStart },
      { invoiceId: issued, amount: 4000, tdsAmount: 1, paymentDate: justBefore(prevMonthStart) },
      { invoiceId: issued, amount: 7, paymentDate: monthStart, status: "PENDING" },
      { invoiceId: issued, amount: 7, paymentDate: monthStart, deletedAt: new Date() },
      ...[draft, cancelled, proforma, deleted].map((invoiceId) => ({ invoiceId, amount: 7, paymentDate: monthStart })),
    ]);
    const [after, chartAfter] = [await stats(), await get(root, "/revenue-chart")];
    expect(changed(before, after)).toMatchObject({
      revenueCollected: { currentMonth: 1100.35, totalCollected: 7331.35 },
      outstandingRevenue: 92_668.65,
      thisMonthOverview: { revenueCollected: 1100.35 },
    });
    expect(chartAfter).toHaveLength(6);
    expect(chartAfter.slice(-3).map((m: any, i: number) => [m.month, Math.round((m.amount - chartBefore.slice(-3)[i].amount) * 100) / 100])).toEqual([
      [expect.any(String), 4001], [expect.any(String), 2230], [expect.any(String), 1100.35],
    ]);
    expect(await get(root, "/revenue-chart?range=3m")).toEqual(chartAfter.slice(-3));
  });

  it("pin: the comparison with last month's revenue", async () => {
    const line = (body: any) => body.quickInsights.filter((q: string) => q.includes("Revenue"));
    const id = await invoice(200_000_000, { status: "SENT" });
    // Last month is 50,000,000: half on its first instant, half on its last. The payment just before it must not count.
    await db.insert(paymentsTable).values([
      { invoiceId: id, amount: 50_000_000, paymentDate: justBefore(prevMonthStart) },
      { invoiceId: id, amount: 25_000_000, paymentDate: prevMonthStart },
      { invoiceId: id, amount: 25_000_000, paymentDate: justBefore(monthStart) },
      { invoiceId: id, amount: 1, paymentDate: monthStart },
    ]);
    expect(line(await stats())).toEqual(["Revenue is currently tracking lower than last month's performance."]);
    await db.insert(paymentsTable).values({ invoiceId: id, amount: 100_000_000, paymentDate: monthStart });
    expect(line(await stats())).toEqual(["Revenue increased by 100% compared to last month!"]);
  });

  it("pin: deadline order with many old overdue tasks, and projects before tasks before invoices on the same date", async () => {
    const same = "1971-01-02";
    const at = new Date(`${same}T00:00:00Z`);
    const hiddenProject = await project("Hidden", { clientId: await client({ deletedAt: new Date() }) });
    const [companyName, clientId] = ["Perf Dash Client", await client()];
    const inv = await invoice(12.5, { dueDate: same, number: `PD-${crypto.randomUUID().slice(0, 8)}` });
    const oldTasks: string[] = [];
    for (let i = 12; i >= 3; i--) oldTasks.unshift(await task(`Old ${i}`, { dueDate: new Date(`1971-01-${String(i).padStart(2, "0")}T00:00:00Z`) }));
    const t = await task("Same date", { dueDate: at });
    const p = await project("Same date", { dueDate: at, clientId });
    await task("Old and done", { dueDate: at, status: "DONE" });
    await task("Old and deleted", { dueDate: at, deletedAt: new Date() });
    await task("Old and hidden", { dueDate: at, projectId: hiddenProject });
    for (let i = 0; i < 11; i++) await task(`Later ${i}`, { dueDate: new Date(dayStart(1).getTime() + i * 1000) });

    const { upcomingDeadlines } = await stats();
    expect(upcomingDeadlines).toHaveLength(10);
    expect(upcomingDeadlines.map((d: any) => d.overdue)).toEqual([...Array(5).fill(true), ...Array(5).fill(false)]);
    expect(upcomingDeadlines.slice(0, 5).map((d: any) => d.id)).toEqual([`project-${p}`, `task-${t}`, `invoice-${inv}`, `task-${oldTasks[0]}`, `task-${oldTasks[1]}`]);
    expect(upcomingDeadlines[0]).toEqual({
      id: `project-${p}`, type: "project", title: "Same date", date: at.toISOString(), status: "IN_PROGRESS", overdue: true, clientName: companyName, extraInfo: `Client: ${companyName}`,
    });
    expect(upcomingDeadlines[1]).toEqual({ id: `task-${t}`, type: "task", title: "Same date", date: at.toISOString(), status: "TODO", overdue: true, extraInfo: "Priority: MEDIUM" });
    expect(upcomingDeadlines[2]).toMatchObject({ type: "invoice", status: "SENT", extraInfo: "Amount: ₹12.5" });
    const dates = upcomingDeadlines.map((d: any) => d.date);
    expect(dates).toEqual([...dates].sort());
  });
});

describe("GET /dashboard/project-health", () => {
  it("pin: an employee gets the projects they created or have a task in, whatever its approval", async () => {
    const me = await user({ name: "Perf Health" });
    await allow(me.id, "projects.view");
    expect(await get(me, "/project-health")).toEqual({ onTrack: 0, atRisk: 0, delayed: 0, completed: 0, total: 0 });

    const gone = await client({ deletedAt: new Date() });
    const mine = (name: string, values: Partial<typeof projectsTable.$inferInsert> = {}) => project(name, { createdBy: me.id, ...values });
    // Another person's open task puts my project at risk; a deleted one does not.
    await task("x", { projectId: await mine("Open work", { dueDate: dayStart(7) }), approvalStatus: "PENDING" });
    await task("x", { projectId: await mine("Deleted work", { dueDate: dayStart(7) }), deletedAt: new Date() });
    await task("x", { projectId: await mine("Finished work", { dueDate: dayStart(7) }), status: "COMPLETED" });
    await mine("Late", { dueDate: justBefore(dayStart(0)) });
    await mine("Held", { status: "ON_HOLD" });
    await mine("Finished", { status: "COMPLETED", dueDate: dayStart(-1) });
    await mine("Client deleted", { clientId: gone });
    await task("x", { projectId: await project("Rejected task of mine"), assigneeId: me.id, approvalStatus: "REJECTED" });
    // None of these three makes a project mine here.
    await project("Assigned to me", { assignedTo: me.id });
    await task("x", { projectId: await project("Co-assigned"), coAssignees: [me.id] });
    await task("x", { projectId: await project("My deleted task"), assigneeId: me.id, deletedAt: new Date() });
    await task("x", { assigneeId: me.id });
    expect(await get(me, "/project-health")).toEqual({ onTrack: 3, atRisk: 2, delayed: 1, completed: 1, total: 7 });
  });

  it("pin: a manager gets every project of a live client, the same as the company dashboard", async () => {
    const manager = await user({ name: "Perf Health Manager", systemRole: "PROJECT_MANAGER" });
    const before = await get(manager, "/project-health");
    await task("x", { projectId: await project("Open", { dueDate: dayStart(0) }) });
    await project("No work", { dueDate: dayStart(0) });
    await project("Stopped", { status: "CANCELLED" });
    await project("Hidden", { clientId: await client({ deletedAt: new Date() }) });
    const after = await get(manager, "/project-health");
    expect(changed(before, after)).toEqual({ onTrack: 1, atRisk: 1, delayed: 1, total: 3 });
    expect((await stats()).projectHealth).toEqual(after);
  });
});

describe("GET /dashboard/recent-activity", () => {
  it("pin: an employee's own events, newest first, at most ten", async () => {
    const me = await user({ name: "Perf Activity", allowedModules: ["tasks", "projects", "leaves"] });
    const at = (day: number) => new Date(Date.UTC(2024, 0, day));
    const created = await project("Activity mine", { createdBy: me.id, createdAt: at(20) });
    const viaTask = await project("Activity task", { createdAt: at(12) });
    await project("Activity assigned", { assignedTo: me.id, createdAt: at(28) });
    const coProject = await project("Activity co", { createdAt: at(28) });
    await project("Activity hidden", { createdBy: me.id, clientId: await client({ deletedAt: new Date() }), createdAt: at(28) });
    await task("Co", { coAssignees: [me.id], projectId: coProject, approvalStatus: "APPROVED", createdAt: at(28) });
    const t1 = await task("Finished", { assigneeId: me.id, projectId: viaTask, approvalStatus: "APPROVED", status: "DONE", approvedAt: at(10), updatedAt: at(19) });
    await task("Waiting", { assigneeId: me.id, approvalStatus: "PENDING", createdAt: at(28) });
    const r1 = await task("Asked", { requestedBy: me.id, approvalStatus: "REJECTED", requestedAt: at(14), updatedAt: at(15) });
    const r2 = await task("Granted", { requestedBy: me.id, approvalStatus: "APPROVED", requestedAt: at(16), approvedAt: at(17) });
    const [leave] = await db.insert(leaveRequestsTable).values({ userId: me.id, type: "SICK", startDate: "2024-02-01", endDate: "2024-02-02", createdAt: at(18) }).returning();
    const all = [
      { id: `project-assigned-${created}`, type: "project", message: 'Project assigned: "Activity mine"', createdAt: at(20).toISOString() },
      { id: `task-status-${t1}`, type: "task", message: 'Task status updated to DONE: "Finished"', createdAt: at(19).toISOString() },
      { id: `leave-submitted-${leave.id}`, type: "leave", message: "Leave request submitted: SICK (2024-02-01 to 2024-02-02)", createdAt: at(18).toISOString() },
      { id: `task-req-approved-${r2}`, type: "task", message: 'Task request approved: "Granted"', createdAt: at(17).toISOString() },
      { id: `task-req-submitted-${r2}`, type: "task", message: 'Submitted task request: "Granted"', createdAt: at(16).toISOString() },
      { id: `task-req-rejected-${r1}`, type: "task", message: 'Task request rejected: "Asked"', createdAt: at(15).toISOString() },
      { id: `task-req-submitted-${r1}`, type: "task", message: 'Submitted task request: "Asked"', createdAt: at(14).toISOString() },
      { id: `project-assigned-${viaTask}`, type: "project", message: 'Project assigned: "Activity task"', createdAt: at(12).toISOString() },
      { id: `task-assigned-${t1}`, type: "task", message: 'Task assigned: "Finished"', createdAt: at(10).toISOString() },
    ];
    expect(await get(me, "/recent-activity")).toEqual(all);
    const extra = [];
    for (const day of [26, 25, 24]) extra.push(`project-assigned-${await project(`Extra ${day}`, { createdBy: me.id, createdAt: at(day) })}`);
    expect((await get(me, "/recent-activity")).map((a: any) => a.id)).toEqual([...extra, ...all.slice(0, 7).map((a) => a.id)]);
  });

  it("pin: an employee without the projects section gets no project events", async () => {
    const me = await user({ name: "Perf Activity Bare" });
    await project("Bare mine", { createdBy: me.id });
    expect(await get(me, "/recent-activity")).toEqual([]);
  });

  it("pin: the Super Admin gets the newest three clients, projects and invoices", async () => {
    const at = (s: number) => new Date(Date.UTC(2098, 0, 1, 0, 0, s));
    const hidden = await client({ deletedAt: new Date(), createdAt: at(50) });
    await project("Hidden", { clientId: hidden, createdAt: at(50) });
    for (let i = 1; i <= 4; i++) {
      await client({ companyName: `Newest ${i}`, createdAt: at(i * 3) });
      await project(`Newest ${i}`, { createdAt: at(i * 3 + 1) });
      await invoice(1, { createdAt: at(i * 3 + 2), status: "SENT" });
    }
    expect((await get(root, "/recent-activity")).map((a: any) => a.message)).toEqual([4, 3, 2].flatMap((i) => ["Invoice  sent", `Project "Newest ${i}" created`, `Client Newest ${i} added`]));
  });
});

describe("what is read from the database", () => {
  /** Runs one request and returns its queries with the rows they gave, and how many ran at the same time. */
  async function watch(run: () => Promise<unknown>) {
    const real = pool.query.bind(pool) as (...args: any[]) => Promise<any>;
    const queries: { text: string; rows: any[] }[] = [];
    let [running, most] = [0, 0];
    const spy = vi.spyOn(pool, "query").mockImplementation((async (...args: any[]) => {
      most = Math.max(most, ++running);
      try {
        const result = await real(...args);
        queries.push({ text: typeof args[0] === "string" ? args[0] : args[0].text, rows: result.rows });
        return result;
      } finally {
        running--;
      }
    }) as any);
    try {
      await run();
    } finally {
      spy.mockRestore();
    }
    return { queries, most };
  }

  it("new: the company dashboard reads at most ten tasks per list and runs at most five queries at once", async () => {
    for (let i = 0; i < 12; i++) {
      await task(`Bulk late ${i}`, { dueDate: dayStart(-1) });
      await task(`Bulk next ${i}`, { dueDate: dayStart(1) });
    }
    const { queries, most } = await watch(() => stats());
    expect(most).toBeGreaterThan(1);
    expect(most).toBeLessThanOrEqual(5);
    const lists = queries.filter((q) => q.text.includes('from "tasks"') && q.text.includes('"title"') && !q.text.includes('left join'));
    expect(lists.map((q) => q.rows.length)).toEqual([10, 10]);
    // No whole rows: the long texts of invoices, projects and quotations stay in the database.
    expect(queries.some((q) => /"terms_and_conditions"|"line_items"|"activity_timeline"|"brand_kit"/.test(q.text))).toBe(false);
  });

  it("new: an employee's dashboard, project health and activity read no project or task of others", async () => {
    const [me, other] = [await user({ name: "Perf Reader", allowedModules: ["tasks", "projects", "leaves"] }), await user()];
    const health = await user({ name: "Perf Health Reader" });
    await allow(health.id, "projects.view");
    const foreign = await project("Foreign", { createdBy: other.id });
    const foreignTask = await task("Foreign", { projectId: foreign, assigneeId: other.id });
    for (const who of [me, health]) await task("Own", { assigneeId: who.id, projectId: await project("Own", { createdBy: who.id }) });
    const { queries, most } = await watch(async () => {
      await stats(me);
      await get(me, "/recent-activity");
      await get(health, "/project-health");
    });
    expect(most).toBeLessThanOrEqual(5);
    const read = JSON.stringify(queries.map((q) => q.rows));
    expect(read).toContain("Own");
    expect(read).not.toContain(foreign);
    expect(read).not.toContain(foreignTask);
    expect(queries.filter((q) => q.text.includes("::text LIKE"))).toHaveLength(1);
  });
});
