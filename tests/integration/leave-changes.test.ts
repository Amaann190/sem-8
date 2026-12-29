// Owner rules of 2026-12-29: withdraw a pending request, cancel or cut short approved leave, and check in on a leave day.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@workspace/db";
import { attendanceTable, auditLogsTable, holidaysTable, leaveRequestsTable } from "@workspace/db/schema";
import { NotificationService } from "../../artifacts/api-server/src/services/notificationService";
import type { SeededUser } from "../security/helpers";
import {
  as, approvedLeave, at, casualUsed, cleanUp, dayOf, finalizeMonth, leavesOf, openMonth, payroll, person, rootUser, setClock, TODAY, WORKING_DAYS, workedMonth,
} from "../fixtures/hr-clock";

let root: SeededUser;
let hr: SeededUser;

beforeAll(async () => {
  setClock(TODAY);
  root = await rootUser();
  hr = await person("HR", ["attendance", "leaves"]);
});
beforeEach(() => setClock(TODAY));
afterAll(cleanUp);

describe("withdraw", () => {
  it("the owner takes back a pending request; nobody else can, and an approved one is refused", async () => {
    const emp = await person();
    const other = await person();
    const leave = await as(emp).post("/leaves", { type: "CASUAL", startDate: "2031-03-20", endDate: "2031-03-21" });
    const url = `/leaves/${leave.body.id}/withdraw`;
    expect((await as(other).post(url)).status).toBe(403);
    expect((await as(hr).post(url)).status).toBe(403);
    const res = await as(emp).post(url);
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("CANCELLED");
    expect((await as(emp).post(url)).status).toBe(409);
    expect((await as(hr).post(`/leaves/${leave.body.id}/approve`)).status).toBe(409);
    expect(await casualUsed(emp.id)).toBe(0);

    // The dates are free again.
    const id = await approvedLeave(emp, hr, "CASUAL", "2031-03-20", "2031-03-21");
    const late = await as(emp).post(`/leaves/${id}/withdraw`);
    expect(late.status).toBe(409);
    expect(late.body.code).toBe("LEAVE_APPROVED");
  });

  it("leaves an audit row and tells the people who may approve, not the owner", async () => {
    const emp = await person();
    const leave = await as(emp).post("/leaves", { type: "SICK", startDate: "2031-03-20", endDate: "2031-03-20" });
    const spy = vi.spyOn(NotificationService, "createNotification");
    try {
      expect((await as(emp).post(`/leaves/${leave.body.id}/withdraw`)).status).toBe(200);
      const sent = spy.mock.calls.map(([n]) => n);
      expect(sent.map((n) => n.userId)).toContain(hr.id);
      expect(sent.map((n) => n.userId)).not.toContain(emp.id);
      expect(sent[0]).toMatchObject({ type: "LEAVE", priority: "LOW", referenceId: leave.body.id });
      expect(sent[0].message).toContain("HR EMPLOYEE withdrew");
    } finally {
      spy.mockRestore();
    }
    const rows = await db.select().from(auditLogsTable).where(eq(auditLogsTable.targetUserId, emp.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ action: "LEAVE_WITHDRAWN", adminUserId: emp.id, adminUserName: "HR EMPLOYEE", targetUserName: "HR EMPLOYEE" });
    expect(JSON.parse(rows[0].details!)).toMatchObject({ leaveId: leave.body.id, from: "2031-03-20", to: "2031-03-20" });
  });
});

describe("cancel and cut short", () => {
  it("cancelling leave that has not started gives every day back", async () => {
    const emp = await person();
    // Thursday to Tuesday: the weekend was not charged.
    const id = await approvedLeave(emp, hr, "CASUAL", "2031-03-20", "2031-03-25");
    expect(await casualUsed(emp.id)).toBe(4);
    expect((await as(hr).get(`/leaves/${id}/unused`)).body).toMatchObject({ days: 4, daysReturned: 4, whole: true });
    const res = await as(hr).post(`/leaves/${id}/cancel`, { reason: "Trip moved" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "CANCELLED", daysCharged: 0, daysReturned: 4 });
    expect(await casualUsed(emp.id)).toBe(0);
    expect(await db.select().from(attendanceTable).where(eq(attendanceTable.userId, emp.id))).toEqual([]);
    const [audit] = await db.select().from(auditLogsTable).where(eq(auditLogsTable.targetUserId, emp.id));
    expect(audit).toMatchObject({ action: "LEAVE_CANCELLED", adminUserId: hr.id, adminUserName: "HR HR", targetUserName: "HR EMPLOYEE", reason: "Trip moved" });
  });

  it("cancelling running leave keeps the days already taken and frees today and later", async () => {
    const emp = await person();
    setClock("2031-03-07");
    const id = await approvedLeave(emp, hr, "CASUAL", "2031-03-10", "2031-03-14");
    setClock(TODAY);
    const res = await as(hr).post(`/leaves/${id}/cancel`);
    expect(res.body).toMatchObject({ status: "APPROVED", endDate: "2031-03-11", daysCharged: 2, daysReturned: 3 });
    expect(await casualUsed(emp.id)).toBe(2);
    expect((await dayOf(emp.id, "2031-03-11")).status).toBe("ON_LEAVE");
    expect(await dayOf(emp.id, TODAY)).toBeUndefined();
  });

  it("cuts short to a new last day, never into the past, and keeps days that were worked", async () => {
    const emp = await person();
    setClock("2031-03-07");
    const id = await approvedLeave(emp, hr, "CASUAL", "2031-03-10", "2031-03-18");
    setClock(TODAY);
    expect((await as(hr).post(`/leaves/${id}/cut-short`)).status).toBe(400);
    expect((await as(hr).post(`/leaves/${id}/cut-short`, { lastDay: "2031-03-10" })).status).toBe(400);
    expect((await as(hr).post(`/leaves/${id}/cut-short`, { lastDay: "2031-03-18" })).status).toBe(400);
    const res = await as(hr).post(`/leaves/${id}/cut-short`, { lastDay: "2031-03-13" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ endDate: "2031-03-13", daysCharged: 4, daysReturned: 3 });
    expect(await casualUsed(emp.id)).toBe(4);
  });

  it("gives back what was charged, even when a holiday was added afterwards", async () => {
    const emp = await person();
    const id = await approvedLeave(emp, hr, "CASUAL", "2031-03-24", "2031-03-26");
    const [h] = await db.insert(holidaysTable).values({ name: "Late holiday", date: "2031-03-25", type: "COMPANY" }).returning();
    await as(hr).post(`/leaves/${id}/cancel`);
    await db.delete(holidaysTable).where(eq(holidaysTable.id, h.id));
    expect(await casualUsed(emp.id)).toBe(0);
  });

  it("refuses the owner, people without leave.approve, one's own leave, leave that is over, and finalized months", async () => {
    const emp = await person();
    const id = await approvedLeave(emp, hr, "CASUAL", "2031-03-20", "2031-03-20");
    for (const path of ["cancel", "cut-short"]) expect((await as(emp).post(`/leaves/${id}/${path}`)).status).toBe(403);
    expect((await as(emp).get(`/leaves/${id}/unused`)).status).toBe(403);

    const own = await approvedLeave(hr, root, "CASUAL", "2031-03-20", "2031-03-20");
    expect((await as(hr).post(`/leaves/${own}/cancel`)).status).toBe(403);

    const over = await approvedLeave(emp, hr, "CASUAL", "2031-03-04", "2031-03-05");
    const res = await as(hr).post(`/leaves/${over}/cancel`);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("LEAVE_OVER");
    expect(res.body.message).toMatch(/Attendance page/);

    await finalizeMonth("2031-03");
    try {
      // The question before cancelling is refused the same way, so it promises nothing.
      const asked = await as(hr).get(`/leaves/${id}/unused`);
      expect(asked.status).toBe(409);
      expect(asked.body.code).toBe("PAYROLL_FINALIZED");
      const locked = await as(hr).post(`/leaves/${id}/cancel`);
      expect(locked.status).toBe(409);
      expect(locked.body.code).toBe("PAYROLL_FINALIZED");
    } finally {
      await openMonth("2031-03");
    }
    expect(await casualUsed(emp.id)).toBe(3);
  });

  it("cancelled unpaid leave stops costing pay once the days are worked", async () => {
    const emp = await person();
    await workedMonth(emp.id, ["2031-03-20", "2031-03-21"]);
    const id = await approvedLeave(emp, hr, "UNPAID", "2031-03-20", "2031-03-21");
    expect(await payroll(root, emp.id)).toMatchObject({ unpaidLeaveDays: 2, lopDays: 2, net: 19000 });
    expect((await as(hr).post(`/leaves/${id}/cancel`)).body).toMatchObject({ days: 2, daysReturned: 0 });
    expect(await payroll(root, emp.id)).toMatchObject({ unpaidLeaveDays: 0, absentDays: 2 });
    for (const date of ["2031-03-20", "2031-03-21"]) await db.insert(attendanceTable).values({ userId: emp.id, date, status: "PRESENT", checkInAt: at(date, "09:00") });
    expect(await payroll(root, emp.id)).toMatchObject({ lopDays: 0, net: 21000 });
  });
});

describe("check-in on a day of approved leave", () => {
  const around = ["2031-03-11", TODAY, "2031-03-13"];

  it("paid leave, middle day: today says so, the day is worked and returned, the other days stay leave", async () => {
    const emp = await person();
    await workedMonth(emp.id, around);
    await approvedLeave(emp, hr, "CASUAL", around[0], around[2]);
    expect(await payroll(root, emp.id)).toMatchObject({ presentDays: 18, paidLeaveDays: 3, net: 21000 });
    expect((await as(emp).get("/attendance/today")).body).toMatchObject({
      checkedIn: false, leaveToday: { type: "CASUAL", returnsToBalance: true, checkInCountsAs: "PRESENT" },
    });

    const res = await as(emp).post("/attendance/check-in");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "PRESENT", isLate: false, returnedLeave: { type: "CASUAL", daysReturned: 1 } });
    expect(await casualUsed(emp.id)).toBe(2);
    expect(await leavesOf(emp.id)).toEqual([
      { start: "11", end: "11", status: "APPROVED", charged: 1 },
      { start: "13", end: "13", status: "APPROVED", charged: 1 },
    ]);
    expect(await payroll(root, emp.id)).toMatchObject({ presentDays: 19, paidLeaveDays: 2, absentDays: 0, net: 21000 });
    expect((await as(emp).get("/attendance/today")).body).toMatchObject({ checkedIn: true, leaveToday: null });
    expect((await as(emp).post("/attendance/check-in")).status).toBe(400);
    // The remaining part can still be cancelled on its own.
    const later = (await db.select().from(leaveRequestsTable).where(eq(leaveRequestsTable.userId, emp.id))).find((l) => l.startDate === around[2])!;
    expect((await as(hr).post(`/leaves/${later.id}/cancel`)).body.daysReturned).toBe(1);
    expect(await casualUsed(emp.id)).toBe(1);
  });

  it("unpaid leave: the worked day is paid, the other two still are not", async () => {
    const emp = await person();
    await workedMonth(emp.id, around);
    await approvedLeave(emp, hr, "UNPAID", around[0], around[2]);
    expect(await payroll(root, emp.id)).toMatchObject({ unpaidLeaveDays: 3, lopDays: 3, net: 18000 });
    expect((await as(emp).get("/attendance/today")).body.leaveToday).toMatchObject({ type: "UNPAID", returnsToBalance: false });
    expect((await as(emp).post("/attendance/check-in")).body.returnedLeave).toMatchObject({ daysReturned: 0 });
    expect(await payroll(root, emp.id)).toMatchObject({ presentDays: 19, unpaidLeaveDays: 2, lopDays: 2, net: 19000 });
  });

  it("the first, the last and the only day of a leave", async () => {
    for (const [start, end, left] of [
      [TODAY, "2031-03-14", [{ start: "13", end: "14", status: "APPROVED", charged: 2 }]],
      ["2031-03-10", TODAY, [{ start: "10", end: "11", status: "APPROVED", charged: 2 }]],
      [TODAY, TODAY, [{ start: "12", end: "12", status: "CANCELLED", charged: 0 }]],
    ] as const) {
      const emp = await person();
      await approvedLeave(emp, hr, "CASUAL", start, end);
      const before = await casualUsed(emp.id);
      expect((await as(emp).post("/attendance/check-in")).status).toBe(200);
      expect(await leavesOf(emp.id)).toEqual(left);
      expect(await casualUsed(emp.id)).toBe(before - 1);
    }
  });

  it("a late arrival counts as a half day, by the normal rule, and the page says so first", async () => {
    const emp = await person();
    await approvedLeave(emp, hr, "CASUAL", TODAY, TODAY);
    setClock(TODAY, "13:00");
    expect((await as(emp).get("/attendance/today")).body.leaveToday.checkInCountsAs).toBe("HALF_DAY");
    expect((await as(emp).post("/attendance/check-in")).body.status).toBe("HALF_DAY");
  });

  it("a weekend inside a longer leave was never charged, so nothing changes", async () => {
    const emp = await person();
    await approvedLeave(emp, hr, "CASUAL", "2031-03-14", "2031-03-17");
    setClock("2031-03-15");
    expect((await as(emp).get("/attendance/today")).body.leaveToday).toBeNull();
    expect((await as(emp).post("/attendance/check-in")).body.returnedLeave).toBeNull();
    expect(await casualUsed(emp.id)).toBe(2);
    expect(WORKING_DAYS).not.toContain("2031-03-15");
  });

  it("is refused when the month is finalized, and changes nothing", async () => {
    const emp = await person();
    await approvedLeave(emp, hr, "CASUAL", TODAY, TODAY);
    await finalizeMonth("2031-03");
    try {
      const res = await as(emp).post("/attendance/check-in");
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("PAYROLL_FINALIZED");
    } finally {
      await openMonth("2031-03");
    }
    expect((await dayOf(emp.id, TODAY)).status).toBe("ON_LEAVE");
    expect(await casualUsed(emp.id)).toBe(1);
  });

  it("two check-ins at the same moment return the day once", async () => {
    const emp = await person();
    await approvedLeave(emp, hr, "CASUAL", around[0], around[2]);
    const results = await Promise.all([as(emp).post("/attendance/check-in"), as(emp).post("/attendance/check-in")]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 400]);
    expect(await casualUsed(emp.id)).toBe(2);
  });
});
