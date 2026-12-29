// Which days a leave covers, which were charged and what goes back, when holidays or working days change after the
// approval, for old requests, and when two people change the same leave at once.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { db } from "@workspace/db";
import { agencySettingsTable, attendanceTable, auditLogsTable, leaveBalancesTable, leaveRequestsTable } from "@workspace/db/schema";
import { processAbsentForDate } from "../../artifacts/api-server/src/routes/attendance";
import { lockUserLeave, removeWorkedDayFromLeave } from "../../artifacts/api-server/src/services/leaveDays";
import type { SeededUser } from "../security/helpers";
import {
  addHoliday, approvedLeave, as, casualUsed, chargedDays, cleanUp, dayOf, leavesOf, openMonth, payroll, person, rootUser, setClock, TODAY, workedMonth,
} from "../fixtures/hr-clock";

let root: SeededUser;
let hr: SeededUser;
const march = (day: number) => `2031-03-${String(day).padStart(2, "0")}`;
const approved = (start: string, end: string, charged: number) => ({ start, end, status: "APPROVED", charged });

beforeAll(async () => {
  setClock(TODAY);
  root = await rootUser();
  hr = await person("HR", ["attendance", "leaves"]);
});
beforeEach(() => setClock(TODAY));
afterAll(cleanUp);

/** Casual leave approved while `holiday` was a holiday, which is deleted afterwards. Every other day of the month is worked. */
async function leaveWithDeletedHoliday(from: number, to: number, holiday: number) {
  const emp = await person();
  const days = Array.from({ length: to - from + 1 }, (_, i) => march(from + i));
  await workedMonth(emp.id, days);
  const remove = await addHoliday(hr, march(holiday));
  let id: string;
  try {
    id = await approvedLeave(emp, hr, "CASUAL", march(from), march(to));
  } finally {
    await remove();
  }
  expect(await casualUsed(emp.id)).toBe(days.length - 1);
  return { emp, id };
}
const correct = (emp: SeededUser, date: string, body: object = { checkIn: "09:00", checkOut: "17:30" }) =>
  as(hr).post("/attendance/corrections/direct", { userId: emp.id, date, reason: "Was here", ...body });
async function balanceMatches(emp: SeededUser, used: number) {
  expect(await casualUsed(emp.id)).toBe(used);
  expect(await chargedDays(emp.id)).toBe(used);
}

describe("a holiday deleted after the approval makes one more leave day, which nobody was charged for", () => {
  it("working the first day keeps the freed-up day as leave", async () => {
    const { emp } = await leaveWithDeletedHoliday(12, 13, 13);
    expect(await payroll(root, emp.id)).toMatchObject({ paidLeaveDays: 2, net: 21000 });
    const res = await as(emp).post("/attendance/check-in");
    expect(res.body.returnedLeave).toMatchObject({ daysReturned: 0 });
    expect(await leavesOf(emp.id)).toEqual([approved("13", "13", 1)]);
    await balanceMatches(emp, 1);
    expect(await payroll(root, emp.id)).toMatchObject({ absentDays: 0, net: 21000 });
  });

  it("working the middle day keeps the freed-up day before it", async () => {
    const { emp } = await leaveWithDeletedHoliday(11, 13, 11);
    await as(emp).post("/attendance/check-in");
    expect(await leavesOf(emp.id)).toEqual([approved("11", "11", 1), approved("13", "13", 1)]);
    await balanceMatches(emp, 2);
    expect(await payroll(root, emp.id)).toMatchObject({ absentDays: 0, net: 21000 });
  });

  it("cancelling later keeps the freed-up day that was already taken", async () => {
    const { emp, id } = await leaveWithDeletedHoliday(11, 13, 11);
    const res = await as(hr).post(`/leaves/${id}/cancel`);
    expect(res.body).toMatchObject({ status: "APPROVED", endDate: march(11), daysCharged: 1, days: 2, daysReturned: 1 });
    await balanceMatches(emp, 1);
    expect(await payroll(root, emp.id)).toMatchObject({ paidLeaveDays: 1, absentDays: 2, net: 19000 });
  });

  it("the freed-up day itself can be cancelled or cut off, and returns nothing", async () => {
    const cancel = await leaveWithDeletedHoliday(11, 12, 12);
    expect((await as(hr).get(`/leaves/${cancel.id}/unused`)).body).toEqual({ from: TODAY, days: 1, daysReturned: 0, whole: false, includesToday: true });
    expect((await as(hr).post(`/leaves/${cancel.id}/cancel`)).body).toMatchObject({ status: "APPROVED", endDate: march(11), daysReturned: 0 });
    await balanceMatches(cancel.emp, 1);

    const cut = await leaveWithDeletedHoliday(11, 13, 13);
    const res = await as(hr).post(`/leaves/${cut.id}/cut-short`, { lastDay: TODAY });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ endDate: TODAY, daysCharged: 2, daysReturned: 0 });
    await balanceMatches(cut.emp, 2);
  });

  it("is not refunded after the absent sweep wrote its row", async () => {
    const corrected = await leaveWithDeletedHoliday(10, 12, 11);
    const cancelled = await leaveWithDeletedHoliday(10, 12, 11);
    const taken = await leaveWithDeletedHoliday(11, 13, 11);
    await processAbsentForDate(march(11));
    for (const { emp } of [corrected, cancelled, taken]) expect((await dayOf(emp.id, march(11))).status).toBe("ON_LEAVE");

    expect((await correct(corrected.emp, march(11))).body.returnedLeave).toMatchObject({ daysReturned: 0 });
    expect(await leavesOf(corrected.emp.id)).toEqual([approved("10", "10", 1), approved("12", "12", 1)]);
    await balanceMatches(corrected.emp, 2);
    expect(await payroll(root, corrected.emp.id)).toMatchObject({ paidLeaveDays: 2, net: 21000 });

    expect((await as(hr).post(`/leaves/${taken.id}/cancel`)).body).toMatchObject({ endDate: march(11), daysCharged: 1, daysReturned: 1 });
    await balanceMatches(taken.emp, 1);

    setClock(march(11));
    expect((await as(hr).post(`/leaves/${cancelled.id}/cancel`)).body).toMatchObject({ endDate: march(10), daysCharged: 1, daysReturned: 1 });
    await balanceMatches(cancelled.emp, 1);
  });

  it("the same when a weekday becomes a working day in Settings", async () => {
    const [settings] = await db.select().from(agencySettingsTable).where(eq(agencySettingsTable.id, "default"));
    if (!settings) await db.insert(agencySettingsTable).values({ id: "default" });
    const emp = await person();
    setClock(march(14));
    await approvedLeave(emp, hr, "CASUAL", march(14), march(15));
    await db.update(agencySettingsTable).set({ workingDays: "1,2,3,4,5,6" }).where(eq(agencySettingsTable.id, "default"));
    try {
      expect((await as(emp).post("/attendance/check-in")).body.returnedLeave).toMatchObject({ daysReturned: 0 });
      expect(await leavesOf(emp.id)).toEqual([approved("15", "15", 1)]);
      await balanceMatches(emp, 1);
    } finally {
      await db.update(agencySettingsTable).set({ workingDays: settings?.workingDays ?? "1,2,3,4,5" }).where(eq(agencySettingsTable.id, "default"));
    }
  });
});

it("leave that has not started can be cancelled even when no day was charged", async () => {
  const emp = await person();
  const leave = await as(emp).post("/leaves", { type: "CASUAL", startDate: march(27), endDate: march(27) });
  const remove = await addHoliday(hr, march(27));
  try {
    expect((await as(hr).post(`/leaves/${leave.body.id}/approve`)).body.daysCharged).toBe(0);
    expect((await as(hr).get(`/leaves/${leave.body.id}/unused`)).body).toMatchObject({ days: 0, whole: true, includesToday: false });
    const res = await as(hr).post(`/leaves/${leave.body.id}/cancel`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "CANCELLED", daysReturned: 0 });
  } finally {
    await remove();
  }
  expect(await casualUsed(emp.id)).toBe(0);
  expect((await as(emp).post("/leaves", { type: "CASUAL", startDate: march(27), endDate: march(27) })).status).toBe(201);
});

describe("old approved leave without a day count and without attendance rows", () => {
  async function oldLeave() {
    const emp = await person();
    await workedMonth(emp.id, [12, 13, 14, 17].map(march));
    const [row] = await db.insert(leaveRequestsTable).values({ userId: emp.id, type: "CASUAL", startDate: march(12), endDate: march(17), status: "APPROVED" }).returning();
    await db.insert(leaveBalancesTable).values({ userId: emp.id, year: 2031, casualUsed: 4 });
    return { emp, id: row.id };
  }

  it("two worked days in a row each give one day back", async () => {
    const { emp } = await oldLeave();
    for (const [day, used] of [[12, 3], [13, 2]]) {
      setClock(march(day));
      expect((await as(emp).post("/attendance/check-in")).body.returnedLeave).toMatchObject({ daysReturned: 1 });
      await balanceMatches(emp, used);
    }
    expect(await leavesOf(emp.id)).toEqual([approved("14", "17", 2)]);
    expect(await payroll(root, emp.id)).toMatchObject({ paidLeaveDays: 2, absentDays: 0, net: 21000 });
  });

  it("can be cut short and then cancelled", async () => {
    const { emp, id } = await oldLeave();
    expect((await as(hr).post(`/leaves/${id}/cut-short`, { lastDay: march(14) })).body.daysReturned).toBe(1);
    const res = await as(hr).post(`/leaves/${id}/cancel`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "CANCELLED", daysReturned: 3 });
    await balanceMatches(emp, 0);
  });

  it("over the new year: never says days went back when no balance changed", async () => {
    const emp = await person();
    const [row] = await db.insert(leaveRequestsTable).values({ userId: emp.id, type: "CASUAL", startDate: "2031-12-31", endDate: "2032-01-06" }).returning();
    setClock("2031-12-31");
    expect((await as(hr).post(`/leaves/${row.id}/approve`)).status).toBe(200);
    expect((await as(emp).post("/attendance/check-in")).body.returnedLeave.daysReturned).toBe(1);
    setClock("2032-01-01");
    const before = await leavesOf(emp.id);
    const res = await as(hr).post(`/leaves/${row.id}/cancel`);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("LEAVE_BALANCE_MISSING");
    expect(await leavesOf(emp.id)).toEqual(before);
    expect(await casualUsed(emp.id)).toBe(4);
    // The question before the cancel refuses the same way, and the message names something a person can do.
    const unused = await as(hr).get(`/leaves/${row.id}/unused`);
    expect(unused.status).toBe(409);
    expect(unused.body.message).toContain("they can check in as usual");
  });

  /** Leave over the new year, charged to 2031 (5 days); 31 December was worked, so it now starts in 2032. */
  async function overNewYear() {
    const emp = await person();
    const [row] = await db.insert(leaveRequestsTable).values({ userId: emp.id, type: "CASUAL", startDate: "2031-12-31", endDate: "2032-01-06" }).returning();
    setClock("2031-12-31");
    await as(hr).post(`/leaves/${row.id}/approve`);
    await as(emp).post("/attendance/check-in");
    expect(await casualUsed(emp.id)).toBe(4);
    setClock("2032-01-02");
    return { emp, id: row.id };
  }
  const balances = async (userId: string) =>
    (await db.select().from(leaveBalancesTable).where(eq(leaveBalancesTable.userId, userId))).map((b) => [b.year, b.casualUsed]).sort();

  it("over the new year: check-in works without a balance for the new year, and says no day went back", async () => {
    const { emp } = await overNewYear();
    expect((await as(emp).get("/attendance/today")).body.leaveToday).toMatchObject({ returnsToBalance: false });
    const res = await as(emp).post("/attendance/check-in");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "PRESENT", returnedLeave: { daysReturned: 0 } });
    expect(await balances(emp.id)).toEqual([[2031, 4]]);
    const rows = await db.select().from(auditLogsTable).where(and(eq(auditLogsTable.targetUserId, emp.id), eq(auditLogsTable.action, "LEAVE_DAY_WORKED")));
    const row = rows.find((r) => JSON.parse(r.details!).worked === "2032-01-02")!;
    expect(row.reason).toContain("The day did not go back: the leave balance of 2032");
    expect(JSON.parse(row.details!)).toMatchObject({ daysReturned: 0, daysNotReturned: 1 });
  });

  it("over the new year: says 0 days when the new year's balance has no used days", async () => {
    const { emp, id } = await overNewYear();
    await db.insert(leaveBalancesTable).values({ userId: emp.id, year: 2032, casualUsed: 0 });
    expect((await as(emp).get("/attendance/today")).body.leaveToday).toMatchObject({ returnsToBalance: false });
    expect((await as(emp).post("/attendance/check-in")).body.returnedLeave).toMatchObject({ daysReturned: 0 });
    expect((await as(hr).get(`/leaves/${id}/unused`)).body).toMatchObject({ days: 2, daysReturned: 0, whole: true });
    const res = await as(hr).post(`/leaves/${id}/cancel`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "CANCELLED", days: 2, daysReturned: 0 });
    expect(await balances(emp.id)).toEqual([[2031, 4], [2032, 0]]);
  });
});

it("a cut short that was opened before the employee checked in asks to look again", async () => {
  for (const last of [13, 14]) {
    const emp = await person();
    const id = await approvedLeave(emp, hr, "CASUAL", march(11), march(last));
    expect((await as(hr).get(`/leaves/${id}/unused?lastDay=${TODAY}`)).status).toBe(200);
    await as(emp).post("/attendance/check-in");
    const before = await leavesOf(emp.id);
    const res = await as(hr).post(`/leaves/${id}/cut-short`, { lastDay: TODAY });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("LEAVE_CHANGED");
    expect(res.body.message).toContain(`now runs from ${march(13)} to ${march(last)}`);
    expect(await leavesOf(emp.id)).toEqual(before);
    // What the message says to do works.
    expect((await as(hr).post(`/leaves/${id}/cancel`)).body).toMatchObject({ status: "CANCELLED", daysReturned: last - 12 });
    await balanceMatches(emp, 1);
  }
});

it("a cut short that was opened before another approver left only one day says so", async () => {
  const emp = await person();
  const id = await approvedLeave(emp, hr, "CASUAL", TODAY, march(14));
  expect((await as(hr).post(`/leaves/${id}/cut-short`, { lastDay: TODAY })).status).toBe(200);
  const before = await leavesOf(emp.id);
  for (const res of [
    await as(root).get(`/leaves/${id}/unused?lastDay=${march(13)}`),
    await as(root).post(`/leaves/${id}/cut-short`, { lastDay: march(13) }),
  ]) {
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("LEAVE_CHANGED");
    expect(res.body.message).toContain(`only on ${TODAY}, so it cannot be cut short. Nothing was changed.`);
  }
  expect(await leavesOf(emp.id)).toEqual(before);
  await balanceMatches(emp, 1);
  // What the message says to do works.
  expect((await as(root).post(`/leaves/${id}/cancel`)).body).toMatchObject({ status: "CANCELLED", daysReturned: 1 });
  await balanceMatches(emp, 0);
});

it("the cancel question does not count today as an absence when today became a holiday", async () => {
  const emp = await person();
  const id = await approvedLeave(emp, hr, "CASUAL", TODAY, march(13));
  const includesToday = async () => (await as(hr).get(`/leaves/${id}/unused`)).body.includesToday;
  expect(await includesToday()).toBe(true);
  const remove = await addHoliday(hr, TODAY);
  try {
    expect(await includesToday()).toBe(false);
  } finally {
    await remove();
  }
  expect(await includesToday()).toBe(true);
});

it("a cancel that was opened before the employee checked in still ends the days that are left", async () => {
  const emp = await person();
  const id = await approvedLeave(emp, hr, "CASUAL", march(11), march(14));
  expect((await as(hr).get(`/leaves/${id}/unused`)).body).toMatchObject({ days: 3, daysReturned: 3, includesToday: true });
  expect((await as(hr).get(`/leaves/${id}/unused?lastDay=${TODAY}`)).body).toMatchObject({ days: 2, daysReturned: 2, includesToday: false });
  await as(emp).post("/attendance/check-in");
  const res = await as(hr).post(`/leaves/${id}/cancel`);
  expect(res.status).toBe(200);
  expect(res.body).toMatchObject({ status: "CANCELLED", daysReturned: 2 });
  expect((await leavesOf(emp.id)).filter((l) => l.status === "APPROVED")).toEqual([approved("11", "11", 1)]);
  await balanceMatches(emp, 1);
});

it("the audit row of a worked leave day names the employee as the one who did it", async () => {
  const emp = await person();
  await approvedLeave(emp, hr, "CASUAL", TODAY, TODAY);
  await as(emp).post("/attendance/check-in");
  const [row] = await db.select().from(auditLogsTable).where(eq(auditLogsTable.targetUserId, emp.id));
  expect(row).toMatchObject({ action: "LEAVE_DAY_WORKED", adminUserName: "HR EMPLOYEE", targetUserName: "HR EMPLOYEE", reason: "Checked in or corrected on a day of approved leave" });
});

it("a late arrival on paid leave costs half a day and returns the leave day", async () => {
  const emp = await person();
  await workedMonth(emp.id, [TODAY]);
  await approvedLeave(emp, hr, "CASUAL", TODAY, TODAY);
  setClock(TODAY, "13:00");
  await as(emp).post("/attendance/check-in");
  expect(await payroll(root, emp.id)).toMatchObject({ halfDays: 1, paidLeaveDays: 0, lopDays: 0.5, net: 20500 });
  await balanceMatches(emp, 0);
});

it("sick and earned leave go back to their own balance", async () => {
  const emp = await person();
  const sick = await approvedLeave(emp, hr, "SICK", march(20), march(21));
  const earned = await approvedLeave(emp, hr, "EARNED", march(24), march(26));
  const used = async () => {
    const [b] = await db.select().from(leaveBalancesTable).where(and(eq(leaveBalancesTable.userId, emp.id), eq(leaveBalancesTable.year, 2031)));
    return [b.casualUsed, b.sickUsed, b.earnedUsed];
  };
  expect(await used()).toEqual([0, 2, 3]);
  expect((await as(hr).post(`/leaves/${sick}/cancel`)).body.daysReturned).toBe(2);
  expect(await used()).toEqual([0, 0, 3]);
  expect((await as(hr).post(`/leaves/${earned}/cut-short`, { lastDay: march(24) })).body.daysReturned).toBe(2);
  expect(await used()).toEqual([0, 0, 1]);
});

it("a day worked while the request was pending can be taken out of the approved range", async () => {
  const emp = await person();
  setClock(march(12));
  const leave = await as(emp).post("/leaves", { type: "CASUAL", startDate: march(11), endDate: march(13) });
  await as(emp).post("/attendance/check-in");
  await as(hr).post(`/leaves/${leave.body.id}/approve`);
  await balanceMatches(emp, 2);
  const take = (date: string) => db.transaction(async (tx) => {
    const executor = tx as unknown as typeof db;
    await lockUserLeave(executor, emp.id);
    return removeWorkedDayFromLeave(executor, emp.id, date, hr.id);
  });
  expect(await take(march(11))).toBeNull();
  expect(await take(march(12))).toMatchObject({ daysReturned: 0 });
  expect(await leavesOf(emp.id)).toEqual([approved("11", "11", 1), approved("13", "13", 1)]);
  await balanceMatches(emp, 2);
});

describe("two changes at the same moment", () => {
  /** The balance, the requests and the ON_LEAVE rows agree. */
  async function consistent(emp: SeededUser) {
    const used = await casualUsed(emp.id);
    expect(await chargedDays(emp.id)).toBe(used);
    const rows = await db.select().from(attendanceTable).where(and(eq(attendanceTable.userId, emp.id), eq(attendanceTable.status, "ON_LEAVE")));
    expect(rows).toHaveLength(used);
    return used;
  }
  const running = async () => {
    const emp = await person();
    return { emp, id: await approvedLeave(emp, hr, "CASUAL", march(11), march(14)) };
  };

  it("cancel and cancel", async () => {
    const { emp, id } = await running();
    const results = await Promise.all([as(hr).post(`/leaves/${id}/cancel`), as(root).post(`/leaves/${id}/cancel`)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await consistent(emp)).toBe(1);
  });

  it("cancel and cut short", async () => {
    const { emp, id } = await running();
    const results = await Promise.all([as(hr).post(`/leaves/${id}/cancel`), as(root).post(`/leaves/${id}/cut-short`, { lastDay: TODAY })]);
    expect(results[0].status).toBe(200);
    expect(await consistent(emp)).toBe(1);
  });

  it("cancel and check-in", async () => {
    const { emp, id } = await running();
    const results = await Promise.all([as(hr).post(`/leaves/${id}/cancel`), as(emp).post("/attendance/check-in")]);
    expect(results.map((r) => r.status)).toEqual([200, 200]);
    expect(await consistent(emp)).toBe(1);
  });

  it("approve and withdraw", async () => {
    const emp = await person();
    const leave = await as(emp).post("/leaves", { type: "CASUAL", startDate: march(20), endDate: march(21) });
    const results = await Promise.all([as(hr).post(`/leaves/${leave.body.id}/approve`), as(emp).post(`/leaves/${leave.body.id}/withdraw`)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await consistent(emp)).toBe(results[0].status === 200 ? 2 : 0);
  });

  it("approving a correction and a check-in", async () => {
    const { emp } = await running();
    const asked = await as(emp).post("/attendance/corrections", { date: TODAY, checkIn: "09:00", reason: "Forgot" });
    expect(asked.status).toBe(201);
    await Promise.all([as(hr).post(`/attendance/corrections/${asked.body.id}/approve`), as(emp).post("/attendance/check-in")]);
    expect((await dayOf(emp.id, TODAY)).status).toBe("PRESENT");
    expect(await consistent(emp)).toBe(3);
  });
});

it("a finalized month keeps its payslip while the rest of the leave still changes", async () => {
  const emp = await person();
  setClock(march(26));
  const id = await approvedLeave(emp, hr, "CASUAL", march(27), "2031-04-04");
  expect(await casualUsed(emp.id)).toBe(7);
  await workedMonth(emp.id, [27, 28, 31].map(march));
  setClock("2031-04-01");
  expect((await as(root).post("/payroll/runs/2031-03/finalize")).status).toBe(200);
  try {
    const slip = async () => (await as(root).get(`/payroll/${emp.id}/payslip?month=2031-03`)).body;
    const before = await slip();
    expect(before.finalized).toBe(true);

    expect((await as(emp).post("/attendance/check-in")).body.returnedLeave.daysReturned).toBe(1);
    expect(await leavesOf(emp.id)).toEqual([approved("02", "04", 3), approved("27", "31", 3)]);
    expect((await as(hr).post(`/leaves/${id}/cancel`)).body).toMatchObject({ status: "CANCELLED", daysReturned: 3 });
    const [past] = await db.select().from(leaveRequestsTable).where(and(eq(leaveRequestsTable.userId, emp.id), eq(leaveRequestsTable.status, "APPROVED")));
    expect((await as(hr).post(`/leaves/${past.id}/cancel`)).status).toBe(409);
    expect((await correct(emp, march(27))).body.code).toBe("PAYROLL_FINALIZED");
    expect(await slip()).toEqual(before);
    await balanceMatches(emp, 3);
  } finally {
    await openMonth("2031-03"); // the payslips go with the run
  }
});
