// Daily Ops report: every figure stays the same while the report reads less data.
// The fixtures sit on one far-future day; agency-wide figures are compared before and after they are added.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { eq, inArray } from "drizzle-orm";
import { db, pool } from "@workspace/db";
import {
  attendanceTable, clientsTable, contentPostsTable, leaveRequestsTable, projectsTable, shootsTable, taskEventsTable, tasksTable, usersTable,
} from "@workspace/db/schema";
import app from "../../artifacts/api-server/src/app";
import { calculateDailyOpsData } from "../../artifacts/api-server/src/services/dailyOpsReportService";
import type { LiveData } from "../../artifacts/agency-os/src/components/daily-ops/types";
import { bearer, createRoot, createUser, type SeededUser } from "../security/helpers";

type Report = Awaited<ReturnType<typeof calculateDailyOpsData>>;

const DAY = "2037-06-17"; // a Wednesday
const NEXT_DAY = "2037-06-18";
const RUN = `PDO${Date.now().toString(36)}`;
const ist = (day: string, time: string) => new Date(`${day}T${time}+05:30`);
const calc = () => calculateDailyOpsData({ reportingDate: DAY, cutoffTime: "19:00", timezone: "Asia/Kolkata" });

const userIds: string[] = [];
const clientIds: string[] = [];
const projectIds: string[] = [];
const taskIds: string[] = [];
const postIds: string[] = [];
const shootIds: string[] = [];

let root: SeededUser;
const people: Record<string, { id: string; name: string }> = {};
const tasks: Record<string, string> = {};
let client = "";
let deletedClient = "";
let before: Report;
let after: Report;

async function person(key: string, extra: Partial<typeof usersTable.$inferInsert> = {}) {
  const name = `${RUN} ${key}`;
  const u = await createUser({ systemRole: "EMPLOYEE", role: "EMPLOYEE", name });
  userIds.push(u.id);
  if (Object.keys(extra).length) await db.update(usersTable).set(extra).where(eq(usersTable.id, u.id));
  people[key] = { id: u.id, name };
}

async function newClient(name: string, extra: Partial<typeof clientsTable.$inferInsert> = {}) {
  const [c] = await db.insert(clientsTable).values({ companyName: `${RUN} ${name}`, ...extra }).returning();
  clientIds.push(c.id);
  return c.id;
}

async function project(name: string, values: Partial<typeof projectsTable.$inferInsert>) {
  const [p] = await db.insert(projectsTable).values({ name: `${RUN} ${name}`, clientId: client, ...values }).returning();
  projectIds.push(p.id);
  return p.id;
}

async function task(key: string, values: Partial<typeof tasksTable.$inferInsert>) {
  const [t] = await db.insert(tasksTable).values({ title: `${RUN} ${key}`, assigneeId: people.Editor.id, ...values }).returning();
  taskIds.push(t.id);
  tasks[key] = t.id;
}

async function event(key: string, values: Omit<typeof taskEventsTable.$inferInsert, "taskId">) {
  await db.insert(taskEventsTable).values({ taskId: tasks[key], actorId: people.Editor.id, ...values });
}

async function post(title: string | null, values: Partial<typeof contentPostsTable.$inferInsert>) {
  const [p] = await db
    .insert(contentPostsTable)
    .values({ title: title === null ? null : title.startsWith("Test") ? title : `${RUN} ${title}`, clientId: client, status: "IDEA", ...values })
    .returning();
  postIds.push(p.id);
}

beforeAll(async () => {
  root = await createRoot();
  userIds.push(root.id);
  for (const [key, extra] of [
    ["Editor", { department: "Perf Video" }],
    ["Finisher", { department: "perf video" }],
    ["Crew", {}],
    ["OldCrew", {}],
    ["CancelledCrew", {}],
    ["ClientShoot", {}],
    ["OnLeave", {}],
    ["LeavePending", {}],
    ["Inactive", { isActive: false }],
    ["PortalUser", { systemRole: "CLIENT" }],
  ] as const) await person(key, extra);
  client = await newClient("Client");
  deletedClient = await newClient("Deleted Client", { deletedAt: new Date() });

  before = await calc();

  const live = await project("Live", { status: "IN_PROGRESS" });
  const archived = await project("Archived", { status: "ARCHIVED", dueDate: ist("2037-01-10", "12:00:00") });
  const completed = await project("Completed", { status: "COMPLETED", dueDate: ist("2037-01-10", "12:00:00") });
  const deleted = await project("Deleted", { status: "IN_PROGRESS", deletedAt: new Date(), dueDate: ist("2037-01-10", "12:00:00") });
  await project("No status, due today", { status: null, dueDate: ist(DAY, "00:00:00.000") });
  await project("Past deadline", { status: "NOT_STARTED", dueDate: ist("2037-06-16", "23:59:59.999") });
  await project("Of deleted client", { status: "NOT_STARTED", clientId: deletedClient, dueDate: ist("2037-06-16", "12:00:00") });

  const longAgo = ist("2037-01-10", "12:00:00");
  await task("late todo", { status: "TODO", projectId: live, dueDate: ist("2037-06-16", "23:59:59.999") });
  await task("late doing", { status: "doing", projectId: live, dueDate: longAgo });
  await task("finished", { status: "COMPLETED", projectId: live, dueDate: longAgo });
  await task("reopened", { status: "IN_PROGRESS", projectId: live });
  await task("in archived project", { status: "TODO", projectId: archived, dueDate: longAgo });
  await task("sample test task", { status: "TODO", projectId: live, dueDate: longAgo });
  await task("archived", { status: "archived", projectId: live, dueDate: longAgo });
  await task("Testimonial edit", { title: `Testimonial ${RUN}`, status: null, approvalStatus: "pending", projectId: completed, dueDate: ist("2037-06-19", "23:59:59.999") });
  await task("blocked", { status: "BLOCKED", projectId: deleted, dueDate: ist(DAY, "00:00:00.000") });
  await task("in review", { status: "IN_REVIEW", projectId: live, dueDate: ist("2037-06-20", "00:00:00.000") });
  await task("no owner", { status: "TODO", projectId: live, assigneeId: null });
  await task("deleted", { status: "TODO", projectId: live, dueDate: longAgo, deletedAt: new Date() });
  await task("no project", { status: "DONE", assigneeId: people.Finisher.id });

  await event("late doing", { eventType: "STATUS_CHANGED", toStatus: "doing", occurredAt: ist(DAY, "19:00:00.000") });
  const finisher = people.Finisher.id;
  await event("finished", { eventType: "STATUS_CHANGED", toStatus: "IN_PROGRESS", actorId: finisher, occurredAt: ist(DAY, "10:00:00") });
  await event("finished", { eventType: "COMPLETED", toStatus: "DONE", actorId: finisher, completedBy: finisher, occurredAt: ist(DAY, "12:00:00.000") });
  await event("finished", { eventType: "COMPLETED", toStatus: "DONE", actorId: finisher, completedBy: finisher, occurredAt: ist(DAY, "12:00:00.500") });
  await event("reopened", { eventType: "COMPLETED", toStatus: "DONE", actorId: finisher, completedBy: finisher, occurredAt: ist(DAY, "11:00:00") });
  await event("reopened", { eventType: "REOPENED", toStatus: "IN_PROGRESS", actorId: finisher, occurredAt: ist(DAY, "15:00:00") });
  await event("sample test task", { eventType: "COMPLETED", toStatus: "DONE", completedBy: people.Editor.id, occurredAt: ist(DAY, "11:30:00") });
  await event("Testimonial edit", { eventType: "CREATED", occurredAt: longAgo });
  await event("Testimonial edit", { eventType: "ASSIGNED", toAssigneeId: people.Editor.id, occurredAt: ist(DAY, "00:00:00.000") });
  await event("blocked", { eventType: "BLOCKED", toStatus: "BLOCKED", occurredAt: ist(DAY, "19:00:00.001") });
  await event("in review", { eventType: "COMPLETED", toStatus: "DONE", completedBy: people.Editor.id, occurredAt: ist(DAY, "13:00:00") });
  await event("no project", { eventType: "COMPLETED", toStatus: "DONE", completedBy: null, occurredAt: ist(DAY, "12:30:00") });

  const editor = people.Editor.id;
  await post("Due, building", { taskDueDate: DAY, scheduledAt: "2037-06-25", assigneeId: editor });
  await post("Due, crew", { taskDueDate: DAY, assigneeId: people.Crew.id });
  await post("Due, has link", { taskDueDate: `${DAY}T09:00`, assetsLink: "https://files.example.test/a", script: "long text" });
  await post("Due, uploaded", { taskDueDate: DAY, finalUploadStatus: "UPLOADED" });
  await post("Due, approved", { taskDueDate: DAY, status: "client_approved" });
  await post("Upload, published", { scheduledAt: `${DAY}T10:00`, status: "PUBLISHED" });
  await post("Upload, waiting", { scheduledAt: DAY, status: "SCHEDULED", assigneeId: editor, publisherId: finisher });
  await post("Upload, posted", { scheduledAt: DAY, status: "posted", clientId: null });
  await post(null, { scheduledAt: DAY, status: null, clientId: null });
  await post("Upload, deleted client", { scheduledAt: DAY, clientId: deletedClient, assigneeId: editor });
  await post("Tomorrow, building", { taskDueDate: NEXT_DAY });
  await post("Tomorrow, ready", { taskDueDate: NEXT_DAY, status: "ADMIN_APPROVED" });
  await post("Tomorrow, upload", { scheduledAt: `${NEXT_DAY}T10:00` });
  await post(`Test post ${RUN}`, { taskDueDate: DAY, scheduledAt: DAY, status: "PUBLISHED" });

  await db.insert(attendanceTable).values([
    { userId: editor, date: DAY, status: "LATE", workMode: "WFH" },
    { userId: finisher, date: DAY, status: "PRESENT", workMode: null },
    { userId: people.ClientShoot.id, date: DAY, status: "PRESENT", workMode: "CLIENT_SHOOT" },
    { userId: people.LeavePending.id, date: NEXT_DAY, status: "PRESENT" },
    { userId: people.Inactive.id, date: DAY, status: "PRESENT" },
    { userId: people.PortalUser.id, date: DAY, status: "PRESENT" },
  ]);
  await db.insert(leaveRequestsTable).values([
    { userId: people.OnLeave.id, type: "CASUAL", startDate: "2037-06-15", endDate: DAY, status: "APPROVED" },
    { userId: people.CancelledCrew.id, type: "CASUAL", startDate: "2037-06-15", endDate: "2037-06-16", status: "APPROVED" },
    { userId: people.LeavePending.id, type: "CASUAL", startDate: DAY, endDate: DAY, status: "PENDING" },
  ]);
  const shoots = await db
    .insert(shootsTable)
    .values([
      { title: `${RUN} shoot`, shootDate: DAY, status: "CONFIRMED", crewAssignees: [{ userId: people.Crew.id, userName: people.Crew.name, role: "Editor" }] },
      // Older rows hold bare user ids.
      { title: `${RUN} old shoot`, shootDate: DAY, status: "PLANNED", crewAssignees: [people.OldCrew.id] as never },
      { title: `${RUN} cancelled shoot`, shootDate: DAY, status: "cancelled", crewAssignees: [{ userId: people.CancelledCrew.id, userName: people.CancelledCrew.name, role: "Editor" }] },
    ])
    .returning();
  shootIds.push(...shoots.map((s) => s.id));

  after = await calc();
});

afterAll(async () => {
  if (shootIds.length) await db.delete(shootsTable).where(inArray(shootsTable.id, shootIds));
  if (postIds.length) await db.delete(contentPostsTable).where(inArray(contentPostsTable.id, postIds));
  if (taskIds.length) await db.delete(tasksTable).where(inArray(tasksTable.id, taskIds)); // events go with their task
  if (projectIds.length) await db.delete(projectsTable).where(inArray(projectsTable.id, projectIds));
  if (clientIds.length) await db.delete(clientsTable).where(inArray(clientsTable.id, clientIds));
  if (userIds.length) await db.delete(usersTable).where(inArray(usersTable.id, userIds)); // attendance and leave go too
});

const employee = (r: Report, key: string) => r.employeeMetrics.find((e) => e.employeeId === people[key].id);

describe("Daily Ops figures", () => {
  it("pin: agency counts grow by exactly the fixtures", () => {
    const grown = (Object.keys(after.agencyMetrics) as Array<keyof Report["agencyMetrics"]>)
      .filter((k) => typeof after.agencyMetrics[k] === "number")
      .map((k) => [k, Number(after.agencyMetrics[k]) - Number(before.agencyMetrics[k])]);
    expect(Object.fromEntries(grown)).toEqual({
      totalActiveTasks: 9,
      completedToday: 2, // "finished" (twice in 500 ms, counted once) and "no project"
      startedToday: 2,
      reopenedToday: 1,
      inProgress: 2,
      pending: 2,
      overdueAtCutoff: 2, // due 1 ms before 00:00 IST counts, due at 00:00 IST does not
      blocked: 1,
      awaitingApproval: 2,
      missingOwner: 1,
      approachingDeadlines: 2,
      delayedProjectsCount: 3,
    });
  });

  it("pin: excluded and history-less tasks are counted", () => {
    const d = (k: "totalActiveTasksEvaluated" | "excludedArchivedOrTest" | "tasksWithoutEventHistory") => after.sourceMetadata[k] - before.sourceMetadata[k];
    expect(d("totalActiveTasksEvaluated")).toBe(9);
    expect(d("excludedArchivedOrTest")).toBe(3); // archived project, test title, archived task; not the deleted one
    // "late todo" and "no owner" have no event; "blocked" has one, but 1 ms after the cutoff. An event at the cutoff counts.
    expect(d("tasksWithoutEventHistory")).toBe(3);
    expect(after.sourceMetadata.historyCoverageNote).toBe(
      `${after.sourceMetadata.tasksWithoutEventHistory} active task(s) have no historical task_events; historical transitions are not fabricated.`,
    );
    expect(after.sourceMetadata).toMatchObject({ sourceVersion: "1.0", dayStartUtc: "2037-06-16T18:30:00.000Z", cutoffUtc: "2037-06-17T13:30:00.000Z" });
  });

  it("pin: one client's row", () => {
    expect(after.clientMetrics.find((c) => c.clientId === client)).toEqual({
      clientId: client,
      clientName: `${RUN} Client`,
      activeProjects: 3,
      completedToday: 1,
      remainingTasks: 6,
      overdueDeliverables: 2,
      pendingApprovals: 2,
      upcomingDeadlines: 1,
      contentTotal: 10, // the test-titled post is left out
      contentPublished: 1,
    });
    expect(after.clientMetrics.some((c) => c.clientId === deletedClient)).toBe(false);
  });

  it("pin: one employee's row, and who gets the credit for finished work", () => {
    const row = employee(after, "Editor");
    expect(row).toEqual({
      employeeId: people.Editor.id,
      employeeName: people.Editor.name,
      department: "Perf Video",
      role: "EMPLOYEE",
      completedByEmployeeToday: 1, // no completedBy on the event: its actor gets the credit
      assignedTasksCompletedToday: 1,
      inProgress: 2,
      pending: 1,
      overdue: 2,
      blocked: 1,
      awaitingApproval: 2,
      assignedToday: 1,
      totalAssigned: 7,
      activityLines: [
        `ASSIGNED: Testimonial ${RUN}`,
        `COMPLETED: ${RUN} no project (DONE)`,
        `COMPLETED: ${RUN} in review (DONE)`,
        `STATUS_CHANGED: ${RUN} late doing (doing)`,
      ],
      completedTasks: [{ id: tasks["no project"], title: `${RUN} no project` }],
      overdueTasks: expect.any(Array),
      blockedTasks: [{ id: tasks.blocked, title: `${RUN} blocked` }],
    });
    expect(new Map(row?.overdueTasks.map((t) => [t.id, t]))).toEqual(
      new Map([
        [tasks["late todo"], { id: tasks["late todo"], title: `${RUN} late todo`, dueDate: ist("2037-06-16", "23:59:59.999") }],
        [tasks["late doing"], { id: tasks["late doing"], title: `${RUN} late doing`, dueDate: ist("2037-01-10", "12:00:00") }],
      ]),
    );
    expect(employee(after, "Finisher")).toMatchObject({ completedByEmployeeToday: 1, assignedTasksCompletedToday: 1, totalAssigned: 1, department: "perf video" });
    expect(employee(after, "Crew")).toMatchObject({ department: "General", totalAssigned: 0, activityLines: [], completedTasks: [], overdueTasks: [], blockedTasks: [] });
    expect(employee(after, "Inactive")).toBeUndefined();
    expect(employee(after, "PortalUser")).toBeUndefined();
  });

  it("pin: delayed projects", () => {
    const mine = after.agencyMetrics.delayedProjects.filter((p) => projectIds.includes(p.projectId));
    expect(mine.map(({ projectName, overdueTasks, pastDeadline }) => ({ projectName, overdueTasks, pastDeadline })).sort((a, b) => a.projectName.localeCompare(b.projectName))).toEqual([
      { projectName: `${RUN} Live`, overdueTasks: 2, pastDeadline: false },
      { projectName: `${RUN} Of deleted client`, overdueTasks: 0, pastDeadline: true },
      { projectName: `${RUN} Past deadline`, overdueTasks: 0, pastDeadline: true },
    ]);
  });

  it("pin: content readiness and reminder lines", () => {
    const lines = after.consolidatedText.split("\n");
    const at = lines.indexOf("🎬 Content & Upload Reminders");
    expect(lines.slice(at, at + 4)).toEqual([
      "🎬 Content & Upload Reminders",
      "• Ready today (3-day rule): 3/5 ready (2 still building)",
      "• Today's uploads: 2/5 posted (3 pending upload)",
      "• Tomorrow's reminder: 1 content to finish & 1 scheduled upload(s)",
    ]);
    const lagging = lines.slice(lines.indexOf("🔧 Lagging & What To Do") + 1);
    const section = lagging.slice(0, lagging.indexOf(""));
    expect(section.slice(0, 3).sort()).toEqual([
      `• Upload pending today: ${RUN} Client — ${RUN} Upload, waiting (${people.Finisher.name}) -> Remind to upload & mark posted.`,
      `• Upload pending today: ${RUN} Upload, deleted client (${people.Editor.name}) -> Remind to upload & mark posted.`,
      "• Upload pending today: null (Unassigned) -> Remind to upload & mark posted.", // a post without a title prints "null"
    ].sort());
    expect(section.slice(3).sort()).toEqual([
      `• Content due today (2037-06-25 post): ${RUN} Client — ${RUN} Due, building -> Follow up with ${people.Editor.name} to finish today.`,
      `• Content due today (upcoming post): ${RUN} Client — ${RUN} Due, crew -> ${people.Crew.name} is on shoot — shift to a free editor.`,
    ].sort());
    const m = after.agencyMetrics;
    expect(lines[1]).toBe(`⚠️ Needs attention — ${5 + m.overdueAtCutoff} item(s) lagging or pending today.`);
    expect(lines[2]).toBe(`• Finished today: ${m.completedToday} | Working on: ${m.inProgress}`);
    expect(after.consolidatedText).toContain("Main check: 3 upload(s) still pending for today and 2 content piece(s) due today still in progress.");
  });

  it("pin: attendance, shoots and leave", () => {
    const snap = after.attendanceSnapshot;
    const mine = (names: string[]) => names.filter((n) => n.startsWith(RUN)).map((n) => n.slice(RUN.length + 1)).sort();
    expect({
      present: mine(snap.present), onShoot: mine(snap.onShoot), wfh: mine(snap.wfh), onLeave: mine(snap.onLeave), absent: mine(snap.absent),
    }).toEqual({
      present: ["ClientShoot", "Crew", "Editor", "Finisher", "OldCrew"],
      onShoot: ["ClientShoot", "Crew", "OldCrew"],
      wfh: ["Editor"],
      onLeave: ["OnLeave"],
      absent: ["CancelledCrew", "LeavePending"],
    });
    expect(snap.staffCount).toBe(before.attendanceSnapshot.staffCount);
  });

  it("pin: the shape of the report", () => {
    expect(Object.keys(after)).toEqual([
      "reportingDate", "timezone", "cutoffTimestamp", "agencyMetrics", "employeeMetrics", "clientMetrics",
      "consolidatedText", "employeeReports", "aiSummary", "attendanceSnapshot", "sourceMetadata",
    ]);
    expect(Object.keys(after.agencyMetrics)).toEqual([
      "reportingDate", "timezone", "cutoffTimestamp", "totalActiveTasks", "completedToday", "startedToday", "reopenedToday", "inProgress",
      "pending", "overdueAtCutoff", "blocked", "awaitingApproval", "missingOwner", "approachingDeadlines", "delayedProjectsCount",
      "delayedProjects", "unassignedTaskItems", "overdueTaskItems", "blockedTaskItems",
    ]);
    expect(after.agencyMetrics.overdueTaskItems.length).toBeLessThanOrEqual(20);
    for (const t of after.agencyMetrics.overdueTaskItems) expect(Object.keys(t)).toEqual(["id", "title", "assigneeName", "dueDate"]);
    for (const t of after.agencyMetrics.unassignedTaskItems) expect(Object.keys(t)).toEqual(["id", "title", "status"]);
    for (const t of after.agencyMetrics.blockedTaskItems) expect(Object.keys(t)).toEqual(["id", "title", "assigneeName"]);
    const report = after.employeeReports.find((r) => r.employeeId === people.Editor.id);
    expect(report?.metrics).toEqual(employee(after, "Editor"));
    expect(report?.reportText.split("\n").slice(0, 3)).toEqual([
      `👤 ${people.Editor.name} — ${DAY}`,
      "• Done today: 1 | In progress: 2 | To do: 1 | Lagging: 2",
      `✅ Finished: ${RUN} no project`,
    ]);
  });
});

describe("GET /api/daily-ops/live filters", () => {
  const live = async (filters: Record<string, string> = {}) => {
    const res = await request(app).get("/api/daily-ops/live").query({ reportingDate: DAY, ...filters }).set(bearer(root.token));
    expect(res.status).toBe(200);
    return res.body as Required<LiveData>;
  };
  const cases = (): Array<Record<string, string>> => [
    { employeeId: people.Editor.id },
    { employeeId: "nobody" },
    { department: "PERF VIDEO" },
    { department: "perf" },
    { department: "general" },
    { employeeId: people.Crew.id, department: "perf video" },
    { clientId: client },
    { clientId: deletedClient },
    { employeeId: people.Editor.id, department: "Perf Video", clientId: client },
  ];

  it("pin: employee, department and client narrow their own table only", async () => {
    const ids = (d: Required<LiveData>) => ({ employees: d.employeeMetrics.map((e) => e.employeeId), clients: d.clientMetrics.map((c) => c.clientId) });
    const all = ids(await live());
    const results = [];
    for (const c of cases()) results.push(ids(await live(c)));
    const { Editor, Finisher, Crew } = people;
    expect(results[0]).toEqual({ employees: [Editor.id], clients: all.clients });
    expect(results[1]).toEqual({ employees: [], clients: all.clients });
    expect(results[2].employees).toHaveLength(2); // any letter case, whole name
    expect(results[2].employees).toEqual(expect.arrayContaining([Editor.id, Finisher.id]));
    expect(results[3].employees).toEqual([]);
    expect(results[4].employees).toContain(Crew.id); // no department counts as "General"
    expect(results[4].employees).not.toContain(Editor.id);
    expect(results[5].employees).toEqual([]);
    expect(results[6]).toEqual({ employees: all.employees, clients: [client] });
    expect(results[7]).toEqual({ employees: all.employees, clients: [] });
    expect(results[8]).toEqual({ employees: [Editor.id], clients: [client] });
  });

  it("new: the screen's own filter gives the same answer as the server's", async () => {
    const { filterLiveData } = await import("../../artifacts/agency-os/src/components/daily-ops/filter-live");
    const all = await live();
    for (const c of cases()) {
      const shown = filterLiveData(all, { employeeId: c.employeeId ?? "", department: c.department ?? "", clientId: c.clientId ?? "" });
      expect(shown, JSON.stringify(c)).toEqual(await live(c));
    }
  });
});

describe("what the report reads", () => {
  it("new: 12 queries, at most 5 at a time, no long columns and no scan of all task events", async () => {
    const real = pool.query.bind(pool) as (...args: unknown[]) => Promise<unknown>;
    const texts: string[] = [];
    let running = 0;
    let most = 0;
    const spy = vi.spyOn(pool, "query").mockImplementation((async (...args: unknown[]) => {
      texts.push(String((args[0] as { text?: string }).text ?? args[0]));
      most = Math.max(most, ++running);
      try {
        return await real(...args);
      } finally {
        running--;
      }
    }) as never);
    try {
      await calc();
    } finally {
      spy.mockRestore();
    }
    expect(texts).toHaveLength(12);
    expect(most).toBe(5);
    const all = texts.join("\n");
    for (const column of ["script", "caption", "media_files", "asset_versions", "description", "activity_timeline", "brand_kit", "shot_list", "metadata", "password_hash"]) {
      expect(all).not.toContain(`"${column}"`);
    }
    expect(all).not.toMatch(/select distinct/i);
  });

  it("new: cut lists start with the oldest task, equal times by id", async () => {
    const row = (n: number, createdAt: string) => ({
      id: `${RUN}-order-${n}`, title: `${RUN} order ${n}`, status: "BLOCKED", assigneeId: null, dueDate: ist("2037-01-10", "12:00:00"), createdAt: new Date(createdAt),
    });
    const rows = [row(4, "1990-01-03T00:00:00Z"), row(3, "1990-01-02T00:00:00Z"), row(2, "1990-01-02T00:00:00Z"), row(1, "1990-01-01T00:00:00Z")];
    taskIds.push(...rows.map((r) => r.id));
    for (const r of rows) await db.insert(tasksTable).values(r);
    const { agencyMetrics: m } = await calc();
    const expected = [1, 2, 3, 4].map((n) => `${RUN}-order-${n}`);
    for (const list of [m.overdueTaskItems, m.unassignedTaskItems, m.blockedTaskItems]) {
      expect(list.slice(0, 4).map((t) => t.id)).toEqual(expected);
    }
  });
});
