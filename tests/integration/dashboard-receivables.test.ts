// The dashboard's money figures and overdue count agree with the finance summary and the ageing view, old rows included.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { eq, inArray } from "drizzle-orm";
import { db } from "@workspace/db";
import { clientsTable, invoicesTable, paymentsTable, usersTable } from "@workspace/db/schema";
import app from "../../artifacts/api-server/src/app";
import { addDays, todayIST } from "../../artifacts/api-server/src/lib/ist";
import { isReceivableOverdue, loadIssuedTaxInvoices } from "../../artifacts/api-server/src/lib/receivables";
import { bearer, createClient, createRoot, type SeededUser } from "../security/helpers";

let root: SeededUser;
let clientId: string;
const daysAgo = (n: number) => addDays(todayIST(), -n);

const get = async (url: string) => {
  const res = await request(app).get(url).set(bearer(root.token));
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
};
async function invoice(total: number, dueDate: string | null, status: string | null, paid = 0) {
  const [row] = await db.insert(invoicesTable)
    .values({ number: `DR-${crypto.randomUUID().slice(0, 12)}`, clientId, subtotal: total, total, dueDate } as any)
    .returning({ id: invoicesTable.id });
  await db.update(invoicesTable).set({ status } as any).where(eq(invoicesTable.id, row.id));
  if (paid) await db.insert(paymentsTable).values({ invoiceId: row.id, amount: paid });
  return row.id;
}
async function figures() {
  const [stats, summary, ageing, chart] = [
    await get("/api/dashboard/stats"), await get("/api/invoices/financial-summary"), await get("/api/invoices/ageing"), await get("/api/dashboard/revenue-chart"),
  ];
  const overdueInvoices = (await loadIssuedTaxInvoices()).filter((i) => isReceivableOverdue(i)).length;
  return { stats, summary, ageing, overdueInvoices, chartNow: chart.at(-1).amount as number };
}
/** Every figure the screens share is the same number. */
function expectAgreement(f: Awaited<ReturnType<typeof figures>>) {
  expect(f.stats.invoiceAnalytics.overdue).toBe(f.overdueInvoices);
  expect(f.stats.outstandingRevenue).toBeCloseTo(f.summary.outstanding, 2);
  expect(f.stats.outstandingRevenue).toBeCloseTo(f.ageing.totals.outstanding, 2);
  expect(f.stats.revenueCollected.totalCollected).toBeCloseTo(f.summary.totalCollected, 2);
}

beforeAll(async () => {
  root = await createRoot();
  clientId = await createClient();
});

afterAll(async () => {
  const ids = (await db.select({ id: invoicesTable.id }).from(invoicesTable).where(eq(invoicesTable.clientId, clientId))).map((i) => i.id);
  if (ids.length) {
    await db.delete(paymentsTable).where(inArray(paymentsTable.invoiceId, ids));
    await db.delete(invoicesTable).where(inArray(invoicesTable.id, ids));
  }
  await db.delete(clientsTable).where(eq(clientsTable.id, clientId));
  await db.delete(usersTable).where(eq(usersTable.id, root.id)).catch(() => {});
});

describe("dashboard and finance summary", () => {
  it("agree on overdue, outstanding and collected, also for old or imported rows", async () => {
    const before = await figures();
    expectAgreement(before);

    // Labelled Paid without recorded money, 35 days late: overdue, and not also counted as paid.
    await invoice(60, daysAgo(35), "PAID");
    // Due dates that are not real dates are not guessed at, and are no deadline either.
    const unreadable = [await invoice(110, "15/11/2026", "SENT"), await invoice(44, "2026-1-5", "SENT")];
    // A payment on a draft is not collected money; an invoice without a status is an issued one.
    await invoice(100, null, "DRAFT", 30);
    await invoice(21, null, null, 1);

    const after = await figures();
    expectAgreement(after);
    expect(after.stats.invoiceAnalytics.overdue - before.stats.invoiceAnalytics.overdue).toBe(1);
    expect(after.stats.invoiceAnalytics.paid - before.stats.invoiceAnalytics.paid).toBe(0);
    expect(after.stats.invoiceAnalytics.sent - before.stats.invoiceAnalytics.sent).toBe(2);
    expect(after.stats.outstandingRevenue - before.stats.outstandingRevenue).toBeCloseTo(60 + 110 + 44 + 20, 2);
    expect(after.stats.revenueCollected.totalCollected - before.stats.revenueCollected.totalCollected).toBeCloseTo(1, 2);
    expect(after.stats.revenueCollected.currentMonth - before.stats.revenueCollected.currentMonth).toBeCloseTo(1, 2);
    expect(after.chartNow - before.chartNow).toBeCloseTo(1, 2);
    const deadlines = after.stats.upcomingDeadlines.map((d: any) => d.id);
    for (const id of unreadable) expect(deadlines).not.toContain(`invoice-${id}`);
  });
});
