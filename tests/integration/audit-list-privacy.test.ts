// The audit list names who did what to whom, and keeps leave and pay facts from people who may not see them.
// GET /users/assignees also serves the "Correct a Day" picker.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import crypto from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { db } from "@workspace/db";
import { auditLogsTable, permissionsTable, usersTable } from "@workspace/db/schema";
import { as, approvedLeave, cleanUp, person, rootUser, setClock, TODAY } from "../fixtures/hr-clock";
import { ensureRbacSeeded } from "../../artifacts/api-server/src/services/rbacService";
import request from "supertest";
import app from "../../artifacts/api-server/src/app";
import { API_ORIGIN_HEADERS, bearer, type SeededUser } from "../security/helpers";

let root: SeededUser;
let hr: SeededUser;
let emp: SeededUser;
const people: string[] = [];
const rowIds: string[] = [];

const make = async (...args: Parameters<typeof person>) => {
  const u = await person(...args);
  people.push(u.id);
  return u;
};
async function override(user: SeededUser, code: string, effect: "ALLOW" | "DENY") {
  const [perm] = await db.select().from(permissionsTable).where(eq(permissionsTable.code, code));
  const res = await request(app).put(`/api/roles/users/${user.id}`).set(bearer(root.token)).set(API_ORIGIN_HEADERS)
    .send({ roleIds: [], overrides: [{ permissionId: perm.id, effect }] });
  expect(res.status).toBe(200);
  // Changing access signs the person out; `as` signs tokens for version 1.
  await db.update(usersTable).set({ tokenVersion: 1 }).where(eq(usersTable.id, user.id));
}
async function auditRow(values: Partial<typeof auditLogsTable.$inferInsert>) {
  const id = crypto.randomUUID();
  rowIds.push(id);
  await db.insert(auditLogsTable).values({ id, adminUserId: hr.id, targetUserId: emp.id, action: "LEAVE_CANCELLED", ...values });
  return id;
}
const list = async (viewer: SeededUser) => {
  const res = await as(viewer).get("/users/audit-logs?limit=500");
  expect(res.status).toBe(200);
  return res.body as any[];
};

beforeAll(async () => {
  setClock(TODAY);
  await ensureRbacSeeded();
  root = await rootUser();
  hr = await make("HR", ["attendance", "leaves"]);
  emp = await make();
});
afterAll(async () => {
  await db.delete(auditLogsTable).where(inArray(auditLogsTable.id, rowIds));
  await db.delete(auditLogsTable).where(inArray(auditLogsTable.targetUserId, people));
  await cleanUp();
});

describe("leave rows in the audit list", () => {
  it("show type, dates and reason only to people who may see leave", async () => {
    const id = await approvedLeave(emp, hr, "SICK", "2031-03-20", "2031-03-21");
    expect((await as(hr).post(`/leaves/${id}/cut-short`, { lastDay: "2031-03-20", reason: "surgery postponed" })).status).toBe(200);
    const find = (rows: any[]) => rows.find((r) => r.targetUserId === emp.id && r.action === "LEAVE_CUT_SHORT");

    const viewer = await make("EMPLOYEE", ["team"]);
    const payManager = await make("EMPLOYEE", ["team"]);
    await override(payManager, "payroll.manage", "ALLOW");
    const deniedManager = await make("MANAGER", ["team"]);
    await override(deniedManager, "leave.view", "DENY");
    for (const who of [viewer, payManager, deniedManager]) {
      const row = find(await list(who));
      expect(row).toMatchObject({ adminUserId: hr.id, reason: null, details: null });
      expect(JSON.stringify(row)).not.toMatch(/surgery|SICK|2031-03-2/);
    }

    const approver = await make("EMPLOYEE", ["team"]);
    await override(approver, "leave.approve", "ALLOW");
    for (const who of [root, hr, approver]) {
      const row = find(await list(who));
      expect(row.reason).toBe("surgery postponed");
      expect(JSON.parse(row.details)).toMatchObject({ type: "SICK", from: "2031-03-20", to: "2031-03-21" });
    }
  });

  it("leaves other rows alone, and someone who sees leave does not see pay through it", async () => {
    const other = await auditRow({ action: "USER_ACCESS_UPDATED", reason: "Moved teams", details: "{}" });
    const pay = await auditRow({
      action: "PAY_DETAILS_UPDATED",
      details: JSON.stringify({ changedFields: ["monthlySalary"], before: { monthlySalary: 40000 }, after: { monthlySalary: 60000 } }),
    });
    const approver = await make("EMPLOYEE", ["team"]);
    await override(approver, "leave.approve", "ALLOW");
    const rows = await list(approver);
    expect(rows.find((r) => r.id === other)).toMatchObject({ reason: "Moved teams", details: "{}" });
    expect(JSON.parse(rows.find((r) => r.id === pay).details)).toEqual({ changedFields: ["monthlySalary"] });
  });
});

describe("names in the audit list", () => {
  it("are looked up for rows stored with ids only; a stored name is kept, an unknown id stays empty", async () => {
    const left = await make("EMPLOYEE");
    await db.update(usersTable).set({ name: "Left Person", isActive: false, deletedAt: new Date() }).where(eq(usersTable.id, left.id));
    const bare = await auditRow({ targetUserId: left.id });
    const own = await auditRow({ action: "LEAVE_DAY_WORKED", adminUserId: emp.id });
    const stored = await auditRow({ adminUserName: "Name Then", targetUserName: "Role: Editor" });
    const unknown = await auditRow({ adminUserId: "system" });
    const rows = await list(root);
    const names = (id: string) => {
      const row = rows.find((r) => r.id === id);
      return [row.adminUserName, row.targetUserName];
    };
    expect(names(bare)).toEqual(["HR HR", "Left Person"]);
    expect(names(own)).toEqual(["HR EMPLOYEE", "HR EMPLOYEE"]);
    expect(names(stored)).toEqual(["Name Then", "Role: Editor"]);
    expect(names(unknown)).toEqual([null, "HR EMPLOYEE"]);
  });
});

describe("people for the Correct a Day picker", () => {
  it("a holder of attendance.manage without users.view gets ids and names of active people", async () => {
    const corrector = await make("EMPLOYEE", ["attendance"]);
    expect((await as(corrector).get("/users/assignees")).status).toBe(403);
    await override(corrector, "attendance.manage", "ALLOW");
    expect((await as(corrector).get("/users")).status).toBe(403);
    const gone = await make("EMPLOYEE");
    await db.update(usersTable).set({ isActive: false }).where(eq(usersTable.id, gone.id));

    const res = await as(corrector).get("/users/assignees");
    expect(res.status).toBe(200);
    expect(res.body).toContainEqual({ id: emp.id, name: "HR EMPLOYEE" });
    expect(res.body.map((p: any) => p.id)).not.toContain(gone.id);
    for (const p of res.body) expect(Object.keys(p).sort()).toEqual(["id", "name"]);
  });
});
