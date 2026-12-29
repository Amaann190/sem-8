// Attendance corrections, the parts around the decision: withdraw, what the approver is shown, who is told, who may act,
// people who left, approved overtime, and how corrections meet leave, the absent sweep and a finalized month.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { and, eq } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  attendanceCorrectionsTable, attendanceTable, permissionsTable, rolePermissionsTable, rolesTable, userPermissionOverridesTable, userRolesTable, usersTable,
} from "@workspace/db/schema";
import app from "../../artifacts/api-server/src/app";
import { processAbsentForDate } from "../../artifacts/api-server/src/routes/attendance";
import { NotificationService } from "../../artifacts/api-server/src/services/notificationService";
import { ensureRbacSeeded } from "../../artifacts/api-server/src/services/rbacService";
import { API_ORIGIN_HEADERS, type SeededUser } from "../security/helpers";
import {
  as, approvedLeave, at, casualUsed, cleanUp, dayOf, finalizeMonth, leavesOf, MONTH, openMonth, payroll, person, rootUser, setClock, TODAY, workedMonth,
} from "../fixtures/hr-clock";

const DAY = "2031-03-05"; // a Wednesday
const reason = "I was at a client shoot";
const march = (day: number) => `2031-03-${String(day).padStart(2, "0")}`;
let root: SeededUser;
let hr: SeededUser;

beforeAll(async () => {
  setClock(TODAY);
  await ensureRbacSeeded();
  root = await rootUser();
  hr = await person("HR", ["attendance", "leaves"]);
});
beforeEach(() => setClock(TODAY));
afterEach(() => vi.restoreAllMocks());
afterAll(cleanUp);

const direct = (userId: string, body: object) => as(hr).post("/attendance/corrections/direct", { userId, date: DAY, reason, ...body });
async function ask(emp: SeededUser, body: object): Promise<string> {
  const res = await as(emp).post("/attendance/corrections", { date: DAY, reason, ...body });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id;
}
const decide = (id: string, verb: "approve" | "reject", body: object = {}) => as(hr).post(`/attendance/corrections/${id}/${verb}`, body);
const listed = async (viewer: SeededUser, id: string) => (await as(viewer).get("/attendance/corrections")).body.find((c: any) => c.id === id);
const permissionId = async (code: string) => (await db.select().from(permissionsTable).where(eq(permissionsTable.code, code)))[0].id;
const override = async (user: SeededUser, code: string, effect: "ALLOW" | "DENY") =>
  db.insert(userPermissionOverridesTable).values({ userId: user.id, permissionId: await permissionId(code), effect });
const notices = () => {
  const spy = vi.spyOn(NotificationService, "createNotification");
  return (part: string) => spy.mock.calls.map(([n]) => n).filter((n) => n.title.includes(part));
};

describe("withdraw", () => {
  it("the owner takes back a pending request and may ask again; nobody else can, and a decided one is refused", async () => {
    const emp = await person();
    const other = await person();
    const id = await ask(emp, { checkIn: "09:00" });
    const url = `/attendance/corrections/${id}/withdraw`;
    for (const user of [other, hr]) expect((await as(user).post(url)).status).toBe(403);

    const sent = notices();
    const res = await as(emp).post(url);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id, status: "WITHDRAWN", decidedBy: null, before: null, after: null });
    const told = sent("withdrawn");
    expect(told.map((n) => n.userId)).toContain(hr.id);
    expect(told.map((n) => n.userId)).not.toContain(emp.id);
    expect(told[0].message).toBe(`HR EMPLOYEE withdrew the correction request for ${DAY}. Nothing to decide.`);

    expect((await as(emp).post(url)).status).toBe(409);
    expect((await decide(id, "approve")).status).toBe(409);
    expect(await dayOf(emp.id, DAY)).toBeUndefined();
    expect((await as(emp).get("/attendance/corrections?status=WITHDRAWN")).body.map((c: any) => c.id)).toEqual([id]);
    expect((await as(hr).get("/attendance/corrections?status=PENDING")).body.map((c: any) => c.id)).not.toContain(id);

    const again = await ask(emp, { checkIn: "09:10" });
    expect((await decide(again, "approve")).status).toBe(200);
    expect((await as(emp).post(`/attendance/corrections/${again}/withdraw`)).status).toBe(409);
    expect((await as(emp).post(`/attendance/corrections/${crypto.randomUUID()}/withdraw`)).status).toBe(404);
  });

  it("someone who decides for others can withdraw their own request, but still not decide it", async () => {
    const id = await ask(hr, { date: march(4), checkIn: "09:00" });
    expect((await decide(id, "approve")).status).toBe(403);
    expect((await as(hr).post(`/attendance/corrections/${id}/withdraw`)).status).toBe(200);
  });

  it("a request is either withdrawn or decided, never both", async () => {
    const emp = await person();
    const id = await ask(emp, { checkIn: "09:00" });
    const results = await Promise.all([as(emp).post(`/attendance/corrections/${id}/withdraw`), decide(id, "approve")]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const { status } = await listed(emp, id);
    expect(Boolean(await dayOf(emp.id, DAY))).toBe(status === "APPROVED");
  });
});

describe("the approver sees what approving will do", () => {
  it("a new check-in time can change the status a manager chose", async () => {
    const emp = await person();
    await direct(emp.id, { status: "HALF_DAY", checkIn: "09:00" });
    const id = await ask(emp, { checkIn: "09:10" });
    const row = await listed(hr, id);
    expect(row.current).toEqual({ status: "HALF_DAY", checkInAt: at(DAY, "09:00").toISOString(), checkOutAt: null, isLate: false, overtimeMin: 0, overtimeStatus: null });
    expect(row.preview).toMatchObject({ blocked: null, after: { status: "PRESENT", checkInAt: at(DAY, "09:10").toISOString() }, overtimeReview: null, returnedLeave: null });
    const res = await decide(id, "approve");
    expect(res.body.after).toEqual(row.preview.after);
    expect((await listed(hr, id)).preview).toBeNull();
  });

  it("a half day and approved overtime that needs a new review: in the list, the answer, the notice and the pay", async () => {
    const emp = await person();
    await workedMonth(emp.id, [DAY]);
    await direct(emp.id, { checkIn: "09:00", checkOut: "20:00" });
    expect((await as(hr).post(`/attendance/overtime/${(await dayOf(emp.id, DAY)).id}/approve`)).status).toBe(200);
    expect(await payroll(root, emp.id)).toMatchObject({ net: 21375 });

    const id = await ask(emp, { checkIn: "12:30", checkOut: "20:30" });
    const { preview } = await listed(hr, id);
    expect(preview).toMatchObject({ after: { status: "HALF_DAY", isLate: true, overtimeMin: 150, overtimeStatus: "PENDING" }, overtimeReview: "NEEDED" });
    expect(await dayOf(emp.id, DAY)).toMatchObject({ status: "PRESENT", overtimeStatus: "APPROVED" }); // looking changes nothing

    const sent = notices();
    const res = await decide(id, "approve");
    expect(res.body).toMatchObject({ overtimeReview: "NEEDED", after: preview.after });
    expect(sent("approved")[0].message).toBe(`Your correction of ${DAY} was approved. The approved overtime of that day changed and needs a new review before it is paid.`);
    expect(await payroll(root, emp.id)).toMatchObject({ halfDays: 1, net: 20500 });
  });

  it("says when a direct correction resets or removes approved overtime, and only then", async () => {
    const emp = await person();
    await workedMonth(emp.id, [DAY]);
    const approveOvertime = async () => expect((await as(hr).post(`/attendance/overtime/${(await dayOf(emp.id, DAY)).id}/approve`)).status).toBe(200);
    expect((await direct(emp.id, { checkIn: "09:00", checkOut: "20:00" })).body.overtimeReview).toBeNull();
    await approveOvertime();
    expect(await payroll(root, emp.id)).toMatchObject({ net: 21375 });

    const sent = notices();
    expect((await direct(emp.id, { checkIn: "09:20" })).body.overtimeReview).toBeNull();
    expect((await direct(emp.id, { checkOut: "20:01" })).body).toMatchObject({ overtimeReview: "NEEDED", after: { overtimeMin: 121, overtimeStatus: "PENDING" } });
    expect(await payroll(root, emp.id)).toMatchObject({ net: 21000 });
    await approveOvertime();
    expect((await direct(emp.id, { checkOut: "17:30" })).body).toMatchObject({ overtimeReview: "REMOVED", after: { overtimeMin: 0 } });
    expect(sent("Attendance corrected").map((n) => n.message)).toEqual([
      `Your attendance on ${DAY} was corrected. Reason: ${reason}`,
      `Your attendance on ${DAY} was corrected. The approved overtime of that day changed and needs a new review before it is paid. Reason: ${reason}`,
      `Your attendance on ${DAY} was corrected. The approved overtime of that day was removed. Reason: ${reason}`,
    ]);
  });

  it("names the leave type and the days that really go back, and says why a request can no longer be approved", async () => {
    const unpaid = await person();
    const paid = await person();
    const absent = await person();
    const ids = [await ask(unpaid, { checkIn: "09:00" }), await ask(paid, { checkIn: "09:00" }), await ask(absent, { status: "ABSENT" })];
    await approvedLeave(unpaid, hr, "UNPAID", DAY, DAY);
    await approvedLeave(paid, hr, "CASUAL", DAY, march(6));
    await approvedLeave(absent, hr, "CASUAL", DAY, DAY);
    expect((await listed(hr, ids[0])).preview.returnedLeave).toEqual({ type: "UNPAID", date: DAY, daysReturned: 0 });
    expect((await listed(hr, ids[1])).preview.returnedLeave).toEqual({ type: "CASUAL", date: DAY, daysReturned: 1 });
    expect((await listed(hr, ids[2])).preview).toEqual({
      blocked: "This day is inside an approved leave, so it cannot be marked absent", after: null, overtimeReview: null, returnedLeave: null,
    });
    expect((await decide(ids[2], "approve")).body.code).toBe("ON_APPROVED_LEAVE");
    for (const id of ids.slice(0, 2)) {
      const { preview } = await listed(hr, id);
      expect((await decide(id, "approve")).body).toMatchObject({ after: preview.after, returnedLeave: preview.returnedLeave });
    }

    const locked = await ask(absent, { date: march(4), checkIn: "09:00" });
    await finalizeMonth(MONTH);
    try {
      expect((await listed(hr, locked)).preview.blocked).toBe((await decide(locked, "approve")).body.error.message);
    } finally {
      await openMonth(MONTH);
    }
  });
});

describe("a direct correction and an open request for the same day", () => {
  it("closes the request, so approving it later cannot undo the correction, and the employee may ask again", async () => {
    const emp = await person();
    const id = await ask(emp, { status: "PRESENT" });
    const otherDay = await ask(emp, { date: march(6), status: "PRESENT" });
    const sent = notices();
    expect((await direct(emp.id, { status: "HALF_DAY" })).status).toBe(201);
    expect(sent("Attendance corrected")[0].message).toBe(`Your attendance on ${DAY} was corrected. Your own request for this day is closed. Reason: ${reason}`);
    expect(await listed(emp, id)).toMatchObject({ status: "REJECTED", decidedBy: hr.id, decisionNote: "Corrected directly by a manager", before: null, after: null });
    expect((await listed(emp, otherDay)).status).toBe("PENDING");
    expect((await decide(id, "approve")).status).toBe(409);
    expect((await dayOf(emp.id, DAY)).status).toBe("HALF_DAY");
    await ask(emp, { status: "PRESENT" });
  });

  it("a refused direct correction leaves the request open", async () => {
    const emp = await person();
    const id = await ask(emp, { status: "PRESENT" });
    expect((await direct(emp.id, { checkOut: "18:00" })).status).toBe(400);
    expect((await listed(emp, id)).status).toBe("PENDING");
  });

  it("at the same moment as an approval: both answer, and nothing stays pending", async () => {
    const emp = await person();
    const id = await ask(emp, { status: "PRESENT" });
    const [approval, correction] = await Promise.all([decide(id, "approve"), direct(emp.id, { status: "HALF_DAY" })]);
    expect([200, 409]).toContain(approval.status);
    expect(correction.status).toBe(201);
    expect((await dayOf(emp.id, DAY)).status).toBe("HALF_DAY");
    expect((await listed(emp, id)).status).toBe(approval.status === 200 ? "APPROVED" : "REJECTED");
  });
});

describe("who may act and who is told", () => {
  it("a token is needed, and each permission opens only its own actions", async () => {
    const emp = await person();
    const id = await ask(emp, { checkIn: "09:00" });
    for (const url of ["/corrections", "/corrections/direct", `/corrections/${id}/approve`, `/corrections/${id}/reject`, `/corrections/${id}/withdraw`]) {
      expect((await request(app).post(`/api/attendance${url}`).set(API_ORIGIN_HEADERS).send({})).status, url).toBe(401);
    }
    const leaveId = await approvedLeave(emp, hr, "CASUAL", march(20), march(20));
    const corrector = await person();
    const leaveApprover = await person();
    const denied = await person("MANAGER", ["attendance"]);
    await override(corrector, "attendance.manage", "ALLOW");
    await override(leaveApprover, "leave.approve", "ALLOW");
    await override(denied, "attendance.manage", "DENY");

    const body = { userId: emp.id, date: march(4), checkIn: "09:00", reason };
    for (const user of [leaveApprover, denied]) {
      expect((await as(user).post("/attendance/corrections/direct", body)).status).toBe(403);
      expect((await as(user).post(`/attendance/corrections/${id}/approve`)).status).toBe(403);
      expect(await listed(user, id)).toBeUndefined();
    }
    expect((await as(corrector).post("/attendance/corrections/direct", body)).status).toBe(201);
    expect((await as(corrector).post(`/attendance/corrections/${id}/approve`)).status).toBe(200);
    expect((await as(corrector).post(`/leaves/${leaveId}/cancel`)).status).toBe(403);
    expect((await as(leaveApprover).post(`/leaves/${leaveId}/cancel`)).status).toBe(200);
  });

  it("a request is announced to exactly the people who may decide it", async () => {
    const emp = await person();
    const manager = await person("MANAGER", ["attendance"]);
    const denied = await person("MANAGER", ["attendance"]);
    const granted = await person();
    const byRole = await person();
    await override(denied, "attendance.manage", "DENY");
    await override(granted, "attendance.manage", "ALLOW");
    const [role] = await db.insert(rolesTable).values({ name: `Attendance desk ${crypto.randomUUID()}` }).returning();
    try {
      await db.insert(rolePermissionsTable).values({ roleId: role.id, permissionId: await permissionId("attendance.manage") });
      await db.insert(userRolesTable).values({ userId: byRole.id, roleId: role.id });
      const sent = notices();
      await ask(emp, { checkIn: "09:00" });
      const told = sent("requested").map((n) => n.userId);
      for (const user of [root, hr, manager, granted, byRole]) expect(told).toContain(user.id);
      for (const user of [emp, denied]) expect(told).not.toContain(user.id);

      await ask(granted, { checkIn: "09:00" });
      expect(sent("requested").filter((n) => n.createdBy === granted.id).map((n) => n.userId)).not.toContain(granted.id);
    } finally {
      await db.delete(rolesTable).where(eq(rolesTable.id, role.id));
    }
  });
});

it("the pending request of a deleted employee cannot be approved, only rejected, like a direct correction", async () => {
  const emp = await person();
  const id = await ask(emp, { checkIn: "09:05", checkOut: "17:00" });
  expect((await as(root).delete(`/users/${emp.id}`)).status).toBeLessThan(300);
  expect((await db.select().from(usersTable).where(eq(usersTable.id, emp.id)))[0].deletedAt).not.toBeNull();

  const message = "This person's account was deleted, so the day can no longer be changed. You can reject the request.";
  expect((await listed(hr, id)).preview).toMatchObject({ blocked: message, after: null });
  const res = await decide(id, "approve");
  expect(res.status).toBe(409);
  expect(res.body).toMatchObject({ code: "EMPLOYEE_LEFT", error: { message } });
  expect((await direct(emp.id, { checkIn: "09:05" })).status).toBe(404);
  expect(await dayOf(emp.id, DAY)).toBeUndefined();
  expect((await decide(id, "reject")).body.status).toBe("REJECTED");
});

describe("a worked day inside the dates of approved leave", () => {
  it("unpaid leave: a wrong check-in made while the leave was pending can be marked absent, and asked for as leave again", async () => {
    const emp = await person();
    await workedMonth(emp.id, [march(11), march(12), march(13)]);
    const leave = await as(emp).post("/leaves", { type: "UNPAID", startDate: march(11), endDate: march(13) });
    expect((await as(emp).post("/attendance/check-in")).status).toBe(200);
    expect((await as(hr).post(`/leaves/${leave.body.id}/approve`)).status).toBe(200);
    setClock(march(14));
    expect(await payroll(root, emp.id)).toMatchObject({ unpaidLeaveDays: 2, net: 19000 });

    // Asking changes nothing yet: the leave is split only when the correction is applied.
    const id = await ask(emp, { date: march(12), status: "ABSENT" });
    expect(await leavesOf(emp.id)).toEqual([{ start: "11", end: "13", status: "APPROVED", charged: 2 }]);
    expect((await listed(hr, id)).preview).toMatchObject({ blocked: null, after: { status: "ABSENT" }, returnedLeave: null });
    const res = await decide(id, "approve");
    expect(res.status).toBe(200);
    expect(res.body.returnedLeave).toBeNull();
    expect(await leavesOf(emp.id)).toEqual([
      { start: "11", end: "11", status: "APPROVED", charged: 1 },
      { start: "13", end: "13", status: "APPROVED", charged: 1 },
    ]);
    expect(await dayOf(emp.id, march(12))).toMatchObject({ status: "ABSENT", checkInAt: null });
    expect(await payroll(root, emp.id)).toMatchObject({ unpaidLeaveDays: 2, absentDays: 1, net: 18000 });
    // The real leave days still cannot be marked absent.
    expect((await direct(emp.id, { date: march(13), status: "ABSENT" })).body.code).toBe("ON_APPROVED_LEAVE");

    await approvedLeave(emp, hr, "UNPAID", march(12), march(12));
    expect(await payroll(root, emp.id)).toMatchObject({ unpaidLeaveDays: 3, absentDays: 0, net: 18000 });
  });

  it("paid leave: a day wrongly recorded as worked becomes an absence, not a free leave day", async () => {
    const emp = await person();
    await workedMonth(emp.id, [march(5)]);
    await approvedLeave(emp, hr, "CASUAL", march(4), march(5));
    expect(await casualUsed(emp.id)).toBe(1);
    const res = await direct(emp.id, { date: march(4), status: "ABSENT" });
    expect(res.status).toBe(201);
    expect(res.body.returnedLeave).toBeNull();
    expect(await leavesOf(emp.id)).toEqual([{ start: "05", end: "05", status: "APPROVED", charged: 1 }]);
    expect(await casualUsed(emp.id)).toBe(1);
    expect(await payroll(root, emp.id)).toMatchObject({ paidLeaveDays: 1, absentDays: 1, net: 20000 });
  });
});

describe("GET /attendance/today on a leave day", () => {
  it("says when the finalized month refuses the check-in", async () => {
    const emp = await person();
    await approvedLeave(emp, hr, "CASUAL", TODAY, TODAY);
    expect((await as(emp).get("/attendance/today")).body.leaveToday).toMatchObject({ locked: false, returnsToBalance: true });
    await finalizeMonth(MONTH);
    try {
      expect((await as(emp).get("/attendance/today")).body.leaveToday.locked).toBe(true);
      expect((await as(emp).post("/attendance/check-in")).body.code).toBe("PAYROLL_FINALIZED");
    } finally {
      await openMonth(MONTH);
    }
  });

  it("promises a day back only when one is really given", async () => {
    const emp = await person();
    const holiday = await as(hr).post("/holidays", { name: "Test holiday", date: march(13) });
    await approvedLeave(emp, hr, "CASUAL", TODAY, march(13));
    expect((await as(hr).delete(`/holidays/${holiday.body.id}`)).status).toBeLessThan(300);
    expect((await as(emp).get("/attendance/today")).body.leaveToday.returnsToBalance).toBe(false);
    expect((await as(emp).post("/attendance/check-in")).body.returnedLeave).toMatchObject({ daysReturned: 0 });
  });
});

describe("corrections, pay and the absent sweep", () => {
  it("the sweep leaves a corrected day alone and marks a cancelled leave day absent; a swept day can be corrected", async () => {
    const corrected = await person();
    const cancelled = await person();
    const swept = await person();
    await direct(corrected.id, { date: march(11), checkIn: "09:00", checkOut: "17:30" });
    setClock(march(10));
    const leaveId = await approvedLeave(cancelled, hr, "CASUAL", march(11), march(11));
    expect((await as(hr).post(`/leaves/${leaveId}/cancel`)).status).toBe(200);
    setClock(TODAY);
    await processAbsentForDate(march(11));
    expect(await dayOf(corrected.id, march(11))).toMatchObject({ status: "PRESENT", checkInAt: at(march(11), "09:00") });
    expect((await dayOf(cancelled.id, march(11))).status).toBe("ABSENT");
    expect((await dayOf(swept.id, march(11))).status).toBe("ABSENT");
    expect((await direct(swept.id, { date: march(11), checkIn: "09:00" })).body).toMatchObject({ before: { status: "ABSENT" }, after: { status: "PRESENT" } });
    await processAbsentForDate(march(11));
    expect((await dayOf(swept.id, march(11))).status).toBe("PRESENT");
  });

  it("net pay: a worked day marked absent costs a day, a leave day worked as a half day costs half a day", async () => {
    const emp = await person();
    await workedMonth(emp.id);
    await direct(emp.id, { status: "ABSENT" });
    expect(await payroll(root, emp.id)).toMatchObject({ presentDays: 20, absentDays: 1, net: 20000 });

    const onLeave = await person();
    await workedMonth(onLeave.id, [DAY]);
    await approvedLeave(onLeave, hr, "CASUAL", DAY, DAY);
    expect((await direct(onLeave.id, { checkIn: "13:00", checkOut: "17:30" })).body).toMatchObject({ after: { status: "HALF_DAY" }, returnedLeave: { daysReturned: 1 } });
    expect(await payroll(root, onLeave.id)).toMatchObject({ paidLeaveDays: 0, lopDays: 0.5, net: 20500 });
  });

  it("after a real finalize a correction is refused and the saved payslip stays the same", async () => {
    const emp = await person();
    await workedMonth(emp.id, [DAY]);
    const id = await ask(emp, { checkIn: "09:00", checkOut: "17:30" });
    setClock("2031-04-02");
    expect((await as(root).post(`/payroll/runs/${MONTH}/finalize`)).status).toBeLessThan(300);
    try {
      const before = await payroll(root, emp.id);
      expect(before).toMatchObject({ presentDays: 20, net: 20000 });
      expect((await decide(id, "approve")).body.code).toBe("PAYROLL_FINALIZED");
      expect((await direct(emp.id, { checkIn: "09:00" })).body.code).toBe("PAYROLL_FINALIZED");
      expect((await as(emp).post(`/attendance/corrections/${id}/withdraw`)).status).toBe(200); // changes no attendance
      expect(await db.select().from(attendanceTable).where(and(eq(attendanceTable.userId, emp.id), eq(attendanceTable.date, DAY)))).toEqual([]);
      expect(await payroll(root, emp.id)).toEqual(before);
      expect(await db.select().from(attendanceCorrectionsTable).where(and(eq(attendanceCorrectionsTable.userId, emp.id), eq(attendanceCorrectionsTable.status, "APPROVED")))).toEqual([]);
    } finally {
      await openMonth(MONTH);
    }
  });
});
