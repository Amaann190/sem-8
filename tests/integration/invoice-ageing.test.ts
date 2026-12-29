// Receivables ageing: GET /api/invoices/ageing, and its agreement with the finance summary.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { inArray } from "drizzle-orm";
import { db } from "@workspace/db";
import { clientsTable, invoicesTable, paymentsTable, usersTable } from "@workspace/db/schema";
import app from "../../artifacts/api-server/src/app";
import { addDays, todayIST } from "../../artifacts/api-server/src/lib/ist";
import { ageingBucket } from "../../artifacts/api-server/src/lib/receivables";
import { as, setClock } from "../fixtures/hr-clock";
import { API_ORIGIN_HEADERS, bearer, createClient, createRoot, createUser, type SeededUser } from "../security/helpers";

let root: SeededUser;
let outsider: SeededUser;
let clientA: string;
let clientB: string;

const get = async (url: string) => {
  const res = await request(app).get(url).set(bearer(root.token));
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
};
const ageing = () => get("/api/invoices/ageing");
const summary = () => get("/api/invoices/financial-summary");
const rowOf = (body: any, id: string) => body.clients.find((c: any) => c.clientId === id);
const daysAgo = (n: number) => addDays(todayIST(), -n);

async function invoice(clientId: string, total: number, dueDate: string | null, extra: Record<string, unknown> = {}) {
  const [row] = await db
    .insert(invoicesTable)
    .values({ number: `AGE-${crypto.randomUUID().slice(0, 12)}`, clientId, status: "SENT", subtotal: total, total, dueDate, ...extra } as any)
    .returning({ id: invoicesTable.id });
  return row.id;
}

beforeAll(async () => {
  root = await createRoot();
  outsider = await createUser({ systemRole: "EMPLOYEE", allowedModules: ["tasks"] });
  clientA = await createClient();
  clientB = await createClient();
});

afterAll(async () => {
  const ids = (await db.select({ id: invoicesTable.id }).from(invoicesTable).where(inArray(invoicesTable.clientId, [clientA, clientB]))).map((i) => i.id);
  if (ids.length) {
    await db.delete(paymentsTable).where(inArray(paymentsTable.invoiceId, ids));
    await db.delete(invoicesTable).where(inArray(invoicesTable.id, ids));
  }
  await db.delete(clientsTable).where(inArray(clientsTable.id, [clientA, clientB]));
  await db.delete(usersTable).where(inArray(usersTable.id, [root.id, outsider.id])).catch(() => {});
});

describe("ageing buckets", () => {
  it("change after 30, 60 and 90 days, and start the day after the due date", () => {
    const today = "2026-12-29";
    const at = (days: number) => ageingBucket({ status: "SENT", dueDate: addDays(today, -days), total: 100, paid: 0 }, today);
    expect([-1, 0, 1, 30, 31, 60, 61, 90, 91].map(at)).toEqual([
      "notDue", "notDue", "days1to30", "days1to30", "days31to60", "days31to60", "days61to90", "days61to90", "over90",
    ]);
    expect(ageingBucket({ status: "SENT", dueDate: null, total: 100, paid: 0 }, today)).toBe("notDue");
    expect(ageingBucket({ status: "OVERDUE", dueDate: null, total: 100, paid: 0 }, today)).toBe("days1to30");
  });
});

describe("GET /api/invoices/ageing", () => {
  it("needs the permission to view invoices", async () => {
    expect((await request(app).get("/api/invoices/ageing")).status).toBe(401);
    expect((await request(app).get("/api/invoices/ageing").set(bearer(outsider.token))).status).toBe(403);
  });

  it("puts each client's unpaid balances in their buckets and agrees with the finance summary", async () => {
    const [ageBefore, sumBefore] = [await ageing(), await summary()];

    const partly = await invoice(clientA, 1000.1, daysAgo(10));
    await db.insert(paymentsTable).values({ invoiceId: partly, amount: 300.05, tdsAmount: 100 });
    await invoice(clientA, 200.2, daysAgo(45));
    await invoice(clientA, 50, daysAgo(75), { status: "VIEWED" });
    await invoice(clientA, 70.35, daysAgo(200));
    await invoice(clientA, 500, todayIST());
    await invoice(clientA, 25, null);
    // Marked Overdue by hand before its due date, and labelled Paid without recorded money: the summary counts both.
    await invoice(clientB, 40, addDays(todayIST(), 5), { status: "OVERDUE" });
    await invoice(clientB, 60, daysAgo(35), { status: "PAID" });
    // Another currency is added at face value, as in the summary.
    await invoice(clientB, 10, daysAgo(95), { currency: "USD" });
    // None of these is money owed.
    const settled = await invoice(clientB, 900, daysAgo(20), { status: "PAID" });
    await db.insert(paymentsTable).values({ invoiceId: settled, amount: 900 });
    await invoice(clientB, 901, daysAgo(20), { status: "DRAFT" });
    await invoice(clientB, 902, daysAgo(20), { status: "CANCELLED" });
    await invoice(clientB, 903, daysAgo(20), { invoiceType: "PROFORMA" });
    await invoice(clientB, 904, daysAgo(20), { deletedAt: new Date() });

    const [age, sum] = [await ageing(), await summary()];
    expect(age.asOf).toBe(todayIST());
    expect(rowOf(age, clientA)).toMatchObject({
      invoiceCount: 6, notDue: 525, days1to30: 600.05, days31to60: 200.2, days61to90: 50, over90: 70.35, overdue: 920.6, outstanding: 1445.6,
    });
    expect(rowOf(age, clientB)).toMatchObject({
      invoiceCount: 3, notDue: 0, days1to30: 40, days31to60: 60, days61to90: 0, over90: 10, overdue: 110, outstanding: 110,
    });
    expect(age.otherCurrencies).toContain("USD");

    // The whole-book totals are the summary's, before and after.
    for (const [a, s] of [[ageBefore, sumBefore], [age, sum]]) {
      expect([a.totals.outstanding, a.totals.overdue]).toEqual([s.outstanding, s.overdue]);
    }
    expect(sum.overdue - sumBefore.overdue).toBeCloseTo(1030.6, 2);
    expect(sum.outstanding - sumBefore.outstanding).toBeCloseTo(1555.6, 2);

    // The total row is the sum of the client rows, column by column.
    for (const key of ["notDue", "days1to30", "days31to60", "days61to90", "over90", "overdue", "outstanding", "invoiceCount"]) {
      expect(age.clients.reduce((n: number, c: any) => n + c[key], 0)).toBeCloseTo(age.totals[key], 2);
    }
  });

  it("treats a due date that is not a real date as no due date, in the summary too", async () => {
    const clientC = await createClient();
    const [ageBefore, sumBefore] = [await ageing(), await summary()];
    const ids = [];
    for (const dueDate of ["15/11/2026", "", "2026-02-30"]) ids.push(await invoice(clientC, 100, dueDate));
    // Not named as "counted as not yet due": one is overdue by hand, the other is settled.
    ids.push(await invoice(clientC, 7, "15/11/2026", { status: "OVERDUE" }));
    const settled = await invoice(clientC, 8, "15/11/2026");
    ids.push(settled);
    await db.insert(paymentsTable).values({ invoiceId: settled, amount: 8 });
    try {
      const [age, sum] = [await ageing(), await summary()];
      expect(rowOf(age, clientC)).toMatchObject({ invoiceCount: 4, notDue: 300, overdue: 7, outstanding: 307 });
      expect(sum.overdue - sumBefore.overdue).toBeCloseTo(7, 2);
      // The two unreadable dates are reported; the missing one is not.
      expect(age.unreadableDueDates.invoiceCount - ageBefore.unreadableDueDates.invoiceCount).toBe(2);
      expect(age.unreadableDueDates.amount - ageBefore.unreadableDueDates.amount).toBeCloseTo(200, 2);
      expect([age.totals.outstanding, age.totals.overdue]).toEqual([sum.outstanding, sum.overdue]);
      expect(sum.outstanding - sumBefore.outstanding).toBeCloseTo(307, 2);
    } finally {
      await db.delete(paymentsTable).where(inArray(paymentsTable.invoiceId, ids));
      await db.delete(invoicesTable).where(inArray(invoicesTable.id, ids));
      await db.delete(clientsTable).where(inArray(clientsTable.id, [clientC]));
    }
  });

  it("a client whose invoice has an unreadable due date can have its health recalculated", async () => {
    const clientD = await createClient();
    const ids = [await invoice(clientD, 100, "15/11/2026")];
    try {
      const res = await request(app).post(`/api/clients/${clientD}/recalculate-health`).set(bearer(root.token)).set(API_ORIGIN_HEADERS).send({});
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.health).toBe("GREEN");
    } finally {
      await db.delete(invoicesTable).where(inArray(invoicesTable.id, ids));
      await db.delete(clientsTable).where(inArray(clientsTable.id, [clientD]));
    }
  });

  it("an invoice becomes overdue at midnight in India", async () => {
    const clientE = await createClient();
    const ids = [await invoice(clientE, 100, "2031-03-12")];
    try {
      for (const [date, time, bucket] of [["2031-03-12", "23:59", "notDue"], ["2031-03-13", "00:01", "days1to30"]] as const) {
        setClock(date, time);
        const res = await as(root).get("/invoices/ageing");
        expect(res.status, JSON.stringify(res.body)).toBe(200);
        expect(res.body.asOf).toBe(date);
        expect(rowOf(res.body, clientE)).toMatchObject({ [bucket]: 100, outstanding: 100 });
      }
    } finally {
      vi.useRealTimers();
      await db.delete(invoicesTable).where(inArray(invoicesTable.id, ids));
      await db.delete(clientsTable).where(inArray(clientsTable.id, [clientE]));
    }
  });

  it("lists one client's invoices, which is what selecting a row does", async () => {
    const list = await get(`/api/invoices?clientId=${clientA}`);
    expect(list).toHaveLength(6);
  });
});
