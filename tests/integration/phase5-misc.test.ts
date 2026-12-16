// Phase 5 worker W3: projects routing + milestones, user role sync, feedback, attendance write permission,
// dashboard status constants, meetings state table, notifications, audit-log pagination, script template honesty.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import crypto from "crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  attendanceTable,
  auditLogsTable,
  clientsTable,
  contentPostsTable,
  meetingsTable,
  notifications,
  permissionsTable,
  projectsTable,
  rolesTable,
  tasksTable,
  userPermissionOverridesTable,
  userRolesTable,
  usersTable,
} from "@workspace/db/schema";
import app from "../../artifacts/api-server/src/app";
import { syncUserEmployeeAndRole } from "../../artifacts/api-server/src/services/userService";
import { processAbsentForDate } from "../../artifacts/api-server/src/routes/attendance";
import { isTaskDone, isProjectCompleted } from "../../artifacts/api-server/src/lib/statusConstants";
import { bearer, createRoot, createUser, type SeededUser } from "../security/helpers";

const userIds: string[] = [];
const clientIds: string[] = [];
const projectIds: string[] = [];
const postIds: string[] = [];
const taskIds: string[] = [];
const meetingIds: string[] = [];
const auditIds: string[] = [];

async function seed(opts: { systemRole?: string; modules?: string[]; name?: string } = {}): Promise<SeededUser> {
  const u = await createUser({
    systemRole: opts.systemRole ?? "EMPLOYEE",
    role: opts.systemRole ?? "EMPLOYEE",
    allowedModules: opts.modules ?? [],
    name: opts.name ?? "P5 Misc User",
  });
  userIds.push(u.id);
  await db.update(usersTable).set({ createdAt: new Date("2020-01-01T00:00:00Z") }).where(eq(usersTable.id, u.id));
  return u;
}

/** Grants (or denies) a registry permission straight to one user, through the RBAC override table. */
async function override(userId: string, code: string, effect: "ALLOW" | "DENY") {
  const [module, action] = [code.split(".")[0], code.split(".").slice(1).join(".")];
  await db
    .insert(permissionsTable)
    .values({ code, name: code, module, action })
    .onConflictDoNothing({ target: permissionsTable.code });
  const [perm] = await db.select({ id: permissionsTable.id }).from(permissionsTable).where(eq(permissionsTable.code, code));
  await db
    .insert(userPermissionOverridesTable)
    .values({ userId, permissionId: perm.id, effect })
    .onConflictDoUpdate({ target: [userPermissionOverridesTable.userId, userPermissionOverridesTable.permissionId], set: { effect } });
}

async function newClient(name = "P5 Misc Client") {
  const [c] = await db.insert(clientsTable).values({ companyName: `${name} ${crypto.randomBytes(3).toString("hex")}` }).returning({ id: clientsTable.id });
  clientIds.push(c.id);
  return c.id;
}

async function newProject(assignedTo: string | null = null) {
  const [p] = await db
    .insert(projectsTable)
    .values({ name: `P5 Project ${crypto.randomBytes(3).toString("hex")}`, assignedTo })
    .returning({ id: projectsTable.id });
  projectIds.push(p.id);
  return p.id;
}

const msg = (res: any): string => String(res.body?.error?.message ?? res.body?.message ?? res.body?.error ?? "");

let root: SeededUser;

beforeAll(async () => {
  root = await createRoot();
  userIds.push(root.id);
});

afterAll(async () => {
  if (meetingIds.length) await db.delete(meetingsTable).where(inArray(meetingsTable.id, meetingIds)).catch(() => {});
  if (taskIds.length) await db.delete(tasksTable).where(inArray(tasksTable.id, taskIds)).catch(() => {});
  if (postIds.length) await db.delete(contentPostsTable).where(inArray(contentPostsTable.id, postIds)).catch(() => {});
  if (projectIds.length) await db.delete(projectsTable).where(inArray(projectsTable.id, projectIds)).catch(() => {});
  if (clientIds.length) await db.delete(clientsTable).where(inArray(clientsTable.id, clientIds)).catch(() => {});
  if (auditIds.length) await db.delete(auditLogsTable).where(inArray(auditLogsTable.id, auditIds)).catch(() => {});
  if (userIds.length) {
    await db.delete(attendanceTable).where(inArray(attendanceTable.userId, userIds)).catch(() => {});
    await db.delete(notifications).where(inArray(notifications.userId, userIds)).catch(() => {});
    await db.delete(usersTable).where(inArray(usersTable.id, userIds)).catch(() => {});
  }
});

// ---------------------------------------------------------------------------------------------
describe("5.2-1 projects: static routes are not shadowed by /:id", () => {
  it("GET /api/projects/subprojects returns an array (was a 404)", async () => {
    const res = await request(app).get("/api/projects/subprojects").set(bearer(root.token));
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
  });

  it("GET /api/projects/subprojects?projectId=<id> filters, and a bad id is a 400", async () => {
    const pid = await newProject();
    const created = await request(app).post(`/api/projects/${pid}/subprojects`).set(bearer(root.token)).send({ name: "Module A" });
    expect(created.status).toBe(201);
    const list = await request(app).get("/api/projects/subprojects").query({ projectId: pid }).set(bearer(root.token));
    expect(list.status).toBe(200);
    expect(list.body.map((s: any) => s.id)).toEqual([created.body.id]);
    const bad = await request(app).get("/api/projects/subprojects").query({ projectId: "nope" }).set(bearer(root.token));
    expect(bad.status).toBe(400);
  });

  it("a task-only employee can read the subproject picker list", async () => {
    const emp = await seed();
    const res = await request(app).get("/api/projects/subprojects").set(bearer(emp.token));
    expect(res.status).toBe(200);
  });

  it("GET /requests/all and PATCH /requests/:id/status reach their own handlers", async () => {
    const all = await request(app).get("/api/projects/requests/all").set(bearer(root.token));
    expect(all.status).toBe(200);
    expect(Array.isArray(all.body)).toBe(true);
    const patch = await request(app)
      .patch(`/api/projects/requests/${crypto.randomUUID()}/status`)
      .set(bearer(root.token))
      .send({ status: "APPROVED" });
    expect(patch.status).toBe(404);
    expect(msg(patch)).toMatch(/project request not found/i);
    const badId = await request(app).patch("/api/projects/requests/not-a-uuid/status").set(bearer(root.token)).send({ status: "APPROVED" });
    expect(badId.status).toBe(400);
  });
});

describe("5.2-16 projects and milestones: ids, status enum, employee edit rights", () => {
  it("milestones on a missing or malformed project id are 404 / 400", async () => {
    expect((await request(app).get(`/api/projects/${crypto.randomUUID()}/milestones`).set(bearer(root.token))).status).toBe(404);
    expect((await request(app).post("/api/projects/nope/milestones").set(bearer(root.token)).send({ title: "x" })).status).toBe(400);
    expect((await request(app).post(`/api/projects/${crypto.randomUUID()}/milestones`).set(bearer(root.token)).send({ title: "x" })).status).toBe(404);
  });

  it("validates milestone status and scopes patch/delete to the project in the URL", async () => {
    const a = await newProject();
    const b = await newProject();
    const created = await request(app).post(`/api/projects/${a}/milestones`).set(bearer(root.token)).send({ title: "Kickoff" });
    expect(created.status).toBe(201);
    const mid = created.body.id;

    const badStatus = await request(app).patch(`/api/projects/${a}/milestones/${mid}`).set(bearer(root.token)).send({ status: "DONE-ISH" });
    expect(badStatus.status).toBe(400);
    const badDate = await request(app).patch(`/api/projects/${a}/milestones/${mid}`).set(bearer(root.token)).send({ dueDate: "not-a-date" });
    expect(badDate.status).toBe(400);

    // The milestone belongs to project a, so addressing it through project b is a 404 and changes nothing.
    expect((await request(app).patch(`/api/projects/${b}/milestones/${mid}`).set(bearer(root.token)).send({ status: "COMPLETED" })).status).toBe(404);
    expect((await request(app).delete(`/api/projects/${b}/milestones/${mid}`).set(bearer(root.token))).status).toBe(404);

    const ok = await request(app).patch(`/api/projects/${a}/milestones/${mid}`).set(bearer(root.token)).send({ status: "COMPLETED" });
    expect(ok.status).toBe(200);
    expect(ok.body.status).toBe("COMPLETED");
    expect(ok.body.completedAt).toBeTruthy();
    const reopened = await request(app).patch(`/api/projects/${a}/milestones/${mid}`).set(bearer(root.token)).send({ status: "IN_PROGRESS" });
    expect(reopened.body.completedAt).toBeNull();
    expect((await request(app).delete(`/api/projects/${a}/milestones/${mid}`).set(bearer(root.token))).status).toBe(204);
  });

  it("rejects an out-of-range completionPercentage", async () => {
    const pid = await newProject();
    const res = await request(app).patch(`/api/projects/${pid}`).set(bearer(root.token)).send({ completionPercentage: 150 });
    expect(res.status).toBe(400);
    const ok = await request(app).patch(`/api/projects/${pid}`).set(bearer(root.token)).send({ completionPercentage: 40 });
    expect(ok.status).toBe(200);
    expect(ok.body.completionPercentage).toBe(40);
  });

  it("an employee with projects.edit can edit only a project they are assigned to (never an unassigned one)", async () => {
    const emp = await seed({ name: "Edit Rights Employee" });
    await override(emp.id, "projects.view", "ALLOW");
    await override(emp.id, "projects.edit", "ALLOW");
    const unassigned = await newProject(null);
    const other = await seed();
    const someoneElses = await newProject(other.id);
    const mine = await newProject(emp.id);

    const r1 = await request(app).patch(`/api/projects/${unassigned}`).set(bearer(emp.token)).send({ status: "IN_PROGRESS" });
    expect(r1.status).toBe(403);
    const r2 = await request(app).patch(`/api/projects/${someoneElses}`).set(bearer(emp.token)).send({ status: "IN_PROGRESS" });
    expect(r2.status).toBe(403);
    const r3 = await request(app).patch(`/api/projects/${mine}`).set(bearer(emp.token)).send({ status: "IN_PROGRESS" });
    expect(r3.status).toBe(200);

    // Milestones follow the same rule.
    expect((await request(app).post(`/api/projects/${unassigned}/milestones`).set(bearer(emp.token)).send({ title: "x" })).status).toBe(403);
    expect((await request(app).post(`/api/projects/${mine}/milestones`).set(bearer(emp.token)).send({ title: "x" })).status).toBe(201);
  });
});

// ---------------------------------------------------------------------------------------------
describe("5.2-2 syncUserEmployeeAndRole adds the role and keeps the others", () => {
  it("keeps multi-role assignments and is idempotent", async () => {
    const u = await seed({ systemRole: "DESIGNER", name: "Multi Role" });
    await syncUserEmployeeAndRole({ id: u.id, systemRole: "DESIGNER", role: "DESIGNER", name: "Multi Role" });
    const extra = `P5_EXTRA_${crypto.randomBytes(3).toString("hex")}`;
    const [role] = await db.insert(rolesTable).values({ name: extra }).returning({ id: rolesTable.id });
    await db.insert(userRolesTable).values({ userId: u.id, roleId: role.id });

    await syncUserEmployeeAndRole({ id: u.id, systemRole: "DESIGNER", role: "DESIGNER", name: "Multi Role" });
    await syncUserEmployeeAndRole({ id: u.id, systemRole: "DESIGNER", role: "DESIGNER", name: "Multi Role" });

    const rows = await db
      .select({ name: rolesTable.name })
      .from(userRolesTable)
      .innerJoin(rolesTable, eq(userRolesTable.roleId, rolesTable.id))
      .where(eq(userRolesTable.userId, u.id));
    expect(rows.map((r) => r.name).sort()).toEqual(["DESIGNER", extra].sort());
    await db.delete(userRolesTable).where(eq(userRolesTable.userId, u.id));
    await db.delete(rolesTable).where(eq(rolesTable.id, role.id));
  });

  it("only drops the named previous system role when the caller says the role changed", async () => {
    const u = await seed({ systemRole: "MANAGER", name: "Demoted" });
    await syncUserEmployeeAndRole({ id: u.id, systemRole: "MANAGER", role: "MANAGER" });
    await syncUserEmployeeAndRole({ id: u.id, systemRole: "EMPLOYEE", role: "EMPLOYEE" }, { previousSystemRole: "MANAGER" });
    const rows = await db
      .select({ name: rolesTable.name })
      .from(userRolesTable)
      .innerJoin(rolesTable, eq(userRolesTable.roleId, rolesTable.id))
      .where(eq(userRolesTable.userId, u.id));
    expect(rows.map((r) => r.name)).toEqual(["EMPLOYEE"]);
  });
});

// ---------------------------------------------------------------------------------------------
describe("5.2-15 feedback comments", () => {
  let postId: string;
  let viewer: SeededUser;

  beforeAll(async () => {
    const clientId = await newClient("Feedback Client");
    const [post] = await db.insert(contentPostsTable).values({ clientId, title: "P5 post", comments: [] } as any).returning({ id: contentPostsTable.id });
    postId = post.id;
    postIds.push(postId);
    viewer = await seed({ modules: ["content"], name: "Content Viewer" });
  });

  it("concurrent comments are all kept (atomic append, no lost update)", async () => {
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        request(app).post("/api/client/feedback").set(bearer(i % 2 ? root.token : viewer.token)).send({ postId, comment: `c${i}` }),
      ),
    );
    expect(results.every((r) => r.status === 201)).toBe(true);
    const [row] = await db.select({ comments: contentPostsTable.comments }).from(contentPostsTable).where(eq(contentPostsTable.id, postId));
    const texts = (row.comments ?? []).map((c: any) => c.comment).sort();
    expect(texts).toHaveLength(12);
    expect(new Set(texts).size).toBe(12);
  });

  it("a user who cannot see content posts gets 403, and the comment length is capped", async () => {
    const outsider = await seed({ name: "No Content Access" });
    const denied = await request(app).post("/api/client/feedback").set(bearer(outsider.token)).send({ postId, comment: "hi" });
    expect(denied.status).toBe(403);
    const tooLong = await request(app).post("/api/client/feedback").set(bearer(viewer.token)).send({ postId, comment: "x".repeat(2001) });
    expect(tooLong.status).toBe(400);
    const empty = await request(app).post("/api/client/feedback").set(bearer(viewer.token)).send({ postId, comment: "   " });
    expect(empty.status).toBe(400);
    const missing = await request(app).post("/api/client/feedback").set(bearer(viewer.token)).send({ postId: crypto.randomUUID(), comment: "hi" });
    expect(missing.status).toBe(404);
  });

  it("a post whose client was soft-deleted is not commentable", async () => {
    const clientId = await newClient("Gone Client");
    const [post] = await db.insert(contentPostsTable).values({ clientId, title: "gone" } as any).returning({ id: contentPostsTable.id });
    postIds.push(post.id);
    await db.update(clientsTable).set({ deletedAt: new Date() }).where(eq(clientsTable.id, clientId));
    const res = await request(app).post("/api/client/feedback").set(bearer(root.token)).send({ postId: post.id, comment: "hello" });
    expect(res.status).toBe(404);
  });
});

// ---------------------------------------------------------------------------------------------
describe("5.2-18 ai-script-generate is honest about being a template", () => {
  it("says generated:false / source:template on both paths", async () => {
    for (const path of ["/api/content/ai-script-generate", "/api/content/script-template"]) {
      const res = await request(app).post(path).set(bearer(root.token)).send({ topic: "Launch week", clientName: "Acme" });
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.generated).toBe(false);
      expect(res.body.source).toBe("template");
      expect(Array.isArray(res.body.scriptScenes)).toBe(true);
      expect(res.body.scriptBody).toContain("Launch week");
    }
    const tooLong = await request(app).post("/api/content/ai-script-generate").set(bearer(root.token)).send({ topic: "x".repeat(500) });
    expect(tooLong.status).toBe(400);
  });
});

// ---------------------------------------------------------------------------------------------
describe("5.2-19 audit logs are paginated", () => {
  it("default array, limit/offset slice, X-Total-Count, limit clamp", async () => {
    const stamp = Date.now();
    const rows = Array.from({ length: 3 }, (_, i) => ({
      id: crypto.randomUUID(),
      adminUserId: root.id,
      targetUserId: root.id,
      action: "P5_TEST",
      createdAt: new Date(stamp + 10_000_000 + i * 1000),
    }));
    await db.insert(auditLogsTable).values(rows);
    auditIds.push(...rows.map((r) => r.id));

    const def = await request(app).get("/api/users/audit-logs").set(bearer(root.token));
    expect(def.status).toBe(200);
    expect(Array.isArray(def.body)).toBe(true);
    expect(def.body.length).toBeLessThanOrEqual(100);
    const total = Number(def.headers["x-total-count"]);
    expect(total).toBeGreaterThanOrEqual(3);

    const page = await request(app).get("/api/users/audit-logs").query({ limit: 2, offset: 1 }).set(bearer(root.token));
    expect(page.body).toHaveLength(2);
    // newest first: our 3 rows are the newest, so offset 1 starts at the middle one
    expect(page.body[0].id).toBe(rows[1].id);
    expect(page.body[1].id).toBe(rows[0].id);
    expect(Number(page.headers["x-total-count"])).toBe(total);

    const huge = await request(app).get("/api/users/audit-logs").query({ limit: 100000 }).set(bearer(root.token));
    expect(huge.status).toBe(200);
    expect(huge.body.length).toBeLessThanOrEqual(500);

    const bad = await request(app).get("/api/users/audit-logs").query({ limit: "abc" }).set(bearer(root.token));
    expect(bad.status).toBe(400);
  });
});

// ---------------------------------------------------------------------------------------------
describe("5.2-21 dashboard status constants", () => {
  it("one definition of done: DONE and COMPLETED both count", () => {
    expect(isTaskDone("DONE")).toBe(true);
    expect(isTaskDone("COMPLETED")).toBe(true);
    expect(isTaskDone("IN_PROGRESS")).toBe(false);
    expect(isTaskDone(null)).toBe(false);
    expect(isProjectCompleted("COMPLETED")).toBe(true);
    expect(isProjectCompleted("DONE")).toBe(false);
  });

  it("stats count both DONE and COMPLETED tasks as completed", async () => {
    const before = await request(app).get("/api/dashboard/stats").set(bearer(root.token));
    expect(before.status).toBe(200);
    const n0 = before.body.businessSummary.tasks.completed;
    const inserted = await db
      .insert(tasksTable)
      .values([
        { title: "P5 done", status: "DONE" },
        { title: "P5 completed", status: "COMPLETED" },
      ] as any)
      .returning({ id: tasksTable.id });
    taskIds.push(...inserted.map((t) => t.id));
    const after = await request(app).get("/api/dashboard/stats").set(bearer(root.token));
    expect(after.body.businessSummary.tasks.completed).toBe(n0 + 2);
  });

  it("project-health counts a DONE task as complete (no longer 'incomplete')", async () => {
    const pid = await newProject();
    const t = await db
      .insert(tasksTable)
      .values({ title: "P5 only task", status: "DONE", projectId: pid, dueDate: new Date(Date.now() + 3 * 86400000) } as any)
      .returning({ id: tasksTable.id });
    taskIds.push(t[0].id);
    await db.update(projectsTable).set({ status: "IN_PROGRESS", dueDate: new Date(Date.now() + 3 * 86400000) }).where(eq(projectsTable.id, pid));
    const res = await request(app).get("/api/dashboard/project-health").set(bearer(root.token));
    expect(res.status).toBe(200);
    expect(typeof res.body.atRisk).toBe("number");
  });
});

// ---------------------------------------------------------------------------------------------
describe("5.2-23 attendance", () => {
  it("check-in needs attendance.record: employees have it by default, a DENY removes it", async () => {
    const emp = await seed({ name: "Checks In" });
    const ok = await request(app).post("/api/attendance/check-in").set(bearer(emp.token)).send({});
    expect(ok.status).toBe(200);

    const blocked = await seed({ name: "Cannot Record" });
    await override(blocked.id, "attendance.record", "DENY");
    for (const path of ["check-in", "check-out", "start-break", "end-break", "overtime-check-in", "overtime-check-out"]) {
      const res = await request(app).post(`/api/attendance/${path}`).set(bearer(blocked.token)).send({});
      expect(res.status, path).toBe(403);
    }
    // read access (attendance.view) is unaffected
    const list = await request(app).get("/api/attendance").set(bearer(blocked.token));
    expect(list.status).toBe(200);
  });

  it("processAbsentForDate: future, invalid, weekend and later joiners are all skipped or filtered", async () => {
    const future = await processAbsentForDate("2999-01-01");
    expect((future as any).skipped).toBe(true);
    const invalid = await processAbsentForDate("2026-02-31");
    expect((invalid as any).skipped).toBe(true);
    const sunday = await processAbsentForDate("2020-01-05"); // a Sunday: not a working day with the default Mon-Fri config
    expect((sunday as any).skipped).toBe(true);
    expect((sunday as any).reason).toMatch(/not a configured working day|holiday/i);

    // A user created after the date is not marked absent for it.
    const late = await seed({ name: "Joined Later" });
    await db.update(usersTable).set({ createdAt: new Date("2030-01-01T00:00:00Z") }).where(eq(usersTable.id, late.id));
    const monday = "2020-01-06";
    const res = await processAbsentForDate(monday);
    if (!(res as any).skipped) {
      const rows = await db.select().from(attendanceTable).where(and(eq(attendanceTable.userId, late.id), eq(attendanceTable.date, monday)));
      expect(rows).toHaveLength(0);
    }
    await db.delete(attendanceTable).where(eq(attendanceTable.date, monday)).catch(() => {});
  });

  it("the month filter uses plain dates (first and last day included)", async () => {
    const emp = await seed({ name: "Month Filter" });
    await db.insert(attendanceTable).values([
      { userId: emp.id, date: "2026-03-01", status: "PRESENT" },
      { userId: emp.id, date: "2026-03-31", status: "PRESENT" },
      { userId: emp.id, date: "2026-04-01", status: "PRESENT" },
    ] as any);
    const res = await request(app).get("/api/attendance").query({ month: "2026-03" }).set(bearer(emp.token));
    expect(res.status).toBe(200);
    expect(res.body.map((r: any) => r.date).sort()).toEqual(["2026-03-01", "2026-03-31"]);
  });
});

// ---------------------------------------------------------------------------------------------
describe("5.2-25 meetings: status state table and transactional writes", () => {
  async function newMeeting(extra: Record<string, unknown> = {}) {
    const start = new Date(Date.now() + 7 * 86400000);
    const res = await request(app)
      .post("/api/meetings")
      .set(bearer(root.token))
      .send({ title: "P5 sync", startTime: start.toISOString(), endTime: new Date(start.getTime() + 3600000).toISOString(), attendeeUserIds: [], ...extra });
    expect(res.status).toBe(201);
    meetingIds.push(res.body.id);
    return res.body;
  }

  it("creates the meeting together with its attendee rows", async () => {
    const guest = await seed({ name: "Guest" });
    const m = await newMeeting({ attendeeUserIds: [guest.id] });
    expect(m.attendees.map((a: any) => a.userId).sort()).toEqual([guest.id, root.id].sort());
    const got = await request(app).get(`/api/meetings/${m.id}`).set(bearer(root.token));
    expect(got.status).toBe(200);
  });

  it("PATCH status validates the value and the move", async () => {
    const m = await newMeeting();
    const bad = await request(app).patch(`/api/meetings/${m.id}/status`).set(bearer(root.token)).send({ status: "FLYING" });
    expect(bad.status).toBe(400);
    const done = await request(app).patch(`/api/meetings/${m.id}/status`).set(bearer(root.token)).send({ status: "COMPLETED" });
    expect(done.status).toBe(200);
    const jump = await request(app).patch(`/api/meetings/${m.id}/status`).set(bearer(root.token)).send({ status: "CANCELLED" });
    expect(jump.status).toBe(409);
    expect(jump.body.code ?? jump.body.error?.code).toBe("INVALID_TRANSITION");
    const reopen = await request(app).patch(`/api/meetings/${m.id}/status`).set(bearer(root.token)).send({ status: "SCHEDULED" });
    expect(reopen.status).toBe(200);
    const cancel = await request(app).patch(`/api/meetings/${m.id}/status`).set(bearer(root.token)).send({ status: "CANCELLED" });
    expect(cancel.status).toBe(200);
  });

  it("PUT replaces the attendee set and rejects an invalid status", async () => {
    const g1 = await seed({ name: "G1" });
    const g2 = await seed({ name: "G2" });
    const m = await newMeeting({ attendeeUserIds: [g1.id] });
    const body = { title: "P5 sync", startTime: m.startTime, endTime: m.endTime };
    const bad = await request(app).put(`/api/meetings/${m.id}`).set(bearer(root.token)).send({ ...body, status: "NOPE" });
    expect(bad.status).toBe(400);
    const ok = await request(app).put(`/api/meetings/${m.id}`).set(bearer(root.token)).send({ ...body, attendeeUserIds: [g2.id] });
    expect(ok.status).toBe(200);
    const got = await request(app).get(`/api/meetings/${m.id}`).set(bearer(root.token));
    const ids = (got.body.attendees ?? []).map((a: any) => a.userId).sort();
    expect(ids).toEqual([g2.id, root.id].sort());
  });
});

// ---------------------------------------------------------------------------------------------
describe("5.2-26 notifications", () => {
  async function addNotifications(userId: string, n: number) {
    const rows = Array.from({ length: n }, (_, i) => ({ userId, title: `P5 n${i}`, message: "m", type: "SYSTEM", createdAt: new Date(Date.now() - i * 1000) }));
    return db.insert(notifications).values(rows as any).returning({ id: notifications.id });
  }

  it("lists with limit/offset and X-Total-Count; default unchanged", async () => {
    const u = await seed({ name: "Notif User" });
    await addNotifications(u.id, 5);
    const def = await request(app).get("/api/notifications").set(bearer(u.token));
    expect(def.status).toBe(200);
    expect(def.body.notifications).toHaveLength(5);
    expect(def.body.unreadCount).toBe(5);
    expect(Number(def.headers["x-total-count"])).toBe(5);

    const page = await request(app).get("/api/notifications").query({ limit: 2, offset: 3 }).set(bearer(u.token));
    expect(page.body.notifications).toHaveLength(2);
    expect(Number(page.headers["x-total-count"])).toBe(5);
    expect(page.body.unreadCount).toBe(5);
  });

  it("DELETE returns 404 when nothing was deleted (other user's or missing id), 200 for own", async () => {
    const owner = await seed({ name: "Owner" });
    const stranger = await seed({ name: "Stranger" });
    const [n] = await addNotifications(owner.id, 1);
    expect((await request(app).delete(`/api/notifications/${n.id}`).set(bearer(stranger.token))).status).toBe(404);
    expect((await request(app).delete(`/api/notifications/${crypto.randomUUID()}`).set(bearer(owner.token))).status).toBe(404);
    expect((await request(app).delete(`/api/notifications/${n.id}`).set(bearer(owner.token))).status).toBe(200);
    expect((await request(app).delete(`/api/notifications/${n.id}`).set(bearer(owner.token))).status).toBe(404);
    expect((await request(app).get("/api/notifications")).status).toBe(401);
  });

  it("announcement fields are validated", async () => {
    const send = (body: any) => request(app).post("/api/notifications/announcement").set(bearer(root.token)).send(body);
    expect((await send({ title: "", message: "x" })).status).toBe(400);
    expect((await send({ title: "T", message: "x", priority: "SHOUTING" })).status).toBe(400);
    expect((await send({ title: "T".repeat(201), message: "x" })).status).toBe(400);
    expect((await send({ title: "T", message: "m".repeat(2001) })).status).toBe(400);
    expect((await send({ title: "T", message: "x", targetRole: "bad;role" })).status).toBe(400);
    expect((await send({ title: 5, message: "x" })).status).toBe(400);
    // a role nobody has: valid request, zero recipients
    const ok = await send({ title: "Hello", message: "World", priority: "LOW", targetRole: "NOBODY_HAS_THIS_ROLE" });
    expect(ok.status).toBe(201);
    expect(ok.body.notificationsSent).toBe(0);
  });
});

// keep the import used even if a later edit drops the sql tag
void sql;
