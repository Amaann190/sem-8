// JSON bodies of attendance, leaves, payroll, holidays, approvals, notifications and roles: a wrong type answers 400 with the
// field, the access guards still answer first, and what the screens send is saved. Also the first tests of "delegate".
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  approvalRequestsTable, attendanceCorrectionsTable, attendanceTable, auditLogsTable, holidaysTable, leaveRequestsTable, permissionsTable,
  rolePermissionsTable, rolesTable, tasksTable, userPermissionOverridesTable, userRolesTable, usersTable, workflowOutboxTable,
} from "@workspace/db/schema";
import app from "../../artifacts/api-server/src/app";
import { signToken } from "../../artifacts/api-server/src/lib/jwt";
import { NotificationService } from "../../artifacts/api-server/src/services/notificationService";
import { ensureRbacSeeded } from "../../artifacts/api-server/src/services/rbacService";
import { API_ORIGIN_HEADERS, bearer, type SeededUser } from "../security/helpers";
import { approvedLeave, at, cleanUp, dayOf, person, rootUser, setClock, TODAY } from "../fixtures/hr-clock";

type Method = "post" | "put" | "patch";

const ID = "3f1c2a9e-5b7d-4c1e-9a52-0d6e8f7a1b2c"; // belongs to nothing
const DAY = "2031-03-05"; // a Wednesday
const HOLIDAYS = ["2031-05-06", "2031-05-07", "2031-05-08"];
const reason = "I was at a client shoot";

let root: SeededUser;
let hr: SeededUser;
let manager: SeededUser;
/** An employee who also lost the two permissions that every employee has. */
let nobody: SeededUser;
const taskIds: string[] = [];
const roleIds: string[] = [];

/** `body` undefined sends no body at all. The token is signed per call: the clock of this file stands in 2031. */
function call(user: SeededUser | null, method: Method, url: string, body?: object) {
  const req = request(app)[method](`/api${url}`).set(API_ORIGIN_HEADERS);
  if (user) req.set(bearer(signToken(user.id, 1)));
  return body === undefined ? req : req.send(body);
}
const permissionId = async (code: string) => (await db.select().from(permissionsTable).where(eq(permissionsTable.code, code)))[0].id;

beforeAll(async () => {
  setClock(TODAY, "12:00");
  await ensureRbacSeeded();
  root = await rootUser();
  hr = await person("HR", ["attendance", "leaves"]);
  manager = await person("MANAGER", ["approvals"]);
  nobody = await person();
  await db.insert(userPermissionOverridesTable).values([
    { userId: nobody.id, permissionId: await permissionId("attendance.record"), effect: "DENY" },
    { userId: nobody.id, permissionId: await permissionId("approvals.view"), effect: "DENY" },
  ]);
});
beforeEach(() => setClock(TODAY, "12:00"));
afterEach(() => vi.restoreAllMocks());
afterAll(async () => {
  await db.delete(attendanceTable).where(eq(attendanceTable.date, TODAY)); // process-absent marks every active user
  await db.delete(holidaysTable).where(inArray(holidaysTable.date, HOLIDAYS));
  await db.delete(approvalRequestsTable).where(inArray(approvalRequestsTable.entityId, taskIds));
  await db.delete(workflowOutboxTable).where(inArray(workflowOutboxTable.entityId, taskIds));
  await db.delete(tasksTable).where(inArray(tasksTable.id, taskIds));
  await db.delete(rolesTable).where(inArray(rolesTable.id, roleIds));
  await cleanUp();
});

// ── Refused bodies ──────────────────────────────────────────────────────────────────────────────────────────────────

const day = { userId: ID, date: DAY, reason };
const REFUSED: [method: Method, url: string, body: object, field: string][] = [
  ["post", "/attendance/process-absent", { date: 20310305 }, "date"],
  ["post", "/attendance/corrections", { ...day, reason: 5 }, "reason"],
  ["post", "/attendance/corrections/direct", { ...day, checkOutNextDay: "yes" }, "checkOutNextDay"],
  ["post", `/attendance/corrections/${ID}/approve`, { note: 5 }, "note"],
  ["post", `/attendance/corrections/${ID}/reject`, { note: ["No"] }, "note"],
  ["post", `/leaves/${ID}/reject`, { reason: 5 }, "reason"],
  ["post", `/leaves/${ID}/cancel`, { reason: { text: "Back" } }, "reason"],
  ["post", `/leaves/${ID}/cut-short`, { lastDay: 20310305 }, "lastDay"],
  ["patch", `/payroll/${ID}/pay-details`, { bankIfsc: 5 }, "bankIfsc"],
  ["post", "/holidays", { name: "Diwali", date: HOLIDAYS[2], isPaid: "no" }, "isPaid"],
  ["post", "/approvals", { entityType: "TASK", entityId: ID, title: 5 }, "title"],
  ["post", `/approvals/${ID}/decide`, { decision: "MAYBE" }, "decision"],
  ["post", `/approvals/${ID}/delegate`, { delegatedToId: 5 }, "delegatedToId"],
  ["post", "/notifications/announcement", { title: "Hi", message: "Off", priority: 1 }, "priority"],
  ["post", "/roles", { name: ["Producer"] }, "name"],
  ["put", `/roles/${ID}/permissions`, { permissions: [{ permissionId: ID }, { permissionId: 5 }] }, "permissions"],
  ["put", `/roles/users/${ID}`, { roleIds: "all" }, "roleIds"],
];

describe.each(REFUSED)("%s %s with a wrong type", (method, url, body, field) => {
  it(`answers 400 and names ${field}`, async () => {
    const res = await call(root, method, url, body);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({ code: "VALIDATION_ERROR", field });
    expect(res.body.error.details[0]).toMatchObject({ in: "body" });
    expect(res.body.error.details[0].path.split(".")[0]).toBe(field);
  });
  it("answers 403 without the permission and 401 without a login", async () => {
    const refused = await call(nobody, method, url, body);
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).not.toBe("VALIDATION_ERROR");
    expect((await call(null, method, url, body)).status).toBe(401);
  });
});

describe("null in a field that can be left out", () => {
  const right = { permissionId: ID, scope: null };
  const TAKEN: [method: Method, url: string, body: object][] = [
    ["post", `/attendance/corrections/${ID}/approve`, { note: null }],
    ["post", `/attendance/corrections/${ID}/reject`, { note: null }],
    ["post", "/attendance/corrections/direct", { ...day, checkIn: "09:30", checkOutNextDay: null }],
    ["post", `/leaves/${ID}/cancel`, { reason: null }],
    ["post", `/leaves/${ID}/cut-short`, { lastDay: DAY, reason: null }],
    ["put", `/roles/${ID}/permissions`, { permissions: [right] }],
    ["put", `/roles/users/${ID}`, { roleIds: null, overrides: [{ ...right, effect: null }] }],
    ["put", `/roles/users/${ID}`, { roleIds: [], overrides: null }],
  ];

  it.each(TAKEN)("%s %s %j passes the check: the record is looked up and is not there", async (method, url, body) => {
    const res = await call(root, method, url, body);
    expect(res.status, JSON.stringify(res.body)).toBe(404);
  });
});

describe("texts of a 400", () => {
  it("names a missing field, and process-absent keeps its own words", async () => {
    const text = async (method: Method, url: string, body: object) => (await call(root, method, url, body)).body.error.message;
    expect(await text("post", `/approvals/${ID}/delegate`, {})).toBe("delegatedToId is required");
    expect(await text("post", `/leaves/${ID}/cut-short`, {})).toBe("lastDay is required");
    expect(await text("post", "/holidays", { date: DAY })).toBe("name is required");
    expect(await text("post", "/attendance/process-absent", { date: 5 })).toBe("date must be a YYYY-MM-DD string");
  });

  it("the checks of the handlers still answer for text that says nothing", async () => {
    const text = async (method: Method, url: string, body: object) => (await call(root, method, url, body)).body.error.message;
    expect(await text("post", "/holidays", { name: " ", date: DAY })).toBe("Holiday name is required");
    expect(await text("post", "/notifications/announcement", { title: " ", message: "Off" })).toBe("Title and message are required");
    expect(await text("post", "/attendance/corrections", { date: DAY, status: "PRESENT", reason: " " })).toBe("Please give a reason");
    expect(await text("post", "/roles", { name: "!" })).toBe("Role name must contain at least two letters or numbers");
    expect(await text("patch", `/payroll/${ID}/pay-details`, { monthlySalary: "lots" })).toBe("Monthly salary must be a plain amount, for example 42000 or 42000.50");
    expect(await text("patch", `/payroll/${ID}/pay-details`, {})).toBe("Send at least one of monthlySalary, bankAccountNo, bankIfsc or panNumber");
  });
});

// ── What the screens send ───────────────────────────────────────────────────────────────────────────────────────────

describe("attendance", () => {
  const correction = async (id: string) => (await db.select().from(attendanceCorrectionsTable).where(eq(attendanceCorrectionsTable.id, id)))[0];

  it("saves the fullest and the emptiest request, and approves and rejects with and without a note", async () => {
    const emp = await person();
    const full = await call(emp, "post", "/attendance/corrections", { date: DAY, reason, status: "HALF_DAY", checkIn: "09:30", checkOut: "00:30", checkOutNextDay: true });
    expect(full.status, JSON.stringify(full.body)).toBe(201);
    expect(await correction(full.body.id)).toMatchObject({
      userId: emp.id, date: DAY, reason, requestedStatus: "HALF_DAY", requestedCheckInAt: at(DAY, "09:30"), requestedCheckOutAt: at("2031-03-06", "00:30"), status: "PENDING",
    });
    const empty = await call(emp, "post", "/attendance/corrections", { date: "2031-03-04", reason, status: "PRESENT" });
    expect(empty.status).toBe(201);
    expect(await correction(empty.body.id)).toMatchObject({ requestedStatus: "PRESENT", requestedCheckInAt: null, requestedCheckOutAt: null });

    expect((await call(hr, "post", `/attendance/corrections/${full.body.id}/approve`, { note: "Seen on site" })).status).toBe(200);
    expect(await correction(full.body.id)).toMatchObject({ status: "APPROVED", decidedBy: hr.id, decisionNote: "Seen on site" });
    expect(await dayOf(emp.id, DAY)).toMatchObject({ status: "HALF_DAY", checkInAt: at(DAY, "09:30") });
    expect((await call(hr, "post", `/attendance/corrections/${empty.body.id}/reject`, {})).status).toBe(200);
    expect(await correction(empty.body.id)).toMatchObject({ status: "REJECTED", decisionNote: null });

    // The other way round, and without a body at all.
    const [third, fourth] = [await call(emp, "post", "/attendance/corrections", { date: "2031-03-03", reason, checkIn: "09:00" }),
      await call(emp, "post", "/attendance/corrections", { date: "2031-03-04", reason, checkIn: "09:00" })];
    expect((await call(hr, "post", `/attendance/corrections/${third.body.id}/reject`, { note: "No shoot" })).status).toBe(200);
    expect((await correction(third.body.id)).decisionNote).toBe("No shoot");
    expect((await call(hr, "post", `/attendance/corrections/${fourth.body.id}/approve`)).status).toBe(200);
    expect(await correction(fourth.body.id)).toMatchObject({ status: "APPROVED", decisionNote: null });
  });

  it("corrects a day directly", async () => {
    const emp = await person();
    const full = await call(hr, "post", "/attendance/corrections/direct", { userId: emp.id, date: DAY, reason, status: "PRESENT", checkIn: "09:30", checkOut: "18:00", checkOutNextDay: false });
    expect(full.status, JSON.stringify(full.body)).toBe(201);
    expect(await dayOf(emp.id, DAY)).toMatchObject({ status: "PRESENT", checkInAt: at(DAY, "09:30"), checkOutAt: at(DAY, "18:00") });
    expect((await call(hr, "post", "/attendance/corrections/direct", { userId: emp.id, date: "2031-03-04", reason, status: "ABSENT" })).status).toBe(201);
    expect(await dayOf(emp.id, "2031-03-04")).toMatchObject({ status: "ABSENT", checkInAt: null });
  });

  it("marks today absent with the date, and takes a call without a body as today", async () => {
    const emp = await person();
    const res = await call(hr, "post", "/attendance/process-absent", { date: TODAY });
    expect(res.status).toBe(200);
    expect(res.body, JSON.stringify(res.body)).toMatchObject({ success: true, processedDate: TODAY });
    expect((await dayOf(emp.id, TODAY)).status).toBe("ABSENT");
    for (const body of [undefined, {}, { date: null }]) {
      expect((await call(hr, "post", "/attendance/process-absent", body)).body).toMatchObject({ processedDate: TODAY, markedAbsentCount: 0 });
    }
  });
});

describe("leaves", () => {
  const leave = async (id: string) => (await db.select().from(leaveRequestsTable).where(eq(leaveRequestsTable.id, id)))[0];
  const reasonsOf = async (user: SeededUser, action: string) =>
    (await db.select().from(auditLogsTable).where(and(eq(auditLogsTable.targetUserId, user.id), eq(auditLogsTable.action, action)))).map((l) => l.reason).sort();

  it("asks for a type when it is blank, and saves nothing", async () => {
    const emp = await person();
    const ask = (type: string) => call(emp, "post", "/leaves", { type, startDate: "2031-03-17", endDate: "2031-03-17", reason });
    // The sanitiser turns the first three into null, which its list check skips. They used to answer 500.
    for (const type of ["", "null", "undefined", " "]) {
      const res = await ask(type);
      expect(res.status, JSON.stringify([type, res.body])).toBe(400);
      expect(res.body.error.field).toBe("type");
    }
    expect((await ask("")).body.error).toMatchObject({ code: "INVALID_VALUE", message: "type must be one of: CASUAL, SICK, EARNED, UNPAID" });
    expect(await db.select().from(leaveRequestsTable).where(eq(leaveRequestsTable.userId, emp.id))).toEqual([]);
    const res = await ask("casual"); // small letters stay fine
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.type).toBe("CASUAL");
  });

  it("rejects with a reason and without a body, as the leave screen sends it", async () => {
    const emp = await person();
    const ask = async (date: string) => (await call(emp, "post", "/leaves", { type: "CASUAL", startDate: date, endDate: date, reason: "" })).body.id as string;
    const [first, second, third] = [await ask("2031-03-17"), await ask("2031-03-18"), await ask("2031-03-19")];
    expect((await call(hr, "post", `/leaves/${first}/reject`, { reason: "Busy week" })).status).toBe(200);
    expect(await leave(first)).toMatchObject({ status: "REJECTED", rejectReason: "Busy week", reviewedBy: hr.id });
    expect((await call(hr, "post", `/leaves/${second}/reject`)).status).toBe(200);
    expect(await leave(second)).toMatchObject({ status: "REJECTED", rejectReason: null });
    expect((await call(hr, "post", `/leaves/${third}/reject`, { reason: null, rejectReason: "Shoot day" })).status).toBe(200);
    expect((await leave(third)).rejectReason).toBe("Shoot day");
  });

  it("cancels and cuts short with and without a reason", async () => {
    const emp = await person();
    const long = await approvedLeave(emp, hr, "CASUAL", "2031-03-17", "2031-03-20");
    expect((await call(hr, "post", `/leaves/${long}/cut-short`, { lastDay: "2031-03-19", reason: "Back early" })).status).toBe(200);
    expect(await leave(long)).toMatchObject({ status: "APPROVED", endDate: "2031-03-19", daysCharged: 3 });
    expect((await call(hr, "post", `/leaves/${long}/cut-short`, { lastDay: "2031-03-18" })).status).toBe(200);
    expect(await leave(long)).toMatchObject({ endDate: "2031-03-18", daysCharged: 2 });
    expect(await reasonsOf(emp, "LEAVE_CUT_SHORT")).toEqual(["Back early", null]);

    const other = await approvedLeave(emp, hr, "CASUAL", "2031-03-24", "2031-03-24");
    expect((await call(hr, "post", `/leaves/${long}/cancel`, { reason: "Shoot moved" })).status).toBe(200);
    expect((await call(hr, "post", `/leaves/${other}/cancel`, {})).status).toBe(200);
    expect((await leave(long)).status).toBe("CANCELLED");
    expect((await leave(other)).status).toBe("CANCELLED");
    expect(await reasonsOf(emp, "LEAVE_CANCELLED")).toEqual(["Shoot moved", null]);
  });
});

describe("pay details", () => {
  it("saves every field, takes the salary as text or as a number, and clears with null", async () => {
    const emp = await person();
    const url = `/payroll/${emp.id}/pay-details`;
    const stored = async () => {
      const [u] = await db.select().from(usersTable).where(eq(usersTable.id, emp.id));
      return [u.monthlySalary, u.bankAccountNo, u.bankIfsc, u.panNumber];
    };
    expect((await call(root, "patch", url, { monthlySalary: 42000.5, bankAccountNo: "12345678", bankIfsc: "HDFC0001234", panNumber: "ABCDE1234F" })).status).toBe(200);
    expect(await stored()).toEqual([42000.5, "12345678", "HDFC0001234", "ABCDE1234F"]);
    expect((await call(root, "patch", url, { monthlySalary: "43000.50" })).status).toBe(200);
    expect(await stored()).toEqual([43000.5, "12345678", "HDFC0001234", "ABCDE1234F"]);
    expect((await call(root, "patch", url, { monthlySalary: 0, bankAccountNo: null, bankIfsc: null, panNumber: null })).status).toBe(200);
    expect(await stored()).toEqual([0, null, null, null]);
  });
});

describe("holidays", () => {
  it("saves the form of the settings card, and a holiday with only a name and a date", async () => {
    const stored = async (id: string) => (await db.select().from(holidaysTable).where(eq(holidaysTable.id, id)))[0];
    const full = await call(hr, "post", "/holidays", { name: "Studio day", date: HOLIDAYS[0], type: "NATIONAL", isPaid: false });
    expect(full.status, JSON.stringify(full.body)).toBe(201);
    expect(await stored(full.body.id)).toMatchObject({ name: "Studio day", date: HOLIDAYS[0], type: "NATIONAL", isPaid: false });
    const empty = await call(hr, "post", "/holidays", { name: "Second day", date: HOLIDAYS[1] });
    expect(empty.status).toBe(201);
    expect(await stored(empty.body.id)).toMatchObject({ name: "Second day", type: "COMPANY", isPaid: true });
  });
});

describe("announcements", () => {
  it("sends to one role and to everyone", async () => {
    const sent = vi.spyOn(NotificationService, "sendBroadcast").mockResolvedValue([]);
    expect((await call(root, "post", "/notifications/announcement", { title: "Holiday", message: "Line one\nLine two", priority: "LOW", targetRole: "EMPLOYEE" })).status).toBe(201);
    expect((await call(root, "post", "/notifications/announcement", { title: "Holiday", message: "Off", priority: "HIGH", targetRole: null })).status).toBe(201);
    expect((await call(root, "post", "/notifications/announcement", { title: "Holiday", message: "Off" })).status).toBe(201);
    expect(sent.mock.calls.map(([n]) => [n.title, n.message, n.priority, n.targetRole])).toEqual([
      ["📣 Holiday", "Line one\nLine two", "LOW", "EMPLOYEE"],
      ["📣 Holiday", "Off", "HIGH", null],
      ["📣 Holiday", "Off", "HIGH", null],
    ]);
  });
});

describe("roles", () => {
  it("creates a role, saves its permissions, and clears them only when the list is sent", async () => {
    const name = `Producer ${crypto.randomUUID().slice(0, 8)}`;
    const role = await call(root, "post", "/roles", { name, description: "Runs shoots" });
    expect(role.status, JSON.stringify(role.body)).toBe(201);
    roleIds.push(role.body.id);
    expect(role.body.description).toBe("Runs shoots");
    const bare = await call(root, "post", "/roles", { name: `${name} two` });
    expect(bare.status).toBe(201);
    roleIds.push(bare.body.id);
    expect(bare.body.description).toBeNull();

    const url = `/roles/${role.body.id}/permissions`;
    const saved = async () =>
      (await db.select().from(rolePermissionsTable).where(eq(rolePermissionsTable.roleId, role.body.id))).map((r) => [r.permissionId, r.scope]).sort();
    const [view, edit] = [await permissionId("tasks.view"), await permissionId("tasks.edit")];
    const list = [{ permissionId: view, scope: "ORG" }, { permissionId: edit, scope: "OWN" }];
    expect((await call(root, "put", url, { permissions: list })).body).toMatchObject({ success: true, permissionCount: 2 });
    const both = [[view, "ORG"], [edit, "OWN"]].sort();
    expect(await saved()).toEqual(both);
    // A body without the list used to clear the role.
    const missing = await call(root, "put", url, {});
    expect(missing.status).toBe(400);
    expect(missing.body.error.message).toBe("permissions is required");
    expect(await saved()).toEqual(both);
    expect((await call(root, "put", url, { permissions: [] })).body.permissionCount).toBe(0);
    expect(await saved()).toEqual([]);
  });

  it("gives a person roles and single permissions, and an empty body takes them away", async () => {
    const emp = await person();
    const [role] = await db.select().from(rolesTable).where(eq(rolesTable.name, "EMPLOYEE"));
    const permission = await permissionId("tasks.delete");
    const stored = async () => ({
      roles: (await db.select().from(userRolesTable).where(eq(userRolesTable.userId, emp.id))).map((r) => r.roleId),
      overrides: (await db.select().from(userPermissionOverridesTable).where(eq(userPermissionOverridesTable.userId, emp.id))).map((o) => [o.permissionId, o.scope, o.effect]),
    });
    const res = await call(root, "put", `/roles/users/${emp.id}`, { roleIds: [role.id], overrides: [{ permissionId: permission, scope: "TEAM", effect: "DENY" }] });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await stored()).toEqual({ roles: [role.id], overrides: [[permission, "TEAM", "DENY"]] });
    expect((await call(root, "put", `/roles/users/${emp.id}`, {})).status).toBe(200);
    expect(await stored()).toEqual({ roles: [], overrides: [] });
  });
});

describe("approvals", () => {
  let asker: SeededUser;
  beforeAll(async () => {
    asker = await person();
  });

  const row = async (id: string) => (await db.select().from(approvalRequestsTable).where(eq(approvalRequestsTable.id, id)))[0];
  /** A task that waits for a decision, and the request for it. */
  async function askFor(extra: object = {}): Promise<{ id: string; taskId: string }> {
    const [task] = await db.insert(tasksTable).values({ title: "Edit reel", approvalStatus: "PENDING", requestedBy: asker.id }).returning();
    taskIds.push(task.id);
    const res = await call(asker, "post", "/approvals", { entityType: "TASK", entityId: task.id, title: "Review: Edit reel", ...extra });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return { id: res.body.id, taskId: task.id };
  }

  it("saves a request with every field and with only the required ones", async () => {
    const key = crypto.randomUUID();
    const full = await askFor({ approverId: manager.id, dueDate: "2031-03-14", idempotencyKey: key, metadata: { source: "board" } });
    expect(await row(full.id)).toMatchObject({
      entityType: "TASK", entityId: full.taskId, title: "Review: Edit reel", requesterId: asker.id, approverId: manager.id, dueDate: "2031-03-14",
      idempotencyKey: key, metadata: { source: "board" }, status: "PENDING",
    });
    const empty = await askFor({ approverId: null, dueDate: null, idempotencyKey: null, metadata: null });
    expect(await row(empty.id)).toMatchObject({ approverId: null, dueDate: null, idempotencyKey: null, metadata: {} });
  });

  it("decides with the bodies of the approvals screen", async () => {
    const { id, taskId } = await askFor();
    const full = { decision: "CHANGES_REQUESTED", comment: "Line one\nLine two", expectedVersion: 1, idempotencyKey: `${id}-1-CHANGES_REQUESTED` };
    expect((await call(manager, "post", `/approvals/${id}/decide`, { ...full, expectedVersion: 7 })).status).toBe(409);
    expect((await call(manager, "post", `/approvals/${id}/decide`, full)).status).toBe(200);
    expect(await row(id)).toMatchObject({ status: "CHANGES_REQUESTED", decisionComment: "Line one\nLine two", decidedBy: manager.id, version: 2 });
    expect((await db.select().from(tasksTable).where(eq(tasksTable.id, taskId)))[0].rejectionReason).toBe("Line one\nLine two");

    const second = await askFor();
    expect((await call(manager, "post", `/approvals/${second.id}/decide`, { decision: "APPROVED", comment: "", idempotencyKey: `${second.id}-undefined-APPROVED` })).status).toBe(200);
    expect(await row(second.id)).toMatchObject({ status: "APPROVED", decisionComment: null });
  });

  describe("delegate", () => {
    const delegate = (user: SeededUser, id: string, body: object) => call(user, "post", `/approvals/${id}/delegate`, body);

    it("the approver passes a request on, and the other person can then decide it", async () => {
      const other = await person("MANAGER", ["approvals"]);
      const { id } = await askFor({ approverId: manager.id });
      expect((await call(other, "post", `/approvals/${id}/decide`, { decision: "APPROVED" })).status).toBe(403);
      const res = await delegate(manager, id, { delegatedToId: other.id });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body).toMatchObject({ id, delegatedToId: other.id, version: 2 });
      expect(await row(id)).toMatchObject({ approverId: manager.id, delegatedToId: other.id, status: "PENDING", version: 2 });
      expect((await call(other, "post", `/approvals/${id}/decide`, { decision: "APPROVED", expectedVersion: 2 })).status).toBe(200);
      expect(await row(id)).toMatchObject({ status: "APPROVED", decidedBy: other.id });
      // Decided requests cannot be passed on.
      expect((await delegate(manager, id, { delegatedToId: other.id })).status).toBe(409);
    });

    it("refuses the person who asked, someone else's request, and people or requests that do not exist", async () => {
      const other = await person("MANAGER", ["approvals"]);
      const { id } = await askFor({ approverId: manager.id });
      expect((await delegate(manager, id, { delegatedToId: asker.id })).status).toBe(403);
      const notYours = await delegate(other, id, { delegatedToId: other.id });
      expect(notYours.status).toBe(403);
      expect(notYours.body.error.code).toBe("NOT_ASSIGNED_APPROVER");
      expect((await delegate(asker, id, { delegatedToId: other.id })).status).toBe(403); // no approvals.approve

      const unknown = await delegate(manager, id, { delegatedToId: ID });
      expect(unknown.status).toBe(400);
      expect(unknown.body.error).toMatchObject({ code: "INVALID_USER", field: "delegatedToId" });
      await db.update(usersTable).set({ isActive: false }).where(eq(usersTable.id, other.id));
      expect((await delegate(manager, id, { delegatedToId: other.id })).status).toBe(400);
      expect((await delegate(manager, id, { delegatedToId: "other" })).body.error.message).toBe("Valid approvalId and delegatedToId are required");
      expect((await delegate(manager, ID, { delegatedToId: hr.id })).status).toBe(404);
      expect(await row(id)).toMatchObject({ delegatedToId: null, version: 1 });
    });
  });
});
