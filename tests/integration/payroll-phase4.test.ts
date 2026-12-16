import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { and, eq, inArray, like, sql } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  attendanceTable,
  auditLogsTable,
  employeesTable,
  holidaysTable,
  leaveBalancesTable,
  leaveRequestsTable,
  payrollRunsTable,
  payslipsTable,
  usersTable,
} from "@workspace/db/schema";
import app from "../../artifacts/api-server/src/app";
import { bearer, createRoot, createUser, type SeededUser } from "../security/helpers";
import { convertColumnToNumeric, ensurePayrollSchema } from "../../artifacts/api-server/src/lib/payroll-bootstrap";

// March 2025: Mar 1 is a Saturday. With the default Mon-Fri week there are 21 working days.
const PAY_MONTH = "2025-03";
const WORKING_DATES_MARCH_2025 = [
  "2025-03-03", "2025-03-04", "2025-03-05", "2025-03-06", "2025-03-07",
  "2025-03-10", "2025-03-11", "2025-03-12", "2025-03-13", "2025-03-14",
  "2025-03-17", "2025-03-18", "2025-03-19", "2025-03-20", "2025-03-21",
  "2025-03-24", "2025-03-25", "2025-03-26", "2025-03-27", "2025-03-28",
  "2025-03-31",
];

const createdUserIds: string[] = [];
const createdHolidayIds: string[] = [];

async function seedEmployee(opts: { systemRole?: string; salary?: number; name?: string; modules?: string[] } = {}): Promise<SeededUser> {
  const u = await createUser({
    systemRole: opts.systemRole ?? "EMPLOYEE",
    role: opts.systemRole ?? "EMPLOYEE",
    name: opts.name ?? "Payroll Test Employee",
    allowedModules: opts.modules ?? [],
  });
  createdUserIds.push(u.id);
  await db
    .update(usersTable)
    .set({ createdAt: new Date("2024-01-01T00:00:00Z"), monthlySalary: opts.salary ?? 0 })
    .where(eq(usersTable.id, u.id));
  return u;
}

async function seedRoot(): Promise<SeededUser> {
  const u = await createRoot();
  createdUserIds.push(u.id);
  return u;
}

async function markAttendance(userId: string, date: string, status = "PRESENT", extra: Record<string, unknown> = {}) {
  await db.insert(attendanceTable).values({ userId, date, status, checkInAt: new Date(`${date}T04:00:00Z`), ...extra } as any);
}

afterAll(async () => {
  if (createdUserIds.length > 0) {
    await db.delete(payslipsTable).where(inArray(payslipsTable.userId, createdUserIds)).catch(() => {});
    await db.delete(usersTable).where(inArray(usersTable.id, createdUserIds)).catch(() => {});
  }
  await db.delete(payrollRunsTable).where(sql`1=1`).catch(() => {});
  for (const id of createdHolidayIds) await db.delete(holidaysTable).where(eq(holidaysTable.id, id)).catch(() => {});
});

describe("payroll runs: finalize, snapshot, reopen", () => {
  let root: SeededUser;
  let admin: SeededUser;
  let outsider: SeededUser;
  let emp: SeededUser;

  beforeAll(async () => {
    root = await seedRoot();
    admin = await seedEmployee({ systemRole: "ADMIN", name: "Payroll Admin", modules: ["attendance", "leaves"] });
    outsider = await seedEmployee({ systemRole: "EMPLOYEE", name: "Plain Employee" });
    emp = await seedEmployee({ salary: 42000, name: "Snapshot Employee" });

    // 21 working days, 42000 salary -> 2000/day, 250/hour. One day with no row (absent), one half day,
    // one approved-overtime day (2h -> 2 x 250 x 1.5 = 750).
    const [absent, half, ot] = [WORKING_DATES_MARCH_2025[0], WORKING_DATES_MARCH_2025[1], WORKING_DATES_MARCH_2025[2]];
    for (const d of WORKING_DATES_MARCH_2025) {
      if (d === absent) continue;
      if (d === half) await markAttendance(emp.id, d, "HALF_DAY");
      else if (d === ot) await markAttendance(emp.id, d, "PRESENT", { overtimeMin: 120, overtimeStatus: "APPROVED" });
      else await markAttendance(emp.id, d);
    }
  });

  it("rejects an invalid month", async () => {
    for (const month of ["2026-13", "abc", "2026-3", "2026-03-01"]) {
      const res = await request(app).get("/api/payroll/summary").query({ month }).set(bearer(root.token));
      expect(res.status, month).toBe(400);
    }
    const res = await request(app).post("/api/payroll/runs/2026-99/finalize").set(bearer(root.token));
    expect(res.status).toBe(400);
  });

  it("computes the live row with the approved rules", async () => {
    const res = await request(app).get("/api/payroll/summary").query({ month: PAY_MONTH }).set(bearer(admin.token));
    expect(res.status).toBe(200);
    expect(res.body.finalized).toBe(false);
    const row = res.body.employees.find((e: any) => e.userId === emp.id);
    expect(row).toMatchObject({
      workingDays: 21,
      presentDays: 19,
      halfDays: 1,
      absentDays: 1,
      paidLeaveDays: 0,
      unpaidLeaveDays: 0,
      lopDays: 1.5,
      lopAmount: 3000,
      overtimeHours: 2,
      overtimePay: 750,
      gross: 42750,
      net: 39750,
    });
  });

  it("only payroll managers can finalize; the month must have ended", async () => {
    const asEmployee = await request(app).post(`/api/payroll/runs/${PAY_MONTH}/finalize`).set(bearer(outsider.token));
    expect(asEmployee.status).toBe(403);
    const future = await request(app).post("/api/payroll/runs/2999-01/finalize").set(bearer(admin.token));
    expect(future.status).toBe(400);
  });

  it("finalize saves a snapshot that does not change when salary, holidays or attendance change", async () => {
    const fin = await request(app).post(`/api/payroll/runs/${PAY_MONTH}/finalize`).set(bearer(admin.token));
    expect(fin.status).toBe(200);
    expect(fin.body).toMatchObject({ month: PAY_MONTH, status: "FINALIZED", finalized: true, finalizedBy: admin.id });

    // Everything that feeds payroll changes afterwards.
    await db.update(usersTable).set({ monthlySalary: 84000 }).where(eq(usersTable.id, emp.id));
    const [h] = await db.insert(holidaysTable).values({ name: "Late holiday", date: "2025-03-12", type: "COMPANY" }).returning();
    createdHolidayIds.push(h.id);
    await db.delete(attendanceTable).where(and(eq(attendanceTable.userId, emp.id), eq(attendanceTable.date, "2025-03-20")));

    const summary = await request(app).get("/api/payroll/summary").query({ month: PAY_MONTH }).set(bearer(admin.token));
    expect(summary.status).toBe(200);
    expect(summary.body.finalized).toBe(true);
    const row = summary.body.employees.find((e: any) => e.userId === emp.id);
    expect(row).toMatchObject({ monthlySalary: 42000, workingDays: 21, absentDays: 1, lopAmount: 3000, overtimePay: 750, net: 39750, finalized: true });

    const slip = await request(app).get(`/api/payroll/${emp.id}/payslip`).query({ month: PAY_MONTH }).set(bearer(emp.token));
    expect(slip.status).toBe(200);
    expect(slip.body.finalized).toBe(true);
    expect(slip.body.payslip.net).toBe(39750);

    const html = await request(app).get(`/api/payroll/${emp.id}/payslip-pdf`).query({ month: PAY_MONTH }).set(bearer(emp.token));
    expect(html.status).toBe(200);
    expect(html.text).toContain("39,750.00");

    const [stored] = await db.select().from(payslipsTable).where(eq(payslipsTable.userId, emp.id));
    expect(stored.net).toBe(39750);
    expect(stored.detail).toHaveProperty("absentDates");
  });

  it("the run list reports the finalized month", async () => {
    const res = await request(app).get("/api/payroll/runs").query({ month: PAY_MONTH }).set(bearer(admin.token));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ month: PAY_MONTH, status: "FINALIZED", finalized: true });
    const none = await request(app).get("/api/payroll/runs").query({ month: "2025-02" }).set(bearer(admin.token));
    expect(none.body).toMatchObject({ status: "NONE", finalized: false });
    const asEmployee = await request(app).get("/api/payroll/runs").query({ month: PAY_MONTH }).set(bearer(outsider.token));
    expect(asEmployee.status).toBe(403);
  });

  it("cannot finalize an already finalized month", async () => {
    const again = await request(app).post(`/api/payroll/runs/${PAY_MONTH}/finalize`).set(bearer(admin.token));
    expect(again.status).toBe(409);
  });

  it("overtime of a finalized month cannot be changed without a reopen", async () => {
    const [row] = await db.select().from(attendanceTable).where(and(eq(attendanceTable.userId, emp.id), eq(attendanceTable.date, "2025-03-05")));
    await db.update(attendanceTable).set({ overtimeMin: 60, overtimeStatus: "PENDING" }).where(eq(attendanceTable.id, row.id));
    const res = await request(app).post(`/api/attendance/overtime/${row.id}/approve`).set(bearer(root.token)).send({});
    expect(res.status).toBe(409);
  });

  it("reopen is root only", async () => {
    const asAdmin = await request(app).post(`/api/payroll/runs/${PAY_MONTH}/reopen`).set(bearer(admin.token)).send({ reason: "nope" });
    expect(asAdmin.status).toBe(403);
    const asEmployee = await request(app).post(`/api/payroll/runs/${PAY_MONTH}/reopen`).set(bearer(outsider.token));
    expect(asEmployee.status).toBe(403);
    const [stillFinal] = await db.select().from(payrollRunsTable).where(eq(payrollRunsTable.month, PAY_MONTH));
    expect(stillFinal.status).toBe("FINALIZED");
  });

  it("a root reopen turns the month back into a live draft, is audit-logged, and re-finalizing takes the new numbers", async () => {
    const reopen = await request(app).post(`/api/payroll/runs/${PAY_MONTH}/reopen`).set(bearer(root.token)).send({ reason: "Salary correction" });
    expect(reopen.status).toBe(200);
    expect(reopen.body).toMatchObject({ status: "DRAFT", finalized: false, reopenedBy: root.id });

    const [audit] = await db.select().from(auditLogsTable).where(and(eq(auditLogsTable.adminUserId, root.id), eq(auditLogsTable.action, "PAYROLL_REOPENED")));
    expect(audit).toBeTruthy();
    expect(audit.reason).toBe("Salary correction");

    const live = await request(app).get("/api/payroll/summary").query({ month: PAY_MONTH }).set(bearer(admin.token));
    expect(live.body.finalized).toBe(false);
    const row = live.body.employees.find((e: any) => e.userId === emp.id);
    expect(row.monthlySalary).toBe(84000); // live data again

    const reopenAgain = await request(app).post(`/api/payroll/runs/${PAY_MONTH}/reopen`).set(bearer(root.token));
    expect(reopenAgain.status).toBe(409);

    const refinal = await request(app).post(`/api/payroll/runs/${PAY_MONTH}/finalize`).set(bearer(admin.token));
    expect(refinal.status).toBe(200);
    const [stored] = await db.select().from(payslipsTable).where(eq(payslipsTable.userId, emp.id));
    expect(stored.monthlySalary).toBe(84000);
    const slips = await db.select().from(payslipsTable).where(eq(payslipsTable.userId, emp.id));
    expect(slips).toHaveLength(1); // replaced, not duplicated
  });
});

describe("salary, bank, PAN and IFSC visibility (5.1-17)", () => {
  let admin: SeededUser;
  let manager: SeededUser;
  let alice: SeededUser;
  let bob: SeededUser;

  beforeAll(async () => {
    admin = await seedEmployee({ systemRole: "ADMIN", name: "Visibility Admin", modules: ["team"] });
    manager = await seedEmployee({ systemRole: "PROJECT_MANAGER", name: "Visibility PM", modules: ["team"] });
    alice = await seedEmployee({ salary: 50000, name: "Alice Pay", modules: ["team"] });
    bob = await seedEmployee({ salary: 60000, name: "Bob Pay", modules: ["team"] });
    for (const [u, code] of [[alice, "A"], [bob, "B"], [manager, "M"], [admin, "D"]] as const) {
      await db.insert(employeesTable).values({ userId: u.id, employeeCode: `VIS-${code}-${u.id.slice(0, 6)}`, emergencyContact: "999-000" });
    }
    await db.update(usersTable).set({ bankAccountNo: "123456789012", bankIfsc: "HDFC0001234", panNumber: "ABCDE1234F" }).where(eq(usersTable.id, bob.id));
    await db.update(usersTable).set({ bankAccountNo: "555566667777", bankIfsc: "ICIC0004321", panNumber: "ZYXWV9876Q" }).where(eq(usersTable.id, alice.id));
  });

  const byUser = (rows: any[], id: string) => rows.find((r) => r.userId === id);

  it("GET /employees hides salary and emergency contact except for payroll managers and the employee themself", async () => {
    const asAlice = await request(app).get("/api/employees").set(bearer(alice.token));
    expect(asAlice.status).toBe(200);
    expect(byUser(asAlice.body, alice.id)).toMatchObject({ salary: 50000, emergencyContact: "999-000" });
    expect(byUser(asAlice.body, bob.id)).toMatchObject({ salary: null, emergencyContact: null });

    // A project manager holds users.view and manager-class access, but is not a payroll manager.
    const asPm = await request(app).get("/api/employees").set(bearer(manager.token));
    expect(byUser(asPm.body, bob.id)).toMatchObject({ salary: null, emergencyContact: null });

    const asAdmin = await request(app).get("/api/employees").set(bearer(admin.token));
    expect(byUser(asAdmin.body, bob.id)).toMatchObject({ salary: 60000, emergencyContact: "999-000" });

    const one = await request(app).get(`/api/employees/${bob.id}`).set(bearer(alice.token));
    expect(one.status).toBe(200);
    expect(one.body.salary).toBeNull();
  });

  it("payroll summary shows others' rows only to payroll managers, and always masks the bank account", async () => {
    const asPm = await request(app).get("/api/payroll/summary").query({ month: "2025-02" }).set(bearer(manager.token));
    expect(asPm.status).toBe(200);
    expect(asPm.body.employees.every((e: any) => e.userId === manager.id)).toBe(true);

    const asAlice = await request(app).get("/api/payroll/summary").query({ month: "2025-02" }).set(bearer(alice.token));
    expect(asAlice.body.employees).toHaveLength(1);
    expect(asAlice.body.employees[0]).toMatchObject({ userId: alice.id, bankAccountNo: "••••7777", bankIfsc: "ICIC0004321", panNumber: "ZYXWV9876Q" });

    const asAdmin = await request(app).get("/api/payroll/summary").query({ month: "2025-02" }).set(bearer(admin.token));
    const bobRow = byUser(asAdmin.body.employees, bob.id);
    expect(bobRow).toMatchObject({ bankAccountNo: "••••9012", bankIfsc: "HDFC0001234", panNumber: "ABCDE1234F" });
    expect(JSON.stringify(asAdmin.body)).not.toContain("123456789012");
  });

  it("payslips are readable only by the employee and payroll managers", async () => {
    const other = await request(app).get(`/api/payroll/${bob.id}/payslip`).query({ month: "2025-02" }).set(bearer(alice.token));
    expect(other.status).toBe(403);
    const otherPdf = await request(app).get(`/api/payroll/${bob.id}/payslip-pdf`).query({ month: "2025-02" }).set(bearer(manager.token));
    expect(otherPdf.status).toBe(403);
    const own = await request(app).get(`/api/payroll/${bob.id}/payslip`).query({ month: "2025-02" }).set(bearer(bob.token));
    expect(own.status).toBe(200);
    const asAdmin = await request(app).get(`/api/payroll/${bob.id}/payslip-pdf`).query({ month: "2025-02" }).set(bearer(admin.token));
    expect(asAdmin.status).toBe(200);
    expect(asAdmin.text).not.toContain("123456789012");
    const badMonth = await request(app).get(`/api/payroll/${bob.id}/payslip-pdf`).query({ month: "2025-14" }).set(bearer(admin.token));
    expect(badMonth.status).toBe(400);
  });
});

describe("overtime approval (BG-08)", () => {
  let root: SeededUser;
  let manager: SeededUser;
  let worker: SeededUser;

  beforeAll(async () => {
    root = await seedRoot();
    manager = await seedEmployee({ systemRole: "MANAGER", name: "OT Manager", modules: ["attendance", "leaves"] });
    worker = await seedEmployee({ salary: 30000, name: "OT Worker" });
  });

  async function otRow(userId: string, date: string, overtimeMin = 90) {
    const [row] = await db
      .insert(attendanceTable)
      .values({ userId, date, status: "PRESENT", checkInAt: new Date(`${date}T04:00:00Z`), checkOutAt: new Date(`${date}T14:00:00Z`), overtimeMin, overtimeStatus: "PENDING" } as any)
      .returning();
    return row;
  }

  it("lists requests by status and month; employees see only their own", async () => {
    const row = await otRow(worker.id, "2025-06-10");
    const list = await request(app).get("/api/attendance/overtime").query({ status: "PENDING", month: "2025-06" }).set(bearer(manager.token));
    expect(list.status).toBe(200);
    expect(list.body.some((r: any) => r.id === row.id && r.status === "PENDING" && r.overtimeMin === 90)).toBe(true);

    const own = await request(app).get("/api/attendance/overtime").query({ status: "PENDING" }).set(bearer(worker.token));
    expect(own.body.every((r: any) => r.userId === worker.id)).toBe(true);
    const bad = await request(app).get("/api/attendance/overtime").query({ status: "MAYBE" }).set(bearer(manager.token));
    expect(bad.status).toBe(400);
    const badMonth = await request(app).get("/api/attendance/overtime").query({ month: "2025-6" }).set(bearer(manager.token));
    expect(badMonth.status).toBe(400);
  });

  it("a manager approves; the approver and time are recorded; it cannot be decided twice", async () => {
    const row = await otRow(worker.id, "2025-06-11");
    const res = await request(app).post(`/api/attendance/overtime/${row.id}/approve`).set(bearer(manager.token)).send({});
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "APPROVED", approvedMin: 90, approvedBy: manager.id });
    expect(res.body.approvedAt).toBeTruthy();
    const again = await request(app).post(`/api/attendance/overtime/${row.id}/approve`).set(bearer(manager.token)).send({});
    expect(again.status).toBe(409);
    const rejectAfter = await request(app).post(`/api/attendance/overtime/${row.id}/reject`).set(bearer(manager.token)).send({});
    expect(rejectAfter.status).toBe(409);
  });

  it("a manager can approve fewer minutes than claimed, but not more", async () => {
    const row = await otRow(worker.id, "2025-06-12", 120);
    const tooMany = await request(app).post(`/api/attendance/overtime/${row.id}/approve`).set(bearer(manager.token)).send({ approvedMinutes: 500 });
    expect(tooMany.status).toBe(400);
    const ok = await request(app).post(`/api/attendance/overtime/${row.id}/approve`).set(bearer(manager.token)).send({ approvedMinutes: 45 });
    expect(ok.body.approvedMin).toBe(45);
  });

  it("reject stores the reviewer and the reason, and rejected overtime is not paid", async () => {
    const row = await otRow(worker.id, "2025-06-13");
    const res = await request(app).post(`/api/attendance/overtime/${row.id}/reject`).set(bearer(root.token)).send({ reason: "Not pre-approved" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "REJECTED", reviewNote: "Not pre-approved", approvedBy: root.id });
    const list = await request(app).get("/api/attendance/overtime").query({ status: "REJECTED", month: "2025-06" }).set(bearer(root.token));
    expect(list.body.some((r: any) => r.id === row.id)).toBe(true);
  });

  it("approved overtime reaches payroll; pending and rejected do not", async () => {
    const live = await request(app).get("/api/payroll/summary").query({ month: "2025-06" }).set(bearer(root.token));
    const row = live.body.employees.find((e: any) => e.userId === worker.id);
    // 30000 salary, June 2025 has 21 working days -> hourly 30000/(21*8). Only the 11th (90 min) and the
    // 12th (45 min) are approved: 135 min = 2.25 h, paid at 1.5x.
    expect(row.overtimeHours).toBe(2.25);
    const hourly = 30000 / (21 * 8);
    expect(row.overtimePay).toBeCloseTo(Math.round(2.25 * hourly * 1.5 * 100) / 100, 2);
  });

  it("nobody can approve or reject their own overtime", async () => {
    const own = await otRow(manager.id, "2025-06-16");
    const approve = await request(app).post(`/api/attendance/overtime/${own.id}/approve`).set(bearer(manager.token)).send({});
    expect(approve.status).toBe(403);
    const reject = await request(app).post(`/api/attendance/overtime/${own.id}/reject`).set(bearer(manager.token)).send({});
    expect(reject.status).toBe(403);
    const [row] = await db.select().from(attendanceTable).where(eq(attendanceTable.id, own.id));
    expect(row.overtimeStatus).toBe("PENDING");
  });

  it("employees without attendance.manage cannot approve", async () => {
    const row = await otRow(worker.id, "2025-06-17");
    const res = await request(app).post(`/api/attendance/overtime/${row.id}/approve`).set(bearer(worker.token)).send({});
    expect(res.status).toBe(403);
    const bad = await request(app).post("/api/attendance/overtime/not-a-uuid/approve").set(bearer(manager.token)).send({});
    expect(bad.status).toBe(400);
    const missing = await request(app).post("/api/attendance/overtime/00000000-0000-4000-8000-000000000000/approve").set(bearer(manager.token)).send({});
    expect(missing.status).toBe(404);
  });

  it("check-out records overtime as PENDING, and a manual session merges instead of double counting", async () => {
    const emp = await seedEmployee({ name: "Clock Employee" });
    const checkIn = await request(app).post("/api/attendance/check-in").set(bearer(emp.token)).send({});
    expect(checkIn.status).toBe(200);
    const checkOut = await request(app).post("/api/attendance/check-out").set(bearer(emp.token)).send();
    expect(checkOut.status).toBe(200);
    expect(checkOut.body.overtimeMin).toBeGreaterThanOrEqual(0);
    if (checkOut.body.overtimeMin > 0) expect(checkOut.body.overtimeStatus).toBe("PENDING");

    const start = await request(app).post("/api/attendance/overtime-check-in").set(bearer(emp.token)).send();
    expect(start.status).toBe(200);
    const end = await request(app).post("/api/attendance/overtime-check-out").set(bearer(emp.token)).send();
    expect(end.status).toBe(200);
    const [row] = await db.select().from(attendanceTable).where(eq(attendanceTable.userId, emp.id));
    // The auto window and the manual session are one union: never more than the whole span since the standard end.
    expect(row.overtimeMin).toBeGreaterThanOrEqual(checkOut.body.overtimeMin);
    expect(row.overtimeStatus === "PENDING" || row.overtimeMin === 0).toBe(true);
    expect(row.overtimeApprovedBy).toBeNull();
  });
});

describe("leave rules (5.2-4, B-27, BG-11)", () => {
  let manager: SeededUser;
  let emp: SeededUser;

  const apply = (token: string, body: Record<string, unknown>) =>
    request(app).post("/api/leaves").set(bearer(token)).send(body);

  beforeAll(async () => {
    manager = await seedEmployee({ systemRole: "MANAGER", name: "Leave Manager", modules: ["attendance", "leaves"] });
    emp = await seedEmployee({ name: "Leave Employee" });
  });

  it("rejects bad ranges: end before start, impossible dates, year 9999, too long, across years", async () => {
    expect((await apply(emp.token, { type: "CASUAL", startDate: "2027-03-05", endDate: "2027-03-01" })).status).toBe(400);
    expect((await apply(emp.token, { type: "CASUAL", startDate: "2027-02-30", endDate: "2027-03-01" })).status).toBe(400);
    expect((await apply(emp.token, { type: "CASUAL", startDate: "2027-03-01", endDate: "9999-12-31" })).status).toBe(400);
    expect((await apply(emp.token, { type: "UNPAID", startDate: "2027-01-04", endDate: "2027-12-20" })).status).toBe(400);
    expect((await apply(emp.token, { type: "UNPAID", startDate: "2027-12-20", endDate: "2028-01-05" })).status).toBe(400);
    expect((await apply(emp.token, { type: "UNPAID", startDate: "2027-03-01", endDate: "2027-05-15" })).status).toBe(400); // 76 days
    expect((await apply(emp.token, { type: "BOGUS", startDate: "2027-03-01", endDate: "2027-03-02" })).status).toBe(400);
  });

  it("rejects a range with no working days (weekend only)", async () => {
    const res = await apply(emp.token, { type: "CASUAL", startDate: "2027-03-06", endDate: "2027-03-07" });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("NO_WORKING_DAYS");
  });

  it("accepts a valid request and refuses an overlapping one", async () => {
    const ok = await apply(emp.token, { type: "CASUAL", startDate: "2027-03-01", endDate: "2027-03-02", reason: "Family event" });
    expect(ok.status).toBe(201);
    const overlap = await apply(emp.token, { type: "SICK", startDate: "2027-03-02", endDate: "2027-03-03" });
    expect(overlap.status).toBe(409);
    expect(overlap.body.code).toBe("LEAVE_OVERLAP");
    const inside = await apply(emp.token, { type: "UNPAID", startDate: "2027-02-26", endDate: "2027-03-01" });
    expect(inside.status).toBe(409);
    const adjacent = await apply(emp.token, { type: "CASUAL", startDate: "2027-03-03", endDate: "2027-03-03" });
    expect(adjacent.status).toBe(201);
  });

  it("a rejected request does not block the same dates again", async () => {
    const first = await apply(emp.token, { type: "CASUAL", startDate: "2027-08-02", endDate: "2027-08-02" });
    expect(first.status).toBe(201);
    const rej = await request(app).post(`/api/leaves/${first.body.id}/reject`).set(bearer(manager.token)).send({ reason: "Release week" });
    expect(rej.status).toBe(200);
    expect(rej.body).toMatchObject({ status: "REJECTED", rejectReason: "Release week" });
    const [stored] = await db.select().from(leaveRequestsTable).where(eq(leaveRequestsTable.id, first.body.id));
    expect(stored.rejectReason).toBe("Release week");
    expect(stored.reviewedAt).not.toBeNull();
    const retry = await apply(emp.token, { type: "CASUAL", startDate: "2027-08-02", endDate: "2027-08-02" });
    expect(retry.status).toBe(201);
    const again = await request(app).post(`/api/leaves/${first.body.id}/reject`).set(bearer(manager.token)).send({});
    expect(again.status).toBe(409);
  });

  it("checks the balance for paid types (sick = 6 days) but not for unpaid leave", async () => {
    const tooMany = await apply(emp.token, { type: "SICK", startDate: "2027-04-05", endDate: "2027-04-16" }); // 10 working days
    expect(tooMany.status).toBe(400);
    expect(tooMany.body.code).toBe("INSUFFICIENT_BALANCE");
    const unpaid = await apply(emp.token, { type: "UNPAID", startDate: "2027-04-05", endDate: "2027-04-16" });
    expect(unpaid.status).toBe(201);
  });

  it("approval is atomic: balance charged, attendance bulk-written, PRESENT days untouched", async () => {
    const res = await apply(emp.token, { type: "CASUAL", startDate: "2027-06-07", endDate: "2027-06-09" });
    expect(res.status).toBe(201);
    await markAttendance(emp.id, "2027-06-08", "PRESENT");

    const approve = await request(app).post(`/api/leaves/${res.body.id}/approve`).set(bearer(manager.token)).send();
    expect(approve.status).toBe(200);
    expect(approve.body.status).toBe("APPROVED");
    expect(approve.body.daysCharged).toBe(2); // the 8th was worked

    const rows = await db.select().from(attendanceTable).where(and(eq(attendanceTable.userId, emp.id), like(attendanceTable.date, "2027-06-%")));
    const byDate = Object.fromEntries(rows.map((r) => [r.date, r.status]));
    expect(byDate).toEqual({ "2027-06-07": "ON_LEAVE", "2027-06-08": "PRESENT", "2027-06-09": "ON_LEAVE" });

    const [bal] = await db.select().from(leaveBalancesTable).where(and(eq(leaveBalancesTable.userId, emp.id), eq(leaveBalancesTable.year, 2027)));
    expect(bal.casualUsed).toBe(2);

    const twice = await request(app).post(`/api/leaves/${res.body.id}/approve`).set(bearer(manager.token)).send();
    expect(twice.status).toBe(409);
    const [bal2] = await db.select().from(leaveBalancesTable).where(and(eq(leaveBalancesTable.userId, emp.id), eq(leaveBalancesTable.year, 2027)));
    expect(bal2.casualUsed).toBe(2); // not charged twice
  });

  it("a failed approval (no balance left) changes nothing", async () => {
    const res = await apply(emp.token, { type: "EARNED", startDate: "2027-07-05", endDate: "2027-07-06" });
    expect(res.status).toBe(201);
    await db
      .insert(leaveBalancesTable)
      .values({ userId: emp.id, year: 2027, earnedUsed: 15 })
      .onConflictDoUpdate({ target: [leaveBalancesTable.userId, leaveBalancesTable.year], set: { earnedUsed: 15 } });

    const approve = await request(app).post(`/api/leaves/${res.body.id}/approve`).set(bearer(manager.token)).send();
    expect(approve.status).toBe(409);
    const [leave] = await db.select().from(leaveRequestsTable).where(eq(leaveRequestsTable.id, res.body.id));
    expect(leave.status).toBe("PENDING");
    const rows = await db.select().from(attendanceTable).where(and(eq(attendanceTable.userId, emp.id), like(attendanceTable.date, "2027-07-%")));
    expect(rows).toHaveLength(0);
  });

  it("approving unpaid leave does not touch the balance and a long valid range is handled in bulk", async () => {
    const res = await apply(emp.token, { type: "UNPAID", startDate: "2027-09-01", endDate: "2027-10-29" }); // 59 days
    expect(res.status).toBe(201);
    const approve = await request(app).post(`/api/leaves/${res.body.id}/approve`).set(bearer(manager.token)).send();
    expect(approve.status).toBe(200);
    expect(approve.body.daysCharged).toBeGreaterThan(30);
    const [bal] = await db.select().from(leaveBalancesTable).where(and(eq(leaveBalancesTable.userId, emp.id), eq(leaveBalancesTable.year, 2027)));
    expect(bal.casualUsed).toBe(2);
    expect(bal.sickUsed).toBe(0);
  });

  it("you cannot approve or reject your own leave", async () => {
    const res = await apply(manager.token, { type: "CASUAL", startDate: "2027-11-01", endDate: "2027-11-01" });
    expect(res.status).toBe(201);
    expect((await request(app).post(`/api/leaves/${res.body.id}/approve`).set(bearer(manager.token)).send()).status).toBe(403);
    expect((await request(app).post(`/api/leaves/${res.body.id}/reject`).set(bearer(manager.token)).send()).status).toBe(403);
  });

  it("approved UNPAID leave counts as loss of pay in payroll; approved paid leave does not", async () => {
    const worker = await seedEmployee({ salary: 22000, name: "Leave Payroll" });
    // November 2027: 22 working days (Mon-Fri), all worked except two leave days.
    const paid = await apply(worker.token, { type: "CASUAL", startDate: "2027-11-02", endDate: "2027-11-02" });
    const unpaid = await apply(worker.token, { type: "UNPAID", startDate: "2027-11-03", endDate: "2027-11-04" });
    expect(paid.status).toBe(201);
    expect(unpaid.status).toBe(201);
    expect((await request(app).post(`/api/leaves/${paid.body.id}/approve`).set(bearer(manager.token)).send()).status).toBe(200);
    expect((await request(app).post(`/api/leaves/${unpaid.body.id}/approve`).set(bearer(manager.token)).send()).status).toBe(200);

    const root = await seedRoot();
    const res = await request(app).get("/api/payroll/summary").query({ month: "2027-11" }).set(bearer(root.token));
    const row = res.body.employees.find((e: any) => e.userId === worker.id);
    expect(row).toMatchObject({ paidLeaveDays: 1, unpaidLeaveDays: 2, workingDays: 22 });
    // The remaining 19 working days have no attendance rows (a future month): not judged yet.
    expect(row.lopDays).toBeGreaterThanOrEqual(2);
  });
});

describe("holidays and time entries", () => {
  let root: SeededUser;
  beforeAll(async () => {
    root = await seedRoot();
  });

  it("holidays reject impossible dates and duplicates", async () => {
    const bad = await request(app).post("/api/holidays").set(bearer(root.token)).send({ name: "Bad", date: "2031-02-31" });
    expect(bad.status).toBe(400);
    const ok = await request(app).post("/api/holidays").set(bearer(root.token)).send({ name: "Test Day", date: "2031-05-05" });
    expect(ok.status).toBe(201);
    createdHolidayIds.push(ok.body.id);
    const dup = await request(app).post("/api/holidays").set(bearer(root.token)).send({ name: "Same Day", date: "2031-05-05" });
    expect(dup.status).toBe(409);
  });

  it("time entries reject negative minutes and an end before the start", async () => {
    const neg = await request(app).post("/api/time/timer").set(bearer(root.token)).send({ minutes: -5 });
    expect(neg.status).toBe(400);
    const huge = await request(app).post("/api/time/timer").set(bearer(root.token)).send({ minutes: 999999 });
    expect(huge.status).toBe(400);
    const reversed = await request(app).post("/api/time/timer").set(bearer(root.token)).send({
      minutes: 30,
      startedAt: "2026-01-02T10:00:00Z",
      endedAt: "2026-01-02T09:00:00Z",
    });
    expect(reversed.status).toBe(400);
    const ok = await request(app).post("/api/time/timer").set(bearer(root.token)).send({ minutes: 30 });
    expect(ok.status).toBe(201);
  });

  it("starting a timer twice leaves exactly one running timer", async () => {
    const u = await seedRoot(); // needs time.log, which a plain employee only gets through the time module
    expect((await request(app).post("/api/time/start").set(bearer(u.token)).send({})).status).toBe(201);
    expect((await request(app).post("/api/time/start").set(bearer(u.token)).send({})).status).toBe(201);
    const active = await db.execute(sql`SELECT count(*)::int AS n FROM time_entries WHERE user_id = ${u.id} AND ended_at IS NULL`);
    expect((active.rows[0] as any).n).toBe(1);
  });

  it("process-absent refuses future dates and impossible dates", async () => {
    const future = await request(app).post("/api/attendance/process-absent").set(bearer(root.token)).send({ date: "2999-01-01" });
    expect(future.status).toBe(200);
    expect(future.body.skipped).toBe(true);
    const invalid = await request(app).post("/api/attendance/process-absent").set(bearer(root.token)).send({ date: "2026-02-31" });
    expect(invalid.body.skipped).toBe(true);
    const badMonth = await request(app).get("/api/attendance").query({ month: "2026-13" }).set(bearer(root.token));
    expect(badMonth.status).toBe(400);
  });
});

describe("numeric money migration", () => {
  it("converts a real column to numeric(14,2) in place, keeping precision, and is idempotent", async () => {
    await db.execute(sql`DROP TABLE IF EXISTS tmp_payroll_conv`);
    await db.execute(sql`CREATE TABLE tmp_payroll_conv (id int, amount real DEFAULT 0)`);
    try {
      await db.execute(sql`INSERT INTO tmp_payroll_conv VALUES (1, 1234567.5), (2, 45000.1), (3, NULL)`);
      expect(await convertColumnToNumeric("tmp_payroll_conv", "amount", { defaultValue: 0 })).toBe(true);
      const type = await db.execute(sql`SELECT data_type, numeric_precision, numeric_scale FROM information_schema.columns WHERE table_name = 'tmp_payroll_conv' AND column_name = 'amount'`);
      expect(type.rows[0]).toMatchObject({ data_type: "numeric", numeric_precision: 14, numeric_scale: 2 });
      const vals = await db.execute(sql`SELECT id, amount::text AS amount FROM tmp_payroll_conv ORDER BY id`);
      expect(vals.rows.map((r: any) => r.amount)).toEqual(["1234567.50", "45000.10", null]);
      expect(await convertColumnToNumeric("tmp_payroll_conv", "amount")).toBe(false); // already numeric
    } finally {
      await db.execute(sql`DROP TABLE IF EXISTS tmp_payroll_conv`);
    }
  });

  it("users.monthly_salary, hourly_cost_rate and employees.salary are numeric after bootstrap; ensurePayrollSchema is re-runnable", async () => {
    await ensurePayrollSchema();
    await ensurePayrollSchema();
    const res = await db.execute(sql`
      SELECT table_name, column_name, data_type FROM information_schema.columns
       WHERE (table_name = 'users' AND column_name IN ('monthly_salary', 'hourly_cost_rate'))
          OR (table_name = 'employees' AND column_name = 'salary')`);
    expect(res.rows).toHaveLength(3);
    for (const r of res.rows as any[]) expect(r.data_type).toBe("numeric");
  });
});
