// Shared by the leave and attendance-correction tests: a fixed "today", people, and the unchanged payroll calculation.
import { vi } from "vitest";
import request from "supertest";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  attendanceCorrectionsTable, attendanceTable, auditLogsTable, leaveBalancesTable, leaveRequestsTable, payrollRunsTable, usersTable,
} from "@workspace/db/schema";
import app from "../../artifacts/api-server/src/app";
import { signToken } from "../../artifacts/api-server/src/lib/jwt";
import { API_ORIGIN_HEADERS, bearer, createRoot, createUser, type SeededUser } from "../security/helpers";

// March 2031: the 1st is a Saturday, 21 working days (Mon-Fri), no fixed holidays. TODAY is a Wednesday.
export const MONTH = "2031-03";
export const TODAY = "2031-03-12";
export const WORKING_DAYS = Array.from({ length: 31 }, (_, i) => `2031-03-${String(i + 1).padStart(2, "0")}`)
  .filter((d) => ![0, 6].includes(new Date(`${d}T00:00:00Z`).getUTCDay()));

/** Only Date is faked, so the database driver and supertest keep their real timers. */
export function setClock(date: string, time = "09:10") {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(`${date}T${time}:00+05:30`) });
}

/** Signs a new token per call: moving the clock would expire an old one. */
export const as = (u: SeededUser) => {
  const send = (method: "get" | "post" | "delete", url: string) => request(app)[method](`/api${url}`).set(bearer(signToken(u.id, 1))).set(API_ORIGIN_HEADERS);
  return { get: (url: string) => send("get", url), post: (url: string, body: object = {}) => send("post", url).send(body), delete: (url: string) => send("delete", url) };
};

const created: string[] = [];
export async function person(systemRole = "EMPLOYEE", allowedModules: string[] = [], monthlySalary = 21000): Promise<SeededUser> {
  const u = await createUser({ systemRole, allowedModules, name: `HR ${systemRole}` });
  created.push(u.id);
  await db.update(usersTable).set({ monthlySalary, createdAt: new Date("2024-01-01T00:00:00Z") }).where(eq(usersTable.id, u.id));
  return u;
}
export async function rootUser(): Promise<SeededUser> {
  const u = await createRoot();
  created.push(u.id);
  return u;
}

export const at = (date: string, time: string) => new Date(`${date}T${time}:00+05:30`);

/** The person worked every working day of the month except `except`. */
export async function workedMonth(userId: string, except: string[] = []) {
  await db.insert(attendanceTable).values(
    WORKING_DAYS.filter((d) => !except.includes(d)).map((d) => ({ userId, date: d, status: "PRESENT", checkInAt: at(d, "09:00"), checkOutAt: at(d, "17:30") })),
  );
}
export async function dayOf(userId: string, date: string) {
  const [row] = await db.select().from(attendanceTable).where(and(eq(attendanceTable.userId, userId), eq(attendanceTable.date, date)));
  return row;
}
export async function casualUsed(userId: string) {
  const [row] = await db.select().from(leaveBalancesTable).where(and(eq(leaveBalancesTable.userId, userId), eq(leaveBalancesTable.year, 2031)));
  return row?.casualUsed ?? 0;
}
export async function leavesOf(userId: string) {
  const rows = await db.select().from(leaveRequestsTable).where(eq(leaveRequestsTable.userId, userId));
  return rows
    .map((l) => ({ start: l.startDate.slice(8), end: l.endDate.slice(8), status: l.status, charged: l.daysCharged }))
    .sort((a, b) => a.start.localeCompare(b.start));
}
export async function approvedLeave(owner: SeededUser, approver: SeededUser, type: string, startDate: string, endDate: string): Promise<string> {
  const leave = await as(owner).post("/leaves", { type, startDate, endDate });
  if (leave.status !== 201) throw new Error(JSON.stringify(leave.body));
  const res = await as(approver).post(`/leaves/${leave.body.id}/approve`);
  if (res.status !== 200) throw new Error(JSON.stringify(res.body));
  return leave.body.id;
}

/** The month's payroll row of one person as the app computes it, seen from after the month. */
export async function payroll(viewer: SeededUser, userId: string) {
  const now = new Date();
  vi.setSystemTime(at("2031-04-02", "10:00"));
  const res = await as(viewer).get(`/payroll/summary?month=${MONTH}`);
  vi.setSystemTime(now);
  const row = res.body.employees.find((e: any) => e.userId === userId);
  const { presentDays, halfDays, paidLeaveDays, unpaidLeaveDays, absentDays, lopDays, overtimeHours, net } = row;
  return { presentDays, halfDays, paidLeaveDays, unpaidLeaveDays, absentDays, lopDays, overtimeHours, net };
}

/** Adds a holiday through the endpoint; the returned function deletes it the same way. */
export async function addHoliday(manager: SeededUser, date: string): Promise<() => Promise<void>> {
  const res = await as(manager).post("/holidays", { name: `Holiday ${date}`, date });
  if (res.status !== 201) throw new Error(JSON.stringify(res.body));
  return async () => {
    const gone = await as(manager).delete(`/holidays/${res.body.id}`);
    if (gone.status >= 300) throw new Error(JSON.stringify(gone.body));
  };
}

/** Days charged on approved leave of one type, as the requests say. */
export async function chargedDays(userId: string, type = "CASUAL") {
  const rows = await db.select().from(leaveRequestsTable).where(eq(leaveRequestsTable.userId, userId));
  return rows.filter((l) => l.status === "APPROVED" && l.type === type).reduce((sum, l) => sum + (l.daysCharged ?? 0), 0);
}

export async function finalizeMonth(month: string) {
  await db.insert(payrollRunsTable).values({ month, status: "FINALIZED" });
}
export async function openMonth(month: string) {
  await db.delete(payrollRunsTable).where(eq(payrollRunsTable.month, month));
}

export async function cleanUp() {
  vi.useRealTimers();
  await db.delete(attendanceCorrectionsTable).where(inArray(attendanceCorrectionsTable.userId, created));
  await db.delete(auditLogsTable).where(inArray(auditLogsTable.adminUserId, created));
  await db.delete(usersTable).where(inArray(usersTable.id, created));
}
