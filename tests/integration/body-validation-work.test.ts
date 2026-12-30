// Request bodies of tasks, projects, time, workload and work reports: a wrong body gets a clear 400, the bodies the
// web app sends are saved as sent, and fields that only the server may set are ignored.
import crypto from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { eq, inArray } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  notificationsTable,
  permissionsTable,
  projectMilestonesTable,
  projectRequestsTable,
  projectsTable,
  subprojectsTable,
  taskChecklistsTable,
  taskDependenciesTable,
  tasksTable,
  timeEntriesTable,
  userPermissionOverridesTable,
  usersTable,
  workflowOutboxTable,
  workReportsTable,
} from "@workspace/db/schema";
import app from "../../artifacts/api-server/src/app";
import { API_ORIGIN_HEADERS, bearer, createRoot, createUser, type SeededUser } from "../security/helpers";

type Method = "post" | "put" | "patch";

function send(user: SeededUser | null, method: Method, url: string, body?: unknown) {
  const req = request(app)[method](`/api${url}`).set(API_ORIGIN_HEADERS).set(user ? bearer(user.token) : {});
  return body === undefined ? req : req.send(body as object);
}

let root: SeededUser;
let manager: SeededUser;
let worker: SeededUser;
let helper: SeededUser;
let blocked: SeededUser;
const taskIds: string[] = [];
const projectIds: string[] = [];
const reportIds: string[] = [];
const addedPermissionIds: string[] = [];

async function deny(user: SeededUser, code: string) {
  const [module, action] = code.split(".");
  const [added] = await db.insert(permissionsTable).values({ code, name: code, module, action })
    .onConflictDoNothing({ target: permissionsTable.code }).returning({ id: permissionsTable.id });
  if (added) addedPermissionIds.push(added.id);
  const [permission] = await db.select({ id: permissionsTable.id }).from(permissionsTable).where(eq(permissionsTable.code, code));
  await db.insert(userPermissionOverridesTable).values({ userId: user.id, permissionId: permission.id, effect: "DENY" });
}

beforeAll(async () => {
  vi.stubGlobal("fetch", async () => { throw new Error("no outside calls in this test"); });
  root = await createRoot();
  manager = await createUser({ systemRole: "MANAGER", role: "MANAGER", name: "Body Manager" });
  worker = await createUser({ systemRole: "EMPLOYEE", role: "EMPLOYEE", name: "Body Worker" });
  helper = await createUser({ systemRole: "EMPLOYEE", role: "EMPLOYEE", name: "Body Helper" });
  blocked = await createUser({ systemRole: "EMPLOYEE", role: "EMPLOYEE", name: "Body Blocked" });
  for (const code of ["tasks.create", "tasks.edit", "reports.view"]) await deny(blocked, code);
});

afterAll(async () => {
  vi.unstubAllGlobals();
  const records = [...taskIds, ...projectIds, ...reportIds];
  const users = [root, manager, worker, helper, blocked].filter(Boolean).map((user) => user.id);
  if (records.length) await db.delete(notificationsTable).where(inArray(notificationsTable.referenceId, records));
  if (reportIds.length) await db.delete(workReportsTable).where(inArray(workReportsTable.id, reportIds));
  if (taskIds.length) {
    await db.delete(workflowOutboxTable).where(inArray(workflowOutboxTable.entityId, taskIds));
    await db.delete(tasksTable).where(inArray(tasksTable.id, taskIds));
  }
  if (projectIds.length) await db.delete(projectsTable).where(inArray(projectsTable.id, projectIds));
  if (users.length) await db.delete(usersTable).where(inArray(usersTable.id, users)); // their time entries and overrides go with them
  if (addedPermissionIds.length) await db.delete(permissionsTable).where(inArray(permissionsTable.id, addedPermissionIds));
});

async function newTask(values: Record<string, unknown> = {}) {
  const [task] = await db.insert(tasksTable).values({ title: "Body task", status: "TODO", approvalStatus: "APPROVED", assigneeId: worker.id, ...values } as any).returning();
  taskIds.push(task.id);
  return task;
}

async function newProject(values: Record<string, unknown> = {}) {
  const [project] = await db.insert(projectsTable).values({ name: "Body project", ...values } as any).returning();
  projectIds.push(project.id);
  return project;
}

async function stored(table: any, id: string): Promise<Record<string, any>> {
  const [row] = await db.select().from(table).where(eq(table.id, id));
  expect(row, "the saved row").toBeDefined();
  return row as Record<string, any>;
}

/** Every value that was sent is in the row. A cleared field ("") may be saved as null, and dates compare by instant. */
function expectSaved(row: Record<string, any>, sent: Record<string, unknown>) {
  const plain = (value: unknown) => (value === "" || value === undefined ? null : value);
  for (const [key, value] of Object.entries(sent)) {
    const saved = row[key];
    if (saved instanceof Date) expect(saved.toISOString(), key).toBe(new Date(String(value)).toISOString());
    else expect(plain(saved), key).toEqual(plain(value));
  }
}

const id = () => crypto.randomUUID();
/** One wrong body for each route, and the field the answer must name. */
const WRONG: Array<[Method, string, unknown, string]> = [
  ["post", "/tasks", { title: 5 }, "title"],
  ["patch", `/tasks/${id()}`, { dueDate: 5 }, "dueDate"],
  ["post", `/tasks/${id()}/dependencies`, { dependsOnTaskId: 5 }, "dependsOnTaskId"],
  ["post", `/tasks/${id()}/dependencies/${id()}/override`, { reason: 5 }, "reason"],
  ["post", `/tasks/${id()}/checklists`, { title: "Export", sortOrder: "2" }, "sortOrder"],
  ["patch", `/tasks/${id()}/checklists/${id()}`, { isCompleted: "false" }, "isCompleted"],
  ["post", "/projects", { name: "Site", completionPercentage: "50" }, "completionPercentage"],
  ["patch", `/projects/${id()}`, { completionNotes: { text: "Done" } }, "completionNotes"],
  ["post", `/projects/${id()}/complete`, { completionNotes: 5 }, "completionNotes"],
  ["post", `/projects/${id()}/subprojects`, { name: ["Design"] }, "name"],
  ["patch", `/projects/${id()}/subprojects/${id()}`, { assignedTo: 5 }, "assignedTo"],
  ["post", `/projects/${id()}/milestones`, { title: true }, "title"],
  ["patch", `/projects/${id()}/milestones/${id()}`, { orderIndex: "1" }, "orderIndex"],
  ["post", `/projects/${id()}/requests`, { requestType: "OTHER", description: 5 }, "description"],
  ["patch", `/projects/requests/${id()}/status`, { status: "MAYBE" }, "status"],
  ["post", "/time/timer", { minutes: "90" }, "minutes"],
  ["post", "/time/start", { billable: "yes" }, "billable"],
  ["post", "/workload/reassign", { taskId: id(), newAssigneeId: id(), reason: 5 }, "reason"],
  ["post", "/work-reports", { projects: "none" }, "projects"],
  ["put", `/work-reports/${id()}`, { summary: 5 }, "summary"],
  ["post", `/work-reports/${id()}/request-changes`, { managerFeedback: 5 }, "managerFeedback"],
  ["post", `/work-reports/${id()}/request-reopen`, { reason: 5 }, "reason"],
  ["post", `/work-reports/${id()}/review-reopen`, { action: true }, "action"],
];

describe("a body of the wrong type", () => {
  it.each(WRONG)("%s %s answers 400 and names the field", async (method, url, body, field) => {
    const res = await send(root, method, url, body);
    expect([res.status, res.body.error?.code, res.body.error?.field]).toEqual([400, "VALIDATION_ERROR", field]);
    expect(res.body.error.details[0]).toMatchObject({ in: "body", path: field });
  });

  it("answers 401 without sign-in, and 403 without the permission, before the body is looked at", async () => {
    for (const [method, url, body] of WRONG) {
      expect((await send(null, method, url, body)).status, `${method} ${url} without sign-in`).toBe(401);
      const refused = await send(blocked, method, url, body);
      expect([refused.status, refused.body.error.message], `${method} ${url} without the permission`)
        .toEqual([403, expect.stringContaining("Missing required permission")]);
    }
  });

  it("says what is missing, in the words the routes used before where those are clearer", async () => {
    const messageOf = async (method: Method, url: string) => {
      const res = await send(root, method, url, {});
      expect(res.status, url).toBe(400);
      return res.body.error.message;
    };
    expect(await messageOf("post", "/tasks")).toBe("title is required");
    expect(await messageOf("post", "/projects")).toBe("name is required");
    expect(await messageOf("post", "/workload/reassign")).toBe("taskId is required");
    expect(await messageOf("post", `/tasks/${id()}/dependencies`)).toBe("Valid taskId and dependsOnTaskId are required");
    expect(await messageOf("post", `/tasks/${id()}/dependencies/${id()}/override`)).toBe("A recorded override reason is required");
    expect(await messageOf("post", `/work-reports/${id()}/request-reopen`)).toBe("A valid reason for reopening the report is required.");
  });

  it("keeps the checks of the routes for values of the right type", async () => {
    const project = await newProject();
    const cases: Array<[Method, string, unknown, string]> = [
      ["post", "/tasks", { title: "  " }, "Task title is required"],
      ["post", "/tasks", { title: "Edit reel", status: "LATER" }, "Invalid value 'LATER' for 'status'"],
      ["post", "/projects", { name: "Site", clientId: "none" }, "Invalid UUID format for field: clientId"],
      ["patch", `/projects/${project.id}`, { completionPercentage: 101 }, "completionPercentage must be a whole number between 0 and 100"],
      ["post", "/time/timer", { minutes: 1441 }, "minutes must be between 1 and 1440"],
      ["post", "/workload/reassign", { taskId: id(), newAssigneeId: id(), reason: " " }, "A recorded reassignment reason is required"],
    ];
    for (const [method, url, body, message] of cases) {
      const res = await send(root, method, url, body);
      expect([res.status, res.body.error.message], url).toEqual([400, expect.stringContaining(message)]);
      expect(res.body.error.code, url).not.toBe("VALIDATION_ERROR");
    }
  });
});

describe("no body at all", () => {
  it("answers the same as an empty body where no field is required", async () => {
    const [task, project] = [await newTask({ notes: "Keep" }), await newProject({ description: "Keep" })];
    const cases: Array<[Method, string, number]> = [
      ["patch", `/tasks/${task.id}`, 200],
      ["patch", `/projects/${project.id}`, 200],
      ["post", "/time/timer", 201],
    ];
    const statuses: unknown[] = [];
    for (const [method, url] of cases) {
      statuses.push([method, url, (await send(root, method, url, {})).status, (await send(root, method, url)).status]);
    }
    expect(statuses).toEqual(cases.map(([method, url, status]) => [method, url, status, status]));
    expect(await stored(tasksTable, task.id)).toMatchObject({ title: task.title, status: "TODO", notes: "Keep", assigneeId: worker.id });
    expect(await stored(projectsTable, project.id)).toMatchObject({ name: project.name, description: "Keep", status: project.status });
  });
});

const LONG = "Line one\nLine two";
const TASK_TEXT = { description: LONG, objective: LONG, requirements: LONG, deliverables: LONG, notes: LONG, assignmentNote: LONG };
const blanks = (fields: object) => Object.fromEntries(Object.keys(fields).map((key) => [key, ""]));

// The bodies are the fullest and the emptiest ones of the screens, as listed in tests/unit/web-request-bodies.test.ts.
describe("tasks", () => {
  async function create(user: SeededUser, body: Record<string, unknown>) {
    const res = await send(user, "post", "/tasks", body);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    taskIds.push(res.body.id);
    return stored(tasksTable, res.body.id);
  }

  async function places() {
    const project = await newProject();
    const [subproject] = await db.insert(subprojectsTable).values({ projectId: project.id, name: "Body part" }).returning();
    return { projectId: project.id, subprojectId: subproject.id };
  }

  it("saves a new task as the form sends it, full and nearly empty", async () => {
    const full = {
      title: "Edit reel", status: "TODO", priority: "MEDIUM", ...(await places()), assigneeId: worker.id, coAssignees: [helper.id],
      startDate: "2026-12-29T18:30:00.000Z", dueDate: "2026-12-30T18:30:00.000Z", ...TASK_TEXT,
    };
    expectSaved(await create(root, full), full);
    const empty = { title: "Edit reel", status: "TODO", priority: "MEDIUM", ...blanks(TASK_TEXT), coAssignees: [] };
    expectSaved(await create(root, empty), empty);
  });

  it("saves an employee's request as the form sends it", async () => {
    const body = { title: "New banner", priority: "HIGH", dueDate: "2026-12-30T18:30:00.000Z", description: "" };
    const row = await create(worker, body);
    expectSaved(row, body);
    expect(row).toMatchObject({ status: "TODO", approvalStatus: "PENDING", requestedBy: worker.id, assigneeId: worker.id });
  });

  it("saves an edit that changes every field, then one that clears them", async () => {
    const task = await newTask();
    const edit = {
      title: "Edit reel 2", status: "DONE", priority: "URGENT", ...(await places()), assigneeId: helper.id, coAssignees: [worker.id, helper.id],
      startDate: "2026-12-09T18:30:00.000Z", dueDate: "2026-12-11T18:30:00.000Z", ...TASK_TEXT,
    };
    expect((await send(root, "patch", `/tasks/${task.id}`, edit)).status).toBe(200);
    expectSaved(await stored(tasksTable, task.id), edit);

    const cleared = { ...blanks(TASK_TEXT), projectId: null, subprojectId: null, assigneeId: null, coAssignees: [], startDate: null, dueDate: null };
    expect((await send(root, "patch", `/tasks/${task.id}`, cleared)).status).toBe(200);
    expectSaved(await stored(tasksTable, task.id), cleared);
  });

  it("ignores approval fields and server fields in an employee's request", async () => {
    const approval = {
      approvedBy: manager.id, approvedAt: "2026-01-01T00:00:00.000Z", managerApprovedBy: manager.id, managerApprovedAt: "2026-01-01T00:00:00.000Z",
      rejectionReason: "Not needed",
    };
    const row = await create(worker, { title: "Approve me", ...approval });
    expect(row).toMatchObject({
      approvalStatus: "PENDING", approvedBy: null, approvedAt: null, managerApprovedBy: null, managerApprovedAt: null, rejectionReason: null,
    });

    const withServerFields = await create(worker, {
      title: "Old row", ...approval, createdBy: manager.id, updatedBy: manager.id, deletedBy: manager.id,
      updatedAt: "2020-01-01T00:00:00.000Z", deletedAt: "2020-01-01T00:00:00.000Z",
    });
    expect(withServerFields).toMatchObject({ approvedBy: null, managerApprovedBy: null, createdBy: worker.id, updatedBy: null, deletedAt: null, deletedBy: null });
    expect(withServerFields.updatedAt.getTime()).toBeGreaterThan(Date.now() - 60 * 60 * 1000);
  });

  it("ignores server fields from a manager, and still takes the approval fields a manager may send", async () => {
    const row = await create(manager, {
      title: "Imported", rejectionReason: "Sent back once", managerApprovedBy: root.id, createdBy: worker.id, deletedBy: worker.id,
      updatedAt: "2020-01-01T00:00:00.000Z",
    });
    expect(row).toMatchObject({ rejectionReason: "Sent back once", managerApprovedBy: root.id, createdBy: manager.id, deletedBy: null });

    const sentBack = JSON.parse(JSON.stringify({ ...row, notes: "Seen", createdBy: worker.id, updatedBy: worker.id, deletedBy: worker.id, deletedAt: new Date() }));
    expect((await send(manager, "patch", `/tasks/${row.id}`, sentBack)).status).toBe(200);
    expect(await stored(tasksTable, row.id)).toMatchObject({ notes: "Seen", createdBy: manager.id, updatedBy: manager.id, deletedAt: null, deletedBy: null });
  });

  it("still refuses an employee's edit of a pending request that names a field outside the request", async () => {
    const task = await newTask({ approvalStatus: "PENDING", requestedBy: worker.id });
    expect((await send(worker, "patch", `/tasks/${task.id}`, { title: "Better title", updatedBy: worker.id })).status).toBe(403);
    expect((await send(worker, "patch", `/tasks/${task.id}`, { title: "Better title" })).status).toBe(200);
  });

  it("saves dependencies, their override and checklist items", async () => {
    const [task, before] = [await newTask(), await newTask()];
    const dependency = await send(root, "post", `/tasks/${task.id}/dependencies`, { dependsOnTaskId: before.id });
    expect(dependency.status).toBe(201);
    const override = { reason: "The client agreed" };
    expect((await send(root, "post", `/tasks/${task.id}/dependencies/${dependency.body.id}/override`, override)).status).toBe(200);
    expect(await stored(taskDependenciesTable, dependency.body.id)).toMatchObject({ dependsOnTaskId: before.id, overrideReason: override.reason });

    const item = await send(root, "post", `/tasks/${task.id}/checklists`, { title: "Export", sortOrder: 2 });
    expect(item.status).toBe(201);
    expect(await stored(taskChecklistsTable, item.body.id)).toMatchObject({ title: "Export", sortOrder: 2, isCompleted: false });
    for (const [body, isCompleted] of [[{ isCompleted: true }, true], [{}, false]] as const) {
      expect((await send(root, "patch", `/tasks/${task.id}/checklists/${item.body.id}`, body)).status).toBe(200);
      expect((await stored(taskChecklistsTable, item.body.id)).isCompleted).toBe(isCompleted);
    }
  });

  it("moves a task to another person", async () => {
    const task = await newTask();
    const res = await send(root, "post", "/workload/reassign", { taskId: task.id, newAssigneeId: helper.id, reason: "Overloaded" });
    expect(res.status).toBe(200);
    expect(await stored(tasksTable, task.id)).toMatchObject({ assigneeId: helper.id, reassignmentReason: "Overloaded" });
  });
});

describe("projects", () => {
  async function create(body: Record<string, unknown>) {
    const res = await send(root, "post", "/projects", body);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    projectIds.push(res.body.id);
    return stored(projectsTable, res.body.id);
  }
  const full = () => ({
    name: "Website", description: LONG, status: "IN_PROGRESS", priority: "HIGH", clientId: null, startDate: "2026-12-01", dueDate: "2026-12-31",
    assignedTo: worker.id, assignmentDescription: LONG, coAssignees: [worker.id, helper.id],
  });
  const empty = {
    name: "Website", description: null, status: "NOT_STARTED", priority: "MEDIUM", clientId: null, startDate: null, dueDate: null,
    assignedTo: null, assignmentDescription: null, coAssignees: [],
  };

  it("saves a new project as the form sends it, full and nearly empty", async () => {
    expectSaved(await create(full()), full());
    expectSaved(await create(empty), empty);
  });

  it("ignores an activity timeline in a new project", async () => {
    const row = await create({ ...empty, activityTimeline: [{ type: "COMPLETED", message: "Never happened" }] });
    expect(row.activityTimeline).toEqual([]);
  });

  it("saves an edit that changes every field, then one that clears them", async () => {
    const project = await newProject();
    for (const body of [full(), empty]) {
      expect((await send(root, "patch", `/projects/${project.id}`, body)).status).toBe(200);
      expectSaved(await stored(projectsTable, project.id), body);
    }
  });

  it("saves progress and completion notes", async () => {
    const project = await newProject({ status: "IN_PROGRESS" });
    const progress = { completionPercentage: 40, completionNotes: "Half done" };
    expect((await send(root, "patch", `/projects/${project.id}`, progress)).status).toBe(200);
    expect(await stored(projectsTable, project.id)).toMatchObject(progress);

    const done = { status: "COMPLETED", completionNotes: "Project completed", completionPercentage: 100 };
    expect((await send(root, "patch", `/projects/${project.id}`, done)).status).toBe(200);
    expect(await stored(projectsTable, project.id)).toMatchObject(done);
  });

  it("completes a project with notes, and with no body at all", async () => {
    for (const [body, notes] of [
      [{ completionNotes: "All delivered" }, "All delivered"],
      [{ notes: "Signed off" }, "Signed off"],
      [undefined, "Marked completed by manager"],
    ] as const) {
      const project = await newProject({ status: "IN_PROGRESS" });
      expect((await send(root, "post", `/projects/${project.id}/complete`, body)).status).toBe(200);
      expect(await stored(projectsTable, project.id)).toMatchObject({ status: "COMPLETED", completionPercentage: 100, completionNotes: notes });
    }
  });

  it("saves subprojects, full and cleared", async () => {
    const project = await newProject();
    const text = { description: LONG, objective: LONG, requirements: LONG, deliverables: LONG, notes: LONG };
    const body = { name: "Design", status: "IN_PROGRESS", priority: "HIGH", assignedTo: worker.id, ...text, startDate: "2026-12-01", dueDate: "2026-12-31" };
    const cleared = { name: "Design", status: "IN_PROGRESS", priority: "MEDIUM", assignedTo: "", ...blanks(text), startDate: "", dueDate: "" };
    for (const values of [body, cleared]) {
      const res = await send(root, "post", `/projects/${project.id}/subprojects`, values);
      expect(res.status).toBe(201);
      expectSaved(await stored(subprojectsTable, res.body.id), values);
    }
    const [row] = await db.select().from(subprojectsTable).where(eq(subprojectsTable.projectId, project.id)).limit(1);
    for (const values of [body, cleared]) {
      expect((await send(root, "patch", `/projects/${project.id}/subprojects/${row.id}`, values)).status).toBe(200);
      expectSaved(await stored(subprojectsTable, row.id), values);
    }
  });

  it("saves milestones", async () => {
    const project = await newProject();
    const body = { title: "First cut", description: "Rough edit", dueDate: "2026-12-31", orderIndex: 3 };
    const res = await send(root, "post", `/projects/${project.id}/milestones`, body);
    expect(res.status).toBe(201);
    expectSaved(await stored(projectMilestonesTable, res.body.id), body);
    const edit = { title: "Final cut", description: null, dueDate: null, status: "COMPLETED", orderIndex: 1 };
    expect((await send(root, "patch", `/projects/${project.id}/milestones/${res.body.id}`, edit)).status).toBe(200);
    expectSaved(await stored(projectMilestonesTable, res.body.id), edit);
    expect((await send(root, "post", `/projects/${project.id}/milestones`, { title: "Only a title" })).status).toBe(201);
  });

  it("saves project requests and the decision on them", async () => {
    const project = await newProject();
    const body = { requestType: "DEADLINE_EXTENSION", title: "More time", description: LONG };
    const res = await send(root, "post", `/projects/${project.id}/requests`, body);
    expect(res.status).toBe(201);
    expectSaved(await stored(projectRequestsTable, res.body.id), body);
    for (const decision of [{ status: "APPROVED", adminNotes: "Fine" }, { status: "REJECTED" }]) {
      expect((await send(root, "patch", `/projects/requests/${res.body.id}/status`, decision)).status).toBe(200);
      expectSaved(await stored(projectRequestsTable, res.body.id), decision);
    }
  });
});

describe("time", () => {
  it("saves a finished entry with every field, and one with none", async () => {
    const project = await newProject();
    const body = {
      description: "Editing", projectId: project.id, minutes: 90, billable: false, startedAt: "2026-12-29T04:30:00.000Z", endedAt: "2026-12-29T06:00:00.000Z",
    };
    const res = await send(manager, "post", "/time/timer", body);
    expect(res.status).toBe(201);
    const { description, minutes, billable, ...same } = body;
    expectSaved(await stored(timeEntriesTable, res.body.id), { ...same, note: description, durationMin: minutes, isBillable: billable });

    const bare = await send(manager, "post", "/time/timer", {});
    expect(bare.status).toBe(201);
    expect(await stored(timeEntriesTable, bare.body.id)).toMatchObject({ userId: manager.id, durationMin: null, isBillable: true });
  });

  it("starts a timer with every field, and with none", async () => {
    const [task, project] = [await newTask(), await newProject()];
    const res = await send(manager, "post", "/time/start", { taskId: task.id, projectId: project.id, note: "Colour", billable: false });
    expect(res.status).toBe(201);
    expect(await stored(timeEntriesTable, res.body.id)).toMatchObject({ taskId: task.id, projectId: project.id, note: "Colour", isBillable: false, endedAt: null });

    const bare = await send(manager, "post", "/time/start", {});
    expect(bare.status).toBe(201);
    expect(await stored(timeEntriesTable, bare.body.id)).toMatchObject({ taskId: null, projectId: null, isBillable: true });
  });
});

describe("work reports", () => {
  it("takes a report through every step with the bodies the editor sends", async () => {
    const range = { startDate: "2026-12-01", endDate: "2026-12-31" };
    const draft = { title: "December", period: "Monthly", ...range, employeeName: "Body Worker", employeeDesignation: "EMPLOYEE" };
    const created = await send(worker, "post", "/work-reports", draft);
    expect(created.status).toBe(201);
    const reportId = created.body.id;
    reportIds.push(reportId);
    expectSaved(await stored(workReportsTable, reportId), draft);

    const url = `/work-reports/${reportId}`;
    const step = async (user: SeededUser, path: string, body?: unknown) => {
      const res = await send(user, "post", `${url}/${path}`, body);
      expect(res.status, `${path}: ${JSON.stringify(res.body)}`).toBe(200);
      return stored(workReportsTable, reportId);
    };
    const save = async (body: Record<string, unknown>) => {
      const res = await send(worker, "put", url, body);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expectSaved(await stored(workReportsTable, reportId), body);
    };

    const line = {
      id: id(), projectId: id(), projectName: "Site", clientName: "Acme", taskDescription: LONG, completionPercentage: 75, hoursSpent: 12.5,
      status: "Completed", managerComment: "",
    };
    // What the editor sends for a line without a project whose numbers were cleared.
    const blankLine = {
      id: id(), projectId: "none", projectName: "", clientName: "", taskDescription: "", completionPercentage: 0, hoursSpent: 0,
      status: "In Progress", managerComment: "",
    };
    const text = { employeeName: "Body Worker", employeeDesignation: "Editor", clientHandled: "Acme", selfAssessment: LONG, summary: LONG };
    await save({ title: "December", period: "Monthly", ...range, ...text, projects: [line] });
    await step(worker, "submit");
    const sentBack = await step(manager, "request-changes", { managerFeedback: LONG, projectComments: [{ projectId: line.id, comment: "More detail" }] });
    expect(sentBack).toMatchObject({ status: "Needs Changes", managerFeedback: LONG, projects: [{ ...line, managerComment: "More detail" }] });

    await save({ title: "", period: "Monthly", startDate: "", endDate: "", ...blanks(text), projects: [] });
    await save({ title: "", period: "Monthly", startDate: "", endDate: "", ...blanks(text), projects: [blankLine] });
    await step(worker, "submit");
    expect((await step(manager, "request-changes", { managerFeedback: "", projectComments: [] })).managerFeedback).toBe("Modifications requested by manager.");
    await step(worker, "submit");
    await step(manager, "approve");

    expect(await step(worker, "request-reopen", { reason: "Missed a project" })).toMatchObject({ reopenStatus: "Pending", reopenReason: "Missed a project" });
    expect(await step(manager, "review-reopen", { action: "reject" })).toMatchObject({ status: "Approved", reopenStatus: "Rejected" });
    await step(worker, "request-reopen", { reason: "Missed a project" });
    expect(await step(manager, "review-reopen", { action: "approve", reviewComment: "Go on" })).toMatchObject({
      status: "Needs Changes", reopenStatus: "Approved", managerFeedback: "Report reopened by Manager. Go on",
    });
  });

  it("creates a report from an empty body", async () => {
    const res = await send(worker, "post", "/work-reports", {});
    expect(res.status).toBe(201);
    reportIds.push(res.body.id);
    expect(await stored(workReportsTable, res.body.id)).toMatchObject({ employeeName: "Body Worker", period: "Monthly", projects: [], status: "Draft" });
  });
});
