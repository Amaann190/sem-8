// What the payroll page and the holidays card are told: undecided corrections of a month, and approved leave on a holiday's date.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { eq } from "drizzle-orm";
import { db } from "@workspace/db";
import { attendanceCorrectionsTable, holidaysTable, leaveRequestsTable } from "@workspace/db/schema";
import app from "../../artifacts/api-server/src/app";
import { signToken } from "../../artifacts/api-server/src/lib/jwt";
import { bearer, type SeededUser } from "../security/helpers";
import { approvedLeave, as, casualUsed, cleanUp, leavesOf, MONTH, openMonth, payroll, person, setClock, TODAY, workedMonth } from "../fixtures/hr-clock";

const ADDED = "2031-03-19"; // a Wednesday
let hr: SeededUser;
let emp: SeededUser;
let other: SeededUser;

const pendingCorrections = async (who: SeededUser, month = MONTH) => {
  const res = await as(who).get(`/payroll/summary?month=${month}`);
  expect(res.status).toBe(200);
  return res.body.pendingCorrections;
};

beforeAll(async () => {
  setClock(TODAY);
  hr = await person("HR", ["attendance", "leaves"]);
  emp = await person();
  other = await person();
});
afterAll(async () => {
  await db.delete(holidaysTable).where(eq(holidaysTable.date, ADDED));
  await openMonth(MONTH);
  await cleanUp();
});

describe("GET /payroll/summary: pendingCorrections", () => {
  it("counts the month's undecided corrections for payroll managers only", async () => {
    const before = await pendingCorrections(hr);
    const asked = await as(emp).post("/attendance/corrections", { date: "2031-03-11", checkIn: "09:00", checkOut: "17:30", reason: "Forgot to check in" });
    expect(asked.status).toBe(201);
    expect(await pendingCorrections(hr)).toBe(before + 1);
    expect(await pendingCorrections(hr, "2031-02")).toBe(0);
    expect(await pendingCorrections(emp)).toBeUndefined();

    const [row] = await db.select().from(attendanceCorrectionsTable).where(eq(attendanceCorrectionsTable.userId, emp.id));
    expect((await as(hr).post(`/attendance/corrections/${row.id}/reject`, {})).status).toBe(200);
    expect(await pendingCorrections(hr)).toBe(before);
  });

  it("does not block finalizing", async () => {
    await workedMonth(other.id, ["2031-03-11"]);
    const asked = await as(other).post("/attendance/corrections", { date: "2031-03-11", checkIn: "09:00", checkOut: "17:30", reason: "Forgot to check in" });
    expect(asked.status).toBe(201);
    setClock("2031-04-02");
    expect(await pendingCorrections(hr)).toBeGreaterThan(0);
    expect((await as(hr).post(`/payroll/runs/${MONTH}/finalize`)).status).toBe(200);
    await openMonth(MONTH);
    setClock(TODAY);
  });
});

describe("holidays on a day of approved leave", () => {
  it("adding and deleting say how many approved requests include the day, and change no balance", async () => {
    await approvedLeave(emp, hr, "CASUAL", "2031-03-17", "2031-03-21");
    // Neither of these counts: one still pending on the day, one approved that ends the day before.
    await db.insert(leaveRequestsTable).values([
      { userId: other.id, type: "CASUAL", startDate: ADDED, endDate: ADDED, status: "PENDING" },
      { userId: other.id, type: "CASUAL", startDate: "2031-03-18", endDate: "2031-03-18", status: "APPROVED", daysCharged: 1 },
    ]);
    const unchanged = async () => {
      expect(await casualUsed(emp.id)).toBe(5);
      expect(await leavesOf(emp.id)).toEqual([{ start: "17", end: "21", status: "APPROVED", charged: 5 }]);
    };
    const added = await as(hr).post("/holidays", { name: "Local festival", date: ADDED, type: "FESTIVAL", isPaid: true });
    expect(added.status).toBe(201);
    expect(added.body).toMatchObject({ name: "Local festival", date: ADDED, approvedLeaveRequests: 1 });
    await unchanged();
    expect((await payroll(hr, emp.id)).paidLeaveDays).toBe(4);

    const deleted = await request(app).delete(`/api/holidays/${added.body.id}`).set(bearer(signToken(hr.id, 1)));
    expect(deleted.status).toBe(200);
    expect(deleted.body).toEqual({ approvedLeaveRequests: 1 });
    await unchanged();
    expect((await payroll(hr, emp.id)).paidLeaveDays).toBe(5);
  });
});
