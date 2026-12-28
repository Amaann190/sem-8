// Regressions for the HR / access findings fixed before the viva.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  attendanceTable,
  auditLogsTable,
  leaveRequestsTable,
  payrollRunsTable,
  permissionsTable,
  usersTable,
  workReportsTable,
} from "@workspace/db/schema";
import app from "../../artifacts/api-server/src/app";
import { addDays, todayIST } from "../../artifacts/api-server/src/lib/ist";
import { ensureRbacSeeded } from "../../artifacts/api-server/src/services/rbacService";
import { isAdminPortalUser } from "../../artifacts/agency-os/src/lib/route-registry";
import { API_ORIGIN_HEADERS, bearer, createRoot, createUser, reloadTokenVersion, type SeededUser } from "../security/helpers";

const as = (u: SeededUser) => ({
  get: (url: string) => request(app).get(url).set(bearer(u.token)),
  post: (url: string, body: any = {}) => request(app).post(url).set(bearer(u.token)).set(API_ORIGIN_HEADERS).send(body),
  put: (url: string, body: any = {}) => request(app).put(url).set(bearer(u.token)).set(API_ORIGIN_HEADERS).send(body),
  patch: (url: string, body: any = {}) => request(app).patch(url).set(bearer(u.token)).set(API_ORIGIN_HEADERS).send(body),
  del: (url: string) => request(app).delete(url).set(bearer(u.token)).set(API_ORIGIN_HEADERS),
});

const created: string[] = [];
async function make(opts: Parameters<typeof createUser>[0], extra: Record<string, unknown> = {}): Promise<SeededUser> {
  const u = await createUser(opts);
  created.push(u.id);
  if (Object.keys(extra).length) await db.update(usersTable).set(extra).where(eq(usersTable.id, u.id));
  return u;
}

const FINALIZED_MONTH = "2019-02";
let root: SeededUser;
let worker: SeededUser; // ordinary employee with Projects + Tasks
let colleague: SeededUser;

beforeAll(async () => {
  root = await createRoot();
  created.push(root.id);
  worker = await make({ systemRole: "DEVELOPER", allowedModules: ["projects", "tasks", "time"], name: "Viva Developer" });
  colleague = await make({ systemRole: "EMPLOYEE", name: "Viva Colleague" });
});

afterAll(async () => {
  await db.delete(payrollRunsTable).where(eq(payrollRunsTable.month, FINALIZED_MONTH));
  await db.delete(workReportsTable).where(inArray(workReportsTable.userId, created));
  await db.delete(leaveRequestsTable).where(inArray(leaveRequestsTable.userId, created));
  await db.delete(attendanceTable).where(inArray(attendanceTable.userId, created));
  await db.delete(auditLogsTable).where(inArray(auditLogsTable.adminUserId, created));
  await db.delete(usersTable).where(inArray(usersTable.id, created)).catch(() => {});
});

describe("Projects + Tasks do not make an employee a manager for HR data", () => {
  it("shows only their own attendance, balance and approvals", async () => {
    await db.insert(attendanceTable).values({ userId: colleague.id, date: "2019-01-07", status: "PRESENT" });
    const [leave] = await db
      .insert(leaveRequestsTable)
      .values({ userId: colleague.id, type: "UNPAID", startDate: "2019-01-08", endDate: "2019-01-08" })
      .returning();

    const attendance = await as(worker).get(`/api/attendance?userId=${colleague.id}`);
    expect(attendance.body.every((r: any) => r.userId === worker.id)).toBe(true);
    expect((await as(worker).get(`/api/leaves/balance?userId=${colleague.id}`)).body.userId).toBe(worker.id);
    const approvals = await as(worker).get("/api/approvals");
    expect(approvals.body.some((r: any) => r.id === leave.id)).toBe(false);
    expect((await as(worker).get("/api/attendance/today")).body).toMatchObject({ canViewAll: false, canMarkAbsent: false });
  });

  it("a CEO sees company attendance, like every other manager role", async () => {
    const ceo = await make({ systemRole: "CEO" });
    expect((await as(ceo).get("/api/attendance/today")).body).toMatchObject({ canViewAll: true, canMarkAbsent: false });
  });
});

describe("delegated admin reaches the browser", () => {
  it("login returns the fields the web app picks the portal from", async () => {
    const delegate = await make({ systemRole: "EMPLOYEE" }, { isDelegatedAdmin: true, portalMode: "MODE_2" });
    const res = await request(app).post("/api/auth/login").set(API_ORIGIN_HEADERS).send({ email: delegate.email, password: delegate.password });
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({ isDelegatedAdmin: true, portalMode: "MODE_2" });
    expect(isAdminPortalUser(res.body.user)).toBe(true);
  });
});

describe("editing a team member", () => {
  it("a name-only edit keeps them signed in, and a Super Admin can rename themself", async () => {
    const member = await make({ systemRole: "EMPLOYEE", allowedModules: ["tasks"] });
    const before = await reloadTokenVersion(member.id);
    const res = await as(root).patch(`/api/users/${member.id}`, { name: "Renamed", systemRole: "EMPLOYEE", allowedModules: ["tasks"] });
    expect(res.status).toBe(200);
    expect(await reloadTokenVersion(member.id)).toBe(before);

    const self = await as(root).patch(`/api/users/${root.id}`, { name: "New Root Name", systemRole: "SUPER_ADMIN", allowedModules: [], monthlySalary: 1000 });
    expect(self.status).toBe(200);
    expect((await as(root).patch(`/api/users/${root.id}`, { systemRole: "EMPLOYEE" })).status).toBe(403);

    await as(root).patch(`/api/users/${member.id}`, { allowedModules: ["tasks", "reports"] });
    expect(await reloadTokenVersion(member.id)).toBe(before + 1);
  });

  it("a users.manage holder cannot demote or delete a manager", async () => {
    const teamAdmin = await make({ systemRole: "EMPLOYEE", allowedModules: ["team"] });
    const founder = await make({ systemRole: "FOUNDER" });
    expect((await as(teamAdmin).patch(`/api/users/${founder.id}`, { systemRole: "EMPLOYEE" })).status).toBe(403);
    expect((await as(teamAdmin).del(`/api/users/${founder.id}`)).status).toBe(403);
    expect((await as(teamAdmin).post(`/api/users/${founder.id}/reset-password`)).status).toBe(403);
  });

  it("a delegated admin cannot grant Super-Admin-only permissions", async () => {
    await ensureRbacSeeded();
    const delegate = await make({ systemRole: "EMPLOYEE", allowedModules: ["team"] }, { isDelegatedAdmin: true });
    const target = await make({ systemRole: "EMPLOYEE" });
    const [perm] = await db.select().from(permissionsTable).where(eq(permissionsTable.code, "payroll.manage"));
    const res = await as(delegate).put(`/api/roles/users/${target.id}`, { roleIds: [], overrides: [{ permissionId: perm.id, effect: "ALLOW" }] });
    expect(res.status).toBe(403);
  });
});

describe("leave and attendance", () => {
  it("refuses to approve leave in a finalized payroll month", async () => {
    await db.insert(payrollRunsTable).values({ month: FINALIZED_MONTH, status: "FINALIZED" }).onConflictDoNothing();
    const [leave] = await db
      .insert(leaveRequestsTable)
      .values({ userId: colleague.id, type: "UNPAID", startDate: "2019-02-04", endDate: "2019-02-04" })
      .returning();
    const res = await as(root).post(`/api/leaves/${leave.id}/approve`);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("PAYROLL_FINALIZED");
  });

  it("closes a shift that ran past midnight, counting overtime only from the check-in", async () => {
    const owl = await make({ systemRole: "EMPLOYEE" });
    const yesterday = addDays(todayIST(), -1);
    await db.insert(attendanceTable).values({ userId: owl.id, date: yesterday, status: "PRESENT", checkInAt: new Date(Date.now() - 5 * 60_000) });
    expect((await as(owl).get("/api/attendance/today")).body.checkedIn).toBe(true);
    const out = await as(owl).post("/api/attendance/check-out");
    expect(out.status).toBe(200);
    expect(out.body.date).toBe(yesterday);
    expect(out.body.overtimeMin).toBeLessThanOrEqual(6);
  });
});

describe("work reports", () => {
  async function report(userId: string, status: string) {
    const [row] = await db
      .insert(workReportsTable)
      .values({ id: crypto.randomUUID(), userId, employeeName: "x", title: "R", period: "Monthly", startDate: "2019-03-01", endDate: "2019-03-31", status })
      .returning();
    return row.id;
  }

  it("the Reports module alone cannot change or delete a colleague's report", async () => {
    const viewer = await make({ systemRole: "EMPLOYEE", allowedModules: ["reports"] });
    const id = await report(colleague.id, "Draft");
    expect((await as(viewer).get(`/api/work-reports/${id}`)).status).toBe(200);
    expect((await as(viewer).put(`/api/work-reports/${id}`, { title: "hijack" })).status).toBe(403);
    expect((await as(viewer).del(`/api/work-reports/${id}`)).status).toBe(403);
  });

  it("a manager cannot rewrite or delete their own approved report", async () => {
    const manager = await make({ systemRole: "MANAGER" });
    const id = await report(manager.id, "Approved");
    expect((await as(manager).put(`/api/work-reports/${id}`, { title: "rewritten" })).status).toBe(403);
    expect((await as(manager).del(`/api/work-reports/${id}`)).status).toBe(400);
    expect((await as(root).put(`/api/work-reports/${id}`, { title: "rewritten" })).status).toBe(409);
  });

  it("auto-fill uses the report owner's tasks and refuses strangers", async () => {
    const id = await report(colleague.id, "Draft");
    const q = `reportId=${id}&startDate=2019-03-01&endDate=2019-03-31`;
    expect((await as(worker).get(`/api/work-reports/auto-fill?${q}`)).status).toBe(403);
    expect((await as(root).get(`/api/work-reports/auto-fill?${q}`)).status).toBe(200);
  });
});

describe("payroll summary", () => {
  it("says whether the viewer manages payroll, so the page does not request runs for others", async () => {
    const manager = await make({ systemRole: "MANAGER" });
    expect((await as(manager).get("/api/payroll/summary?month=2019-03")).body.canManage).toBe(false);
    expect((await as(root).get("/api/payroll/summary?month=2019-03")).body.canManage).toBe(true);
  });
});

describe("leave request notices", () => {
  it("reach every account that may approve leave, and no ordinary employee", async () => {
    const { NotificationService } = await import("../../artifacts/api-server/src/services/notificationService");
    const lead = await make({ systemRole: "PROJECT_MANAGER", allowedModules: ["leaves"], name: "Viva Project Manager" });
    const member = await make({ systemRole: "EMPLOYEE", allowedModules: ["leaves"], name: "Viva Leave Member" });
    const ids = await NotificationService.getLeaveApproverIds();
    expect(ids).toEqual(expect.arrayContaining([root.id, lead.id]));
    expect(ids).not.toContain(member.id);
    expect((await as(lead).get("/api/leaves/balance")).body.canApprove).toBe(true);
    expect((await as(member).get("/api/leaves/balance")).body.canApprove).toBe(false);
  });
});
