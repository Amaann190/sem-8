// Owner rule of 2026-12-29: the employee asks for a correction, an attendance manager decides or corrects directly,
// nobody their own day, and finalized months stay locked.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@workspace/db";
import { attendanceCorrectionsTable, attendanceTable, leaveRequestsTable } from "@workspace/db/schema";
import type { SeededUser } from "../security/helpers";
import {
  as, approvedLeave, at, casualUsed, cleanUp, dayOf, finalizeMonth, leavesOf, openMonth, payroll, person, rootUser, setClock, TODAY, workedMonth,
} from "../fixtures/hr-clock";

const DAY = "2031-03-05"; // a Wednesday
const reason = "I was at a client shoot";
let root: SeededUser;
let hr: SeededUser;

beforeAll(async () => {
  setClock(TODAY);
  root = await rootUser();
  hr = await person("HR", ["attendance", "leaves"]);
});
beforeEach(() => setClock(TODAY));
afterAll(cleanUp);

const absentDay = (userId: string) => db.insert(attendanceTable).values({ userId, date: DAY, status: "ABSENT" });
const direct = (userId: string, body: object) => as(hr).post("/attendance/corrections/direct", { userId, date: DAY, reason, ...body });

describe("ask and decide", () => {
  it("an approved request makes the absent day a paid day and keeps the values before and after", async () => {
    const emp = await person();
    await workedMonth(emp.id, [DAY]);
    await absentDay(emp.id);
    expect(await payroll(root, emp.id)).toMatchObject({ presentDays: 20, absentDays: 1, net: 20000 });

    const asked = await as(emp).post("/attendance/corrections", { date: DAY, checkIn: "09:05", checkOut: "17:45", reason });
    expect(asked.status).toBe(201);
    expect(asked.body).toMatchObject({ status: "PENDING", userId: emp.id, requestedBy: emp.id, reason });
    expect((await dayOf(emp.id, DAY)).status).toBe("ABSENT"); // nothing changes before the decision
    expect((await as(emp).post("/attendance/corrections", { date: DAY, status: "PRESENT", reason })).body.code).toBe("CORRECTION_PENDING");

    const listed = (await as(hr).get("/attendance/corrections?status=PENDING")).body.find((c: any) => c.id === asked.body.id);
    expect(listed).toMatchObject({ userName: "HR EMPLOYEE", current: { status: "ABSENT" } });

    const url = `/attendance/corrections/${asked.body.id}`;
    const res = await as(hr).post(`${url}/approve`, { note: "Seen on site" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      status: "APPROVED", decidedBy: hr.id, decisionNote: "Seen on site", before: { status: "ABSENT", checkInAt: null }, after: { status: "PRESENT", isLate: false },
    });
    expect(await dayOf(emp.id, DAY)).toMatchObject({ status: "PRESENT", checkInAt: at(DAY, "09:05"), checkOutAt: at(DAY, "17:45"), overtimeMin: 0, overtimeStatus: null });
    expect(await payroll(root, emp.id)).toMatchObject({ presentDays: 21, absentDays: 0, lopDays: 0, net: 21000 });
    expect((await as(hr).post(`${url}/approve`)).status).toBe(409);
    expect((await as(hr).post(`${url}/reject`)).status).toBe(409);
  });

  it("a rejected request leaves the day alone, and the employee may ask again", async () => {
    const emp = await person();
    await absentDay(emp.id);
    const asked = await as(emp).post("/attendance/corrections", { date: DAY, status: "PRESENT", reason });
    const res = await as(hr).post(`/attendance/corrections/${asked.body.id}/reject`, { note: "No shoot that day" });
    expect(res.body).toMatchObject({ status: "REJECTED", decisionNote: "No shoot that day", before: null, after: null });
    expect((await dayOf(emp.id, DAY)).status).toBe("ABSENT");
    expect((await as(emp).post("/attendance/corrections", { date: DAY, status: "PRESENT", reason })).status).toBe(201);
  });

  it("refuses one's own request, people without attendance.manage, and shows employees only their own", async () => {
    const emp = await person();
    const other = await person();
    const own = await as(hr).post("/attendance/corrections", { date: DAY, checkIn: "09:00", reason });
    expect(own.status).toBe(201);
    for (const verb of ["approve", "reject"]) {
      expect((await as(hr).post(`/attendance/corrections/${own.body.id}/${verb}`)).status).toBe(403);
      expect((await as(emp).post(`/attendance/corrections/${own.body.id}/${verb}`)).status).toBe(403);
    }
    expect((await as(emp).post("/attendance/corrections/direct", { userId: other.id, date: DAY, status: "PRESENT", reason })).status).toBe(403);
    await as(emp).post("/attendance/corrections", { date: DAY, checkIn: "09:00", reason });
    const seen = (await as(emp).get(`/attendance/corrections?userId=${hr.id}`)).body;
    expect(seen.map((c: any) => c.userId)).toEqual([emp.id]);
    expect((await as(emp).get("/attendance/today")).body.canCorrect).toBe(false);
    expect((await as(hr).get("/attendance/today")).body.canCorrect).toBe(true);
    expect((await as(root).post(`/attendance/corrections/${own.body.id}/approve`)).status).toBe(200);
  });
});

describe("direct correction", () => {
  it("creates the day, is stored as an approved record, and never touches one's own day", async () => {
    const emp = await person();
    const res = await direct(emp.id, { checkIn: "10:15", checkOut: "18:00" });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ status: "APPROVED", requestedBy: hr.id, decidedBy: hr.id, before: null, after: { status: "PRESENT", isLate: true } });
    const stored = await db.select().from(attendanceCorrectionsTable).where(eq(attendanceCorrectionsTable.userId, emp.id));
    expect(stored).toHaveLength(1);
    expect((await direct(hr.id, { status: "PRESENT" })).status).toBe(403);
    expect((await direct(crypto.randomUUID(), { status: "PRESENT" })).status).toBe(404);
  });

  it("uses the check-in and check-out rules: half day, overtime for review, and a shift past midnight", async () => {
    const emp = await person();
    expect((await direct(emp.id, { checkIn: "12:30" })).body.after).toMatchObject({ status: "HALF_DAY", isLate: true });
    // A manager may say what the day was; the arrival stays late.
    expect((await direct(emp.id, { status: "PRESENT" })).body.after).toMatchObject({ status: "PRESENT", isLate: true });
    expect((await direct(emp.id, { checkIn: "09:00", checkOut: "20:00" })).body.after).toMatchObject({ status: "PRESENT", isLate: false, overtimeMin: 120, overtimeStatus: "PENDING" });
    expect(await payroll(root, emp.id)).toMatchObject({ overtimeHours: 0 });

    const row = await dayOf(emp.id, DAY);
    expect((await as(hr).post(`/attendance/overtime/${row.id}/approve`)).status).toBe(200);
    // Unchanged overtime keeps its review; other minutes need a new one.
    expect((await direct(emp.id, { checkIn: "09:20" })).body.after).toMatchObject({ overtimeMin: 120, overtimeStatus: "APPROVED" });
    expect((await direct(emp.id, { checkOut: "00:30", checkOutNextDay: true })).body.after).toMatchObject({ overtimeMin: 390, overtimeStatus: "PENDING" });
    expect((await dayOf(emp.id, DAY)).overtimeApprovedMin).toBeNull();
    expect((await direct(emp.id, { status: "ABSENT" })).body.after).toEqual({ status: "ABSENT", checkInAt: null, checkOutAt: null, isLate: false, overtimeMin: 0, overtimeStatus: null });
  });

  it("refuses bad input: no reason, nothing to change, the future, impossible times", async () => {
    const emp = await person();
    for (const body of [
      { reason: " ", status: "PRESENT" },
      {},
      { status: "ON_LEAVE" },
      { status: "ABSENT", checkIn: "09:00" },
      { checkIn: "25:00" },
      { checkOut: "18:00" },
      { checkIn: "10:00", checkOut: "09:00" },
      { checkIn: "09:00", checkOut: "08:00", checkOutNextDay: true },
      { date: "2031-02-30", status: "PRESENT" },
      { date: "2031-03-13", status: "PRESENT" },
      { date: TODAY, checkIn: "11:00" },
      { date: TODAY, status: "PRESENT" },
    ]) expect((await direct(emp.id, body)).status, JSON.stringify(body)).toBe(400);
    expect(await db.select().from(attendanceTable).where(eq(attendanceTable.userId, emp.id))).toEqual([]);
  });

  it("on a weekend it allows what a check-in allows: times, not a chosen status", async () => {
    const emp = await person();
    expect((await direct(emp.id, { date: "2031-03-08", status: "PRESENT" })).status).toBe(400);
    expect((await direct(emp.id, { date: "2031-03-08", checkIn: "09:00", checkOut: "19:00" })).body.after).toMatchObject({ status: "PRESENT", overtimeMin: 60, overtimeStatus: "PENDING" });
  });
});

describe("finalized months", () => {
  it("are locked when asking, when approving and for a direct correction", async () => {
    const emp = await person();
    const asked = await as(emp).post("/attendance/corrections", { date: DAY, checkIn: "09:00", reason });
    await finalizeMonth("2031-03");
    try {
      for (const res of [
        await as(emp).post("/attendance/corrections", { date: "2031-03-06", checkIn: "09:00", reason }),
        await as(hr).post(`/attendance/corrections/${asked.body.id}/approve`),
        await direct(emp.id, { checkIn: "09:00" }),
      ]) {
        expect(res.status).toBe(409);
        expect(res.body.code).toBe("PAYROLL_FINALIZED");
      }
      expect(await dayOf(emp.id, DAY)).toBeUndefined();
      // Rejecting changes no attendance, so it still works.
      expect((await as(hr).post(`/attendance/corrections/${asked.body.id}/reject`)).status).toBe(200);
    } finally {
      await openMonth("2031-03");
    }
  });
});

describe("a corrected day of approved leave", () => {
  it("unpaid leave: the worked day is paid and leaves the request, the others stay unpaid", async () => {
    const emp = await person();
    const days = ["2031-03-04", DAY, "2031-03-06"];
    await workedMonth(emp.id, days);
    await approvedLeave(emp, hr, "UNPAID", days[0], days[2]);
    expect(await payroll(root, emp.id)).toMatchObject({ unpaidLeaveDays: 3, net: 18000 });
    expect((await direct(emp.id, { checkIn: "09:00", checkOut: "17:30" })).body.returnedLeave).toMatchObject({ type: "UNPAID", daysReturned: 0 });
    expect(await payroll(root, emp.id)).toMatchObject({ presentDays: 19, unpaidLeaveDays: 2, absentDays: 0, net: 19000 });
  });

  it("paid leave: the day goes back to the balance once, also when the leave is over", async () => {
    const emp = await person();
    await approvedLeave(emp, hr, "CASUAL", DAY, "2031-03-06");
    expect(await casualUsed(emp.id)).toBe(2);
    expect((await direct(emp.id, { status: "ABSENT" })).body.code).toBe("ON_APPROVED_LEAVE");
    expect((await direct(emp.id, { status: "PRESENT" })).body.returnedLeave).toMatchObject({ daysReturned: 1 });
    expect((await direct(emp.id, { status: "HALF_DAY" })).body.returnedLeave).toBeNull();
    expect(await casualUsed(emp.id)).toBe(1);
    expect(await leavesOf(emp.id)).toEqual([{ start: "06", end: "06", status: "APPROVED", charged: 1 }]);
    expect(await db.select().from(leaveRequestsTable).where(eq(leaveRequestsTable.userId, emp.id))).toHaveLength(1);
  });
});
