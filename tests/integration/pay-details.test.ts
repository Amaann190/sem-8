// Pay details (salary, bank account, IFSC, PAN) set by payroll managers, and what a finalized month keeps.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@workspace/db";
import { attendanceTable, auditLogsTable, payrollRunsTable, payslipsTable, usersTable } from "@workspace/db/schema";
import app from "../../artifacts/api-server/src/app";
import { bearer, createRoot, createUser, type SeededUser } from "../security/helpers";

const MONTH = "2023-08"; // 23 Mon-Fri working days, no holidays
const ids: string[] = [];
let root: SeededUser;
let hr: SeededUser;
let emp: SeededUser;
let plain: SeededUser;
let teamOnly: SeededUser;
let lead: SeededUser;
let coordinator: SeededUser;

async function seed(systemRole: string, name: string, allowedModules: string[] = []): Promise<SeededUser> {
  const u = await createUser({ systemRole, name, allowedModules });
  ids.push(u.id);
  await db.update(usersTable).set({ createdAt: new Date("2023-01-01T00:00:00Z") }).where(eq(usersTable.id, u.id));
  return u;
}

const get = (as: SeededUser, id: string) => request(app).get(`/api/payroll/${id}/pay-details`).set(bearer(as.token));
const patch = (as: SeededUser, id: string, body: unknown) =>
  request(app).patch(`/api/payroll/${id}/pay-details`).set(bearer(as.token)).send(body as object);
const stored = async (id: string) => {
  const [row] = await db.select().from(usersTable).where(eq(usersTable.id, id));
  return { monthlySalary: row.monthlySalary, bankAccountNo: row.bankAccountNo, bankIfsc: row.bankIfsc, panNumber: row.panNumber };
};
const audits = (id: string) =>
  db.select().from(auditLogsTable).where(and(eq(auditLogsTable.targetUserId, id), eq(auditLogsTable.action, "PAY_DETAILS_UPDATED"))).orderBy(auditLogsTable.createdAt);

beforeAll(async () => {
  root = await createRoot();
  ids.push(root.id);
  hr = await seed("HR", "Pay HR", ["attendance", "team"]);
  emp = await seed("EMPLOYEE", "Pay Employee");
  plain = await seed("EMPLOYEE", "Pay Outsider");
  teamOnly = await seed("EMPLOYEE", "Pay Team Module", ["team"]);
  lead = await seed("PROJECT_MANAGER", "Pay Project Manager");
  coordinator = await seed("COORDINATOR", "Pay Coordinator");
});

afterAll(async () => {
  await db.delete(attendanceTable).where(inArray(attendanceTable.userId, ids));
  await db.delete(payslipsTable).where(eq(payslipsTable.month, MONTH));
  await db.delete(payrollRunsTable).where(eq(payrollRunsTable.month, MONTH));
  await db.delete(auditLogsTable).where(inArray(auditLogsTable.targetUserId, ids));
  await db.delete(usersTable).where(inArray(usersTable.id, ids));
});

describe("pay details", () => {
  it("they are set through the API; the account is masked on read and codes are upper-cased", async () => {
    const empty = await get(root, emp.id);
    expect(empty.status).toBe(200);
    expect(empty.body).toMatchObject({ monthlySalary: 0, bankAccountNo: null, bankIfsc: null, panNumber: null, canEditSalary: true, canEditBank: true });

    const res = await patch(root, emp.id, { monthlySalary: "46000.50", bankAccountNo: "001234567890", bankIfsc: "hdfc0001234", panNumber: "abcde1234f" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ userId: emp.id, monthlySalary: 46000.5, bankAccountNo: "••••7890", bankIfsc: "HDFC0001234", panNumber: "ABCDE1234F" });
    expect(await stored(emp.id)).toEqual({ monthlySalary: 46000.5, bankAccountNo: "001234567890", bankIfsc: "HDFC0001234", panNumber: "ABCDE1234F" });

    const summary = await request(app).get("/api/payroll/summary").query({ month: MONTH }).set(bearer(hr.token));
    expect(summary.body.employees.find((e: any) => e.userId === emp.id)).toMatchObject({ monthlySalary: 46000.5, bankAccountNo: "••••7890", bankIfsc: "HDFC0001234" });
  });

  it("writes an audit row with before and after, account and PAN masked", async () => {
    const rows = await audits(emp.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ adminUserId: root.id, targetUserId: emp.id });
    expect(JSON.parse(rows[0].details!)).toEqual({
      changedFields: ["monthlySalary", "bankAccountNo", "bankIfsc", "panNumber"],
      before: { monthlySalary: 0, bankAccountNo: null, bankIfsc: null, panNumber: null },
      after: { monthlySalary: 46000.5, bankAccountNo: "••••7890", bankIfsc: "HDFC0001234", panNumber: "••••234F" },
    });
  });

  it("the audit list hides the values from people who may not see salaries", async () => {
    const find = (body: any[]) => body.find((l) => l.targetUserId === emp.id && l.action === "PAY_DETAILS_UPDATED");
    const outsider = await request(app).get("/api/users/audit-logs").set(bearer(teamOnly.token));
    expect(outsider.status).toBe(200);
    expect(JSON.parse(find(outsider.body).details)).toEqual({ changedFields: ["monthlySalary", "bankAccountNo", "bankIfsc", "panNumber"] });
    const manager = await request(app).get("/api/users/audit-logs").set(bearer(hr.token));
    expect(JSON.parse(find(manager.body).details).after.monthlySalary).toBe(46000.5);
  });

  it("refuses everyone who is not a payroll manager, the employee included", async () => {
    for (const who of [plain, teamOnly, emp]) {
      expect((await get(who, emp.id)).status).toBe(403);
      expect((await patch(who, emp.id, { monthlySalary: 1 })).status).toBe(403);
    }
    expect((await stored(emp.id)).monthlySalary).toBe(46000.5);
  });

  it("names the bad field and saves nothing", async () => {
    const before = await stored(emp.id);
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ monthlySalary: 50000, bankIfsc: "HDFC1001234" }, "bankIfsc"],
      [{ panNumber: "ABC" }, "panNumber"],
      [{ bankAccountNo: "••••7890" }, "bankAccountNo"],
      [{ bankAccountNo: 1234567890 }, "bankAccountNo"],
      [{ monthlySalary: -1 }, "monthlySalary"],
      [{ monthlySalary: "lots" }, "monthlySalary"],
      [{ monthlySalary: 1e15 }, "monthlySalary"],
      [{ monthlySalary: "0x10" }, "monthlySalary"],
      [{ monthlySalary: "1e5" }, "monthlySalary"],
      [{ monthlySalary: "1,000" }, "monthlySalary"],
    ];
    for (const [body, field] of cases) {
      const res = await patch(root, emp.id, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body.error.field).toBe(field);
    }
    expect((await patch(hr, emp.id, {})).status).toBe(400);
    expect((await patch(hr, "not-a-uuid", { monthlySalary: 1 })).status).toBe(400);
    expect((await patch(hr, "00000000-0000-4000-8000-000000000000", { monthlySalary: 1 })).status).toBe(404);
    expect(await stored(emp.id)).toEqual(before);
  });

  it("only a Super Admin may change a salary", async () => {
    expect((await get(hr, emp.id)).body).toMatchObject({ canEditSalary: false, canEditBank: true });
    const before = await stored(emp.id);
    for (const id of [emp.id, hr.id]) {
      const res = await patch(hr, id, { monthlySalary: 999999, panNumber: "PQRST1234L" });
      expect(res.status).toBe(403);
      expect(res.body.error).toMatchObject({ code: "SALARY_SUPER_ADMIN_ONLY", field: "monthlySalary" });
    }
    expect(await stored(emp.id)).toEqual(before);
    expect(await stored(hr.id)).toMatchObject({ monthlySalary: 0, panNumber: null });
    expect((await patch(root, emp.id, { monthlySalary: 46000 })).status).toBe(200);
    expect((await stored(emp.id)).monthlySalary).toBe(46000);
    expect((await patch(root, root.id, { monthlySalary: 100000 })).status).toBe(200);
  });

  it("HR changes the bank account of an employee and their own, not of a Super Admin or another administrator account", async () => {
    expect((await patch(hr, emp.id, { bankAccountNo: "001234567891" })).status).toBe(200);
    expect((await stored(emp.id)).bankAccountNo).toBe("001234567891");

    expect((await patch(hr, hr.id, { bankAccountNo: "777766665555" })).status).toBe(200);
    const own = await audits(hr.id);
    expect(own).toHaveLength(1);
    expect(own[0].adminUserId).toBe(hr.id);
    expect(JSON.parse(own[0].details!)).toEqual({ changedFields: ["bankAccountNo"], before: { bankAccountNo: null }, after: { bankAccountNo: "••••5555" } });

    for (const target of [root, lead, coordinator]) {
      expect((await get(hr, target.id)).body).toMatchObject({ canEditSalary: false, canEditBank: false });
      for (const body of [{ bankAccountNo: "111122223333" }, { bankIfsc: "HDFC0001234" }, { panNumber: "PQRST1234L" }, { monthlySalary: 1 }]) {
        const res = await patch(hr, target.id, body);
        expect(res.status).toBe(403);
        expect(res.body.error).toMatchObject({
          code: "PROTECTED_ACCOUNT",
          message: "This person has a manager-level role or admin access. Only a Super Admin can change their pay details.",
        });
      }
      expect((await stored(target.id)).bankAccountNo).toBeNull();
    }
    expect((await patch(root, lead.id, { bankAccountNo: "111122223333" })).status).toBe(200);
  });

  it("a salary changed on the Team page writes the same audit row, and only when it changes", async () => {
    const count = (await audits(emp.id)).length;
    const team = (body: object) => request(app).patch(`/api/users/${emp.id}`).set(bearer(root.token)).send(body);
    expect((await team({ monthlySalary: 46000, department: "Studio" })).status).toBe(200);
    expect(await audits(emp.id)).toHaveLength(count);
    expect((await team({ monthlySalary: 50000 })).status).toBe(200);
    const rows = await audits(emp.id);
    expect(rows).toHaveLength(count + 1);
    expect(rows[count]).toMatchObject({ adminUserId: root.id, targetUserId: emp.id });
    expect(JSON.parse(rows[count].details!)).toEqual({ changedFields: ["monthlySalary"], before: { monthlySalary: 46000 }, after: { monthlySalary: 50000 } });
    expect((await team({ monthlySalary: 46000 })).status).toBe(200);
  });

  it("finalized payslips keep the salary and bank details they were saved with", async () => {
    // Present on every working day of the month but the last (absent), with one half day.
    const days = Array.from({ length: 31 }, (_, i) => `${MONTH}-${String(i + 1).padStart(2, "0")}`)
      .filter((d) => ![0, 6].includes(new Date(`${d}T00:00:00Z`).getUTCDay()));
    expect(days).toHaveLength(23);
    await db.insert(attendanceTable).values(days.slice(0, -1).map((date, i) => ({
      userId: emp.id, date, status: i === 0 ? "HALF_DAY" : "PRESENT", checkInAt: new Date(`${date}T04:00:00Z`),
    })) as any);
    const fin = await request(app).post(`/api/payroll/runs/${MONTH}/finalize`).set(bearer(hr.token));
    expect(fin.status).toBe(200);
    const url = `/api/payroll/${emp.id}/payslip`;
    const slipBefore = (await request(app).get(url).query({ month: MONTH }).set(bearer(emp.token))).body;
    // 46000 / 23 days = 2000 a day; one absent day and one half day cost 1.5 x 2000.
    expect(slipBefore.payslip).toMatchObject({
      monthlySalary: 46000, perDayRate: 2000, lopDays: 1.5, lopAmount: 3000, gross: 46000, net: 43000,
      bankAccountNo: "••••7891", bankIfsc: "HDFC0001234", panNumber: "ABCDE1234F",
    });

    expect((await patch(root, emp.id, { monthlySalary: 90000, bankAccountNo: "999988887777", bankIfsc: "ICIC0004321", panNumber: "ZYXWV9876Q" })).status).toBe(200);
    expect((await request(app).get(url).query({ month: MONTH }).set(bearer(emp.token))).body).toEqual(slipBefore);
    const html = await request(app).get(`${url}-pdf`).query({ month: MONTH }).set(bearer(emp.token));
    expect(html.text).toContain("HDFC0001234");
    expect(html.text).not.toContain("ICIC0004321");
    const summary = await request(app).get("/api/payroll/summary").query({ month: MONTH }).set(bearer(hr.token));
    expect(summary.body.employees.find((e: any) => e.userId === emp.id)).toMatchObject({ monthlySalary: 46000, gross: 46000, net: 43000, bankAccountNo: "••••7891" });
    // The full account number is never stored in the payslip.
    const [slip] = await db.select().from(payslipsTable).where(and(eq(payslipsTable.userId, emp.id), eq(payslipsTable.month, MONTH)));
    expect(JSON.stringify(slip.detail)).not.toContain("001234567891");
  });

  it("a payslip finalized before bank details were saved with it shows the current ones", async () => {
    const mine = and(eq(payslipsTable.userId, emp.id), eq(payslipsTable.month, MONTH));
    const [slip] = await db.select().from(payslipsTable).where(mine);
    const { identifiers, ...oldDetail } = slip.detail as Record<string, unknown>;
    expect(identifiers).toBeTruthy();
    await db.update(payslipsTable).set({ detail: oldDetail }).where(mine);

    const current = { bankAccountNo: "••••7777", bankIfsc: "ICIC0004321", panNumber: "ZYXWV9876Q" };
    const json = await request(app).get(`/api/payroll/${emp.id}/payslip`).query({ month: MONTH }).set(bearer(emp.token));
    expect(json.body.payslip).toMatchObject({ ...current, net: 43000 });
    const html = await request(app).get(`/api/payroll/${emp.id}/payslip-pdf`).query({ month: MONTH }).set(bearer(emp.token));
    expect(html.status).toBe(200);
    for (const v of Object.values(current)) expect(html.text).toContain(v);
    const summary = await request(app).get("/api/payroll/summary").query({ month: MONTH }).set(bearer(hr.token));
    expect(summary.body.employees.find((e: any) => e.userId === emp.id)).toMatchObject(current);
  });

  it("null and empty strings clear a value, and saving the same values again is not audited", async () => {
    const cleared = await patch(root, emp.id, { monthlySalary: null, bankAccountNo: null, bankIfsc: "", panNumber: "" });
    expect(cleared.status).toBe(200);
    expect(await stored(emp.id)).toEqual({ monthlySalary: 0, bankAccountNo: null, bankIfsc: null, panNumber: null });
    const count = (await audits(emp.id)).length;
    expect((await patch(hr, emp.id, { bankIfsc: "" })).status).toBe(200);
    expect(await audits(emp.id)).toHaveLength(count);
  });
});
