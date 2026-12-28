// Finance bugs found while preparing the viva: lead conversion's proforma, draft place of supply, clearing fields,
// cancelled retainers, locked quotations / purchase orders, and the GST split of a purchase order.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@workspace/db";
import { clientsTable, employeeExpensesTable, invoicesTable, leadsTable, vendorsTable } from "@workspace/db/schema";
import app from "../../artifacts/api-server/src/app";
import { getTestAdmin } from "../test-helper";
import { bearer } from "../security/helpers";

let token: string;
let originalCompany: Record<string, string> = {};

const api = {
  get: (url: string) => request(app).get(url).set(bearer(token)),
  post: (url: string, body: any = {}) => request(app).post(url).set(bearer(token)).send(body),
  patch: (url: string, body: any = {}) => request(app).patch(url).set(bearer(token)).send(body),
  put: (url: string, body: any = {}) => request(app).put(url).set(bearer(token)).send(body),
  del: (url: string) => request(app).delete(url).set(bearer(token)),
};

const LINES = [{ description: "Design", qty: 1, unitPrice: 1000, taxPercent: 18 }];

async function newClient(extra: Record<string, any> = {}) {
  const [row] = await db.insert(clientsTable)
    .values({ companyName: `Viva Fin ${crypto.randomUUID().slice(0, 8)}`, state: "Maharashtra", status: "ACTIVE", ...extra } as any)
    .returning({ id: clientsTable.id });
  return row.id;
}

async function ok(res: any, status = 200) {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  return res.body;
}

beforeAll(async () => {
  token = (await getTestAdmin()).token;
  originalCompany = (await api.get("/api/settings/company")).body;
  await ok(await api.put("/api/settings/company", { legalName: "Viva Agency", state: "Maharashtra", stateCode: "27", gstin: "27AAAAA0000A1Z5" }));
});

afterAll(async () => {
  await api.put("/api/settings/company", originalCompany);
});

describe("lead conversion", () => {
  it("creates a proforma for the month, which retainer generation does not bill again", async () => {
    const lead = await ok(await api.post("/api/leads", { title: "Viva lead", companyName: "Viva Lead Co", value: 5000 }), 201);
    const converted = await ok(await api.post(`/api/leads/${lead.id}/convert`, { monthlyRetainer: 5000, createDocument: "INVOICE", createProject: false }));
    expect(converted.document.invoiceType).toBe("PROFORMA");
    expect(converted.document.number).toMatch(/^PI-/);
    expect([200, 201]).toContain((await api.post("/api/invoices/generate-retainers", {})).status);
    const invoices = await db.select().from(invoicesTable).where(and(eq(invoicesTable.clientId, converted.client.id), isNull(invoicesTable.deletedAt)));
    expect(invoices).toHaveLength(1);
    await db.update(clientsTable).set({ status: "INACTIVE" }).where(eq(clientsTable.id, converted.client.id));
    await db.delete(leadsTable).where(eq(leadsTable.id, lead.id));
  });
});

describe("retainers", () => {
  it("charges a client expense once, without marking the employee as paid", async () => {
    const admin = await getTestAdmin();
    const clientId = await newClient({ monthlyRetainer: 1000 });
    const [exp] = await db.insert(employeeExpensesTable).values({
      userId: admin.id, clientId, category: "TRAVEL", description: "Viva cab", spendDate: "2041-04-02", amount: 300, taxableAmount: 300, status: "APPROVED",
    } as any).returning();
    const expense = async () => (await db.select().from(employeeExpensesTable).where(eq(employeeExpensesTable.id, exp.id)))[0];
    const live = async () => db.select().from(invoicesTable).where(and(eq(invoicesTable.clientId, clientId), isNull(invoicesTable.deletedAt)));
    const subtotal = async (id: string) => Number((await ok(await api.get(`/api/invoices/${id}`))).subtotal);

    await api.post("/api/invoices/generate-retainers", { month: "2041-04" });
    const [draft] = await live();
    expect(await expense()).toMatchObject({ status: "APPROVED", reimbursedAt: null, billedInvoiceId: draft.id });
    expect(await subtotal(draft.id)).toBe(1300);
    expect((await api.del(`/api/expenses/${exp.id}`)).status).toBe(404);

    // Deleting the draft makes the expense chargeable again, even when the employee was paid in between.
    await ok(await api.del(`/api/invoices/${draft.id}`), 204);
    expect((await expense()).billedInvoiceId).toBeNull();
    await db.update(employeeExpensesTable).set({ status: "REIMBURSED" }).where(eq(employeeExpensesTable.id, exp.id));
    await api.post("/api/invoices/generate-retainers", { month: "2041-04" });
    const [again] = await live();
    expect(await subtotal(again.id)).toBe(1300);
    await api.post("/api/invoices/generate-retainers", { month: "2041-05" });
    const next = (await live()).find((i) => i.id !== again.id)!;
    expect(await subtotal(next.id)).toBe(1000);
    await db.update(clientsTable).set({ status: "INACTIVE" }).where(eq(clientsTable.id, clientId));
  });

  it("can bill a month again after its invoice was cancelled", async () => {
    const clientId = await newClient({ monthlyRetainer: 1000 });
    const month = "2041-03";
    const mine = async () => db.select().from(invoicesTable).where(eq(invoicesTable.clientId, clientId));
    await api.post("/api/invoices/generate-retainers", { month });
    const [first] = await mine();
    await ok(await api.patch(`/api/invoices/${first.id}`, { status: "SENT" }));
    await ok(await api.post(`/api/invoices/${first.id}/cancel`, { reason: "wrong amount" }));
    await api.post("/api/invoices/generate-retainers", { month });
    const rows = await mine();
    expect(rows).toHaveLength(2);
    expect(rows.filter((r) => r.status === "DRAFT")).toHaveLength(1);
    await db.update(clientsTable).set({ status: "INACTIVE" }).where(eq(clientsTable.id, clientId));
  });
});

describe("draft invoices", () => {
  it("takes the new place of supply and drops the old client's details; blank fields are removed", async () => {
    const registered = await newClient({ gstin: "27BBBBB1111B1Z5" });
    const unregistered = await newClient({ state: "Karnataka" });
    const draft = await ok(await api.post("/api/invoices", {
      clientId: registered, clientState: "Maharashtra", clientGstin: "27BBBBB1111B1Z5", dueDate: "2041-05-20",
      invoiceDate: "2041-05-01", notes: "old note", lineItems: LINES,
    }), 201);
    expect(draft.gstType).toBe("CGST_SGST");

    const moved = await ok(await api.patch(`/api/invoices/${draft.id}`, { clientState: "Karnataka", lineItems: LINES }));
    expect(moved.placeOfSupply).toBe("Karnataka");
    expect(moved.gstType).toBe("IGST");

    const switched = await ok(await api.patch(`/api/invoices/${draft.id}`, { clientId: unregistered, notes: null, dueDate: null, lineItems: LINES }));
    expect(switched.clientGstin).toBeNull();
    expect(switched.placeOfSupply).toBe("Karnataka");
    expect(switched.notes).toBeNull();
    expect(switched.dueDate).toBeNull();
  });

  it("a draft proforma with nothing on it cannot become a tax invoice", async () => {
    const empty = await ok(await api.post("/api/invoices", { invoiceType: "PROFORMA", lineItems: [] }), 201);
    expect((await api.post(`/api/invoices/${empty.id}/convert-to-tax-invoice`)).status).toBe(400);
  });
});

describe("converted quotations", () => {
  it("is locked while its invoice stands and free again when the draft is deleted", async () => {
    const clientId = await newClient();
    const quote = await ok(await api.post("/api/quotations", { clientId, clientAddress: "9 Viva Road", clientState: "Maharashtra", lineItems: [{ itemName: "Reel", qty: 1, unitPrice: 100 }] }), 201);
    const invoice = await ok(await api.post(`/api/quotations/${quote.id}/convert-to-invoice`), 201);
    expect(invoice.billingAddress).toBe("9 Viva Road");
    expect(invoice.clientState).toBe("Maharashtra");
    expect((await api.patch(`/api/quotations/${quote.id}`, { notes: "changed" })).status).toBe(409);
    expect((await api.del(`/api/quotations/${quote.id}`)).status).toBe(409);
    await ok(await api.del(`/api/invoices/${invoice.id}`), 204);
    const listed = (await ok(await api.get("/api/quotations"))).find((q: any) => q.id === quote.id);
    expect(listed.convertedInvoiceId).toBeNull();
    await ok(await api.post(`/api/quotations/${quote.id}/convert-to-invoice`), 201);
  });

  it("reads an abbreviated state the way the preview does", async () => {
    const quote = await ok(await api.post("/api/quotations", { clientState: "KA", lineItems: [{ itemName: "Reel", qty: 1, unitPrice: 100 }] }), 201);
    expect(quote.gstType).toBe("IGST");
  });
});

describe("purchase orders", () => {
  it("uses the vendor's state without a GSTIN, and recomputes the split when the bill adds one", async () => {
    const [vendor] = await db.insert(vendorsTable).values({ name: "Viva Vendor KA", state: "Karnataka" }).returning();
    const po = await ok(await api.post("/api/purchase-orders", { vendorId: vendor.id, vendorGstin: null, lineItems: LINES }), 201);
    expect(po.gstType).toBe("IGST");
    expect(po.vendorNameSnapshot).toBe("Viva Vendor KA");

    await ok(await api.patch(`/api/purchase-orders/${po.id}`, { status: "ORDERED" }));
    const received = await ok(await api.patch(`/api/purchase-orders/${po.id}/receipt`, { vendorGstin: "27CCCCC2222C1Z5" }));
    expect(received.gstType).toBe("CGST_SGST");
    expect(Number(received.cgstAmount)).toBe(90);
    expect(Number(received.igstAmount)).toBe(0);

    // A received order can only be cancelled.
    expect((await api.patch(`/api/purchase-orders/${po.id}`, { status: "SENT" })).status).toBe(409);
    expect((await api.patch(`/api/purchase-orders/${po.id}`, { orderDate: "2041-01-01" })).status).toBe(409);
    await ok(await api.patch(`/api/purchase-orders/${po.id}`, { status: "CANCELLED" }));
    await db.delete(vendorsTable).where(eq(vendorsTable.id, vendor.id)).catch(() => {});
  });
});

describe("lead stage", () => {
  it("keeps the stage date when the stage is unchanged, and locks a converted lead in Won", async () => {
    const lead = await ok(await api.post("/api/leads", { title: "Viva stage", companyName: "Viva Stage Co", stage: "CONTACTED" }), 201);
    const same = await ok(await api.patch(`/api/leads/${lead.id}`, { stage: "CONTACTED", title: "Viva stage 2" }));
    expect(same.stageChangedAt).toBe(lead.stageChangedAt);
    const moved = await ok(await api.patch(`/api/leads/${lead.id}`, { stage: "WON" }));
    expect(moved.stageChangedAt).not.toBe(lead.stageChangedAt);

    const converted = await ok(await api.post(`/api/leads/${lead.id}/convert`, { createProject: false, createDocument: "NONE" }));
    expect((await api.patch(`/api/leads/${lead.id}`, { stage: "LOST" })).status).toBe(409);
    await ok(await api.patch(`/api/leads/${lead.id}`, { stage: "WON", title: "Viva stage 3" }));
    await db.update(clientsTable).set({ status: "INACTIVE" }).where(eq(clientsTable.id, converted.client.id));
    await db.delete(leadsTable).where(eq(leadsTable.id, lead.id));
  });
});

describe("invoice totals", () => {
  it("counts overdue money as outstanding, and leaves drafts out of the invoice count", async () => {
    const summary = async () => ok(await api.get("/api/invoices/financial-summary"));
    const client = await ok(await api.post("/api/clients", { companyName: "Viva Totals Co", status: "ACTIVE" }), 201);
    const lineItems = [{ description: "Work", qty: 1, unitPrice: 1000, taxPercent: 0 }];
    const before = await summary();
    await ok(await api.post("/api/invoices", { clientId: client.id, status: "DRAFT", invoiceDate: "2025-01-05", dueDate: "2025-01-10", lineItems }), 201);
    await ok(await api.post("/api/invoices", { clientId: client.id, status: "SENT", invoiceDate: "2025-01-05", dueDate: "2025-01-10", lineItems }), 201);
    const after = await summary();
    expect(after.outstanding - before.outstanding).toBeCloseTo(1000, 2);
    expect(after.overdue - before.overdue).toBeCloseTo(1000, 2);
    expect(after.invoiceCount - before.invoiceCount).toBe(1);
  });
});
