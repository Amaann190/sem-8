// Dashboard, Daily Ops and client-health findings from the live review.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { eq, inArray } from "drizzle-orm";
import { db } from "@workspace/db";
import { clientsTable, holidaysTable, invoicesTable, tasksTable } from "@workspace/db/schema";
import app from "../../artifacts/api-server/src/app";
import { calculateDailyOpsData } from "../../artifacts/api-server/src/services/dailyOpsReportService";
import { addDays, todayIST } from "../../artifacts/api-server/src/lib/ist";
import { API_ORIGIN_HEADERS, bearer, createClient, createRoot, createUser, type SeededUser } from "../security/helpers";

let root: SeededUser;
let employee: SeededUser;
let clientId: string;
const taskIds: string[] = [];
const today = todayIST();
const HOLIDAY = "2026-03-18";
let holidayId = "";

const get = (u: SeededUser, url: string) => request(app).get(url).set(bearer(u.token));
const health = () => request(app).post(`/api/clients/${clientId}/recalculate-health`).set(bearer(root.token)).set(API_ORIGIN_HEADERS).send({});

async function newTask(title: string, dueDate: Date | null, extra: Record<string, unknown> = {}) {
  const [t] = await db.insert(tasksTable).values({ title, status: "TODO", assigneeId: employee.id, dueDate, ...extra }).returning();
  taskIds.push(t.id);
  return t.id;
}

beforeAll(async () => {
  root = await createRoot();
  employee = await createUser({ systemRole: "EMPLOYEE", name: "Dash Employee" });
  clientId = await createClient();
  const [h] = await db.insert(holidaysTable).values({ name: "Viva Holiday", date: HOLIDAY }).returning();
  holidayId = h.id;
});

afterAll(async () => {
  await db.delete(invoicesTable).where(eq(invoicesTable.clientId, clientId));
  if (taskIds.length) await db.delete(tasksTable).where(inArray(tasksTable.id, taskIds));
  await db.delete(clientsTable).where(eq(clientsTable.id, clientId));
  if (holidayId) await db.delete(holidaysTable).where(eq(holidaysTable.id, holidayId));
});

describe("work due today", () => {
  it("is not overdue on the employee dashboard, and deleted tasks are not listed", async () => {
    const dueToday = await newTask("Due today", new Date(`${today}T00:00:00Z`));
    const dueYesterday = await newTask("Due yesterday", new Date(`${addDays(today, -1)}T00:00:00Z`));
    const deleted = await newTask("Deleted", null, { deletedAt: new Date() });
    const res = await get(employee, "/api/dashboard/stats");
    expect(res.status).toBe(200);
    const listed = res.body.myTasks.map((t: any) => t.id);
    expect(listed).toEqual(expect.arrayContaining([dueToday, dueYesterday]));
    expect(listed).not.toContain(deleted);
    const overdue = new Map(res.body.upcomingDeadlines.map((d: any) => [d.id, d.overdue]));
    expect([...overdue.entries()].filter(([, o]) => o).length).toBe(1);
  });
});

describe("overdue invoices and client health", () => {
  it("counts an unpaid invoice past its due date, but not one due today", async () => {
    const base = { clientId, status: "SENT", invoiceType: "TAX", subtotal: 1000, total: 1000, invoiceDate: addDays(today, -40) };
    const before = (await get(root, "/api/dashboard/stats")).body.invoiceAnalytics.overdue;
    await db.insert(invoicesTable).values({ ...base, invoiceNumber: `VIVA-${Date.now()}-a`, dueDate: today } as never);
    expect((await health()).body.health).toBe("GREEN");
    expect((await get(root, "/api/dashboard/stats")).body.invoiceAnalytics.overdue).toBe(before);

    await db.insert(invoicesTable).values({ ...base, invoiceNumber: `VIVA-${Date.now()}-b`, dueDate: addDays(today, -30) } as never);
    expect((await health()).body.health).toBe("YELLOW");
    expect((await get(root, "/api/dashboard/stats")).body.invoiceAnalytics.overdue).toBe(before + 1);
  });

  it("states the stored health in the monthly client report", async () => {
    await db.update(clientsTable).set({ health: "RED" }).where(eq(clientsTable.id, clientId));
    const res = await get(root, `/api/clients/${clientId}/monthly-report-pdf?month=${today.slice(0, 7)}`);
    expect(res.status).toBe(200);
    expect(res.text).toContain("Critical");
    expect(res.text).not.toContain("Excellent Engagement");
  });
});

describe("daily ops on a holiday", () => {
  it("does not list everyone as not checked in", async () => {
    const calc: any = await calculateDailyOpsData({ reportingDate: HOLIDAY, cutoffTime: "19:00", timezone: "Asia/Kolkata" });
    const text = JSON.stringify(calc);
    expect(text).toContain("Holiday: Viva Holiday");
  });
});
