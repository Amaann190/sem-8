import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { and, eq, sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { clientsTable, invoicesTable } from "@workspace/db/schema";
import app from "../../artifacts/api-server/src/app";
import { getTestAdmin } from "../test-helper";
import { bearer, createUser } from "../security/helpers";
import { convertFloatColumnToNumeric } from "../../artifacts/api-server/src/lib/financeSchema";

const COMPANY = {
  legalName: "Finance Test Agency Pvt Ltd",
  address: "1 Test Road",
  city: "Mumbai",
  state: "Maharashtra",
  stateCode: "27",
  pincode: "400001",
  gstin: "27AAAAA0000A1Z5",
  pan: "AAAAA0000A",
  email: "billing@finance-test.example",
  phone: "9999999999",
  website: "https://finance-test.example",
  logoUrl: "",
  bankName: "Test Bank",
  bankAccountName: "Finance Test Agency",
  bankAccountNumber: "123456789012",
  ifsc: "HDFC0001234",
  upiId: "finance@testbank",
};

let token: string;
let originalCompany: Record<string, string> = {};
let mhClientId: string;
let kaClientId: string;

const api = {
  get: (url: string) => request(app).get(url).set(bearer(token)),
  post: (url: string, body: any = {}) => request(app).post(url).set(bearer(token)).send(body),
  patch: (url: string, body: any = {}) => request(app).patch(url).set(bearer(token)).send(body),
  put: (url: string, body: any = {}) => request(app).put(url).set(bearer(token)).send(body),
  del: (url: string) => request(app).delete(url).set(bearer(token)),
};

async function newClient(state: string, extra: Record<string, any> = {}) {
  const [row] = await db
    .insert(clientsTable)
    .values({ companyName: `Fin Test ${crypto.randomUUID().slice(0, 8)}`, state, status: "ACTIVE", ...extra } as any)
    .returning({ id: clientsTable.id });
  return row.id;
}

beforeAll(async () => {
  token = (await getTestAdmin()).token;
  const before = await api.get("/api/settings/company");
  originalCompany = before.body;
  const saved = await api.put("/api/settings/company", COMPANY);
  expect(saved.status).toBe(200);
  mhClientId = await newClient("Maharashtra");
  kaClientId = await newClient("Karnataka");
});

afterAll(async () => {
  // Put the issuer details back the way they were.
  await api.put("/api/settings/company", originalCompany);
});

describe("settings/company contract", () => {
  it("returns all 17 string fields", async () => {
    const res = await api.get("/api/settings/company");
    expect(res.status).toBe(200);
    for (const key of Object.keys(COMPANY)) expect(typeof res.body[key]).toBe("string");
    expect(Object.keys(res.body).sort()).toEqual(Object.keys(COMPANY).sort());
    expect(res.body.gstin).toBe(COMPANY.gstin);
    expect(res.body.ifsc).toBe(COMPANY.ifsc);
  });

  it("leaves absent keys unchanged and clears a key sent as an empty string", async () => {
    const res = await api.put("/api/settings/company", { upiId: "" });
    expect(res.status).toBe(200);
    expect(res.body.upiId).toBe("");
    expect(res.body.bankName).toBe(COMPANY.bankName);
    await api.put("/api/settings/company", { upiId: COMPANY.upiId });
  });

  it("rejects a malformed GSTIN, IFSC and a state code that contradicts the GSTIN", async () => {
    expect((await api.put("/api/settings/company", { gstin: "NOT-A-GSTIN" })).status).toBe(400);
    expect((await api.put("/api/settings/company", { ifsc: "bad" })).status).toBe(400);
    expect((await api.put("/api/settings/company", { stateCode: "29" })).status).toBe(400);
  });

  it("needs settings.update to write", async () => {
    const user = await createUser({ systemRole: "EDITOR" });
    const res = await request(app).put("/api/settings/company").set(bearer(user.token)).send({ legalName: "Hacked" });
    expect(res.status).toBe(403);
    expect((await api.get("/api/settings/company")).body.legalName).toBe(COMPANY.legalName);
  });
});

describe("server computed totals", () => {
  it("ignores client totals, honours 0% tax and applies the discount before tax (intra-state)", async () => {
    const res = await api.post("/api/invoices", {
      clientId: mhClientId,
      invoiceDate: "2026-06-10",
      status: "DRAFT",
      discount: 100,
      discountType: "FIXED",
      subtotal: 1,
      taxAmount: 1,
      total: 1,
      lineItems: [
        { description: "Design", qty: 1, unitPrice: 600, taxPercent: 18, amount: 5, total: 5 },
        { description: "Printing", qty: 1, unitPrice: 300, taxPercent: 5 },
        { description: "Stamp duty", qty: 1, unitPrice: 100, taxPercent: 0 },
      ],
    });
    expect(res.status).toBe(201);
    expect(res.body.subtotal).toBe(1000);
    expect(res.body.discountAmount).toBe(100);
    // shares 60 / 30 / 10 -> taxable 540 / 270 / 90 -> tax 97.2 + 13.5 + 0
    expect(res.body.taxAmount).toBe(110.7);
    expect(res.body.total).toBe(1010.7);
    expect(res.body.gstType).toBe("CGST_SGST");
    expect(res.body.cgstAmount + res.body.sgstAmount).toBeCloseTo(110.7, 2);
    expect(res.body.igstAmount).toBe(0);
    expect(res.body.financialYear).toBe("2026-27");
    // JSON numbers on the wire, not strings
    expect(typeof res.body.total).toBe("number");
  });

  it("charges IGST for another state", async () => {
    const res = await api.post("/api/invoices", {
      clientId: kaClientId,
      invoiceDate: "2026-06-10",
      lineItems: [{ description: "Retainer", qty: 2, unitPrice: 500, taxPercent: 18 }],
    });
    expect(res.status).toBe(201);
    expect(res.body.gstType).toBe("IGST");
    expect(res.body.igstAmount).toBe(180);
    expect(res.body.cgstAmount).toBe(0);
    expect(res.body.total).toBe(1180);
  });

  it("recomputes a draft's totals on update and rejects negative amounts", async () => {
    const created = await api.post("/api/invoices", {
      clientId: mhClientId,
      lineItems: [{ description: "A", qty: 1, unitPrice: 100, taxPercent: 18 }],
    });
    const updated = await api.patch(`/api/invoices/${created.body.id}`, {
      lineItems: [{ description: "A", qty: 1, unitPrice: 100, taxPercent: 0 }],
      total: 999999,
    });
    expect(updated.status).toBe(200);
    expect(updated.body.total).toBe(100);
    expect(updated.body.taxAmount).toBe(0);
    const bad = await api.patch(`/api/invoices/${created.body.id}`, { lineItems: [{ description: "A", qty: 1, unitPrice: -1 }] });
    expect(bad.status).toBe(400);
  });

  it("computes quotation and purchase order totals the same way", async () => {
    const q = await api.post("/api/quotations", {
      clientId: mhClientId,
      total: 5,
      lineItems: [
        { description: "A", qty: 1, unitPrice: 1000, taxPercent: 18 },
        { description: "B", qty: 1, unitPrice: 1000, taxPercent: 0 },
      ],
    });
    expect(q.status).toBe(201);
    expect(q.body.total).toBe(2180);
    expect(q.body.taxAmount).toBe(180);
    expect(q.body.number).toMatch(/^QT-/);

    const po = await api.post("/api/purchase-orders", {
      vendorGstin: "29BBBBB1111B1Z5",
      total: 5,
      lineItems: [{ description: "Props", qty: 4, unitPrice: 250, taxPercent: 12 }],
    });
    expect(po.status).toBe(201);
    expect(po.body.total).toBe(1120);
    expect(po.body.igstAmount).toBe(120);
    expect(po.body.itcEligible).toBe("false");
    expect(po.body.status).toBe("DRAFT");
  });
});

describe("invoice numbering", () => {
  it("allocates distinct numbers for five simultaneous creates in one financial year", async () => {
    const responses = await Promise.all(
      Array.from({ length: 5 }, () =>
        api.post("/api/invoices", {
          clientId: mhClientId,
          invoiceDate: "2033-05-10",
          lineItems: [{ description: "Parallel", qty: 1, unitPrice: 10, taxPercent: 18 }],
        }),
      ),
    );
    for (const r of responses) expect(r.status).toBe(201);
    const numbers = responses.map((r) => r.body.number);
    expect(new Set(numbers).size).toBe(5);
    expect(new Set(responses.map((r) => r.body.financialYear))).toEqual(new Set(["2033-34"]));

    const dupes = await db.execute(sql`SELECT financial_year, number, COUNT(*) AS n FROM invoices WHERE number IS NOT NULL GROUP BY 1, 2 HAVING COUNT(*) > 1`);
    expect(dupes.rows).toHaveLength(0);
  });

  it("rejects a requested number that is taken (409) and keeps the first one", async () => {
    const first = await api.post("/api/invoices", { clientId: mhClientId, invoiceDate: "2034-05-10", number: "7777", lineItems: [{ description: "x", qty: 1, unitPrice: 1 }] });
    expect(first.status).toBe(201);
    expect(first.body.number).toBe("7777");
    const second = await api.post("/api/invoices", { clientId: mhClientId, invoiceDate: "2034-05-12", number: "7777", lineItems: [{ description: "x", qty: 1, unitPrice: 1 }] });
    expect(second.status).toBe(409);
    expect(second.body.code).toBe("NUMBER_TAKEN");
  });

  it("the same number is allowed in a different financial year", async () => {
    const other = await api.post("/api/invoices", { clientId: mhClientId, invoiceDate: "2035-05-10", number: "7777", lineItems: [{ description: "x", qty: 1, unitPrice: 1 }] });
    expect(other.status).toBe(201);
    expect(other.body.number).toBe("7777");
  });

  it("never reuses the number of a deleted draft", async () => {
    const a = await api.post("/api/invoices", { clientId: mhClientId, invoiceDate: "2036-05-10", lineItems: [{ description: "x", qty: 1, unitPrice: 1 }] });
    expect((await api.del(`/api/invoices/${a.body.id}`)).status).toBe(204);
    const b = await api.post("/api/invoices", { clientId: mhClientId, invoiceDate: "2036-05-10", lineItems: [{ description: "x", qty: 1, unitPrice: 1 }] });
    expect(b.body.number).not.toBe(a.body.number);
  });
});

describe("monthly retainer generation", () => {
  it("creates one invoice per client and month, however many times (or how concurrently) it runs", async () => {
    const clientId = await newClient("Maharashtra", { monthlyRetainer: 10000 });
    const month = "2026-05";
    const runs = await Promise.all([
      api.post("/api/invoices/generate-retainers", { month }),
      api.post("/api/invoices/generate-retainers", { month }),
    ]);
    for (const r of runs) expect([200, 201]).toContain(r.status);
    const third = await api.post("/api/invoices/generate-retainers", { month });
    expect([200, 201]).toContain(third.status);

    const rows = await db.select().from(invoicesTable).where(and(eq(invoicesTable.clientId, clientId), eq(invoicesTable.retainerPeriod, month)));
    expect(rows).toHaveLength(1);
    expect(rows[0].subtotal).toBe(10000);
    expect(rows[0].taxAmount).toBe(1800);
    expect(rows[0].total).toBe(11800);
    expect(rows[0].status).toBe("DRAFT");
    expect(Array.isArray(rows[0].lineItems)).toBe(true);

    const next = await api.post("/api/invoices/generate-retainers", { month: "2026-06" });
    expect([200, 201]).toContain(next.status);
    const both = await db.select().from(invoicesTable).where(eq(invoicesTable.clientId, clientId));
    expect(both).toHaveLength(2);
  });

  it("rejects a malformed month", async () => {
    expect((await api.post("/api/invoices/generate-retainers", { month: "May" })).status).toBe(400);
  });
});

describe("issued invoices", () => {
  async function issued() {
    const res = await api.post("/api/invoices", {
      clientId: mhClientId,
      status: "SENT",
      invoiceDate: "2026-07-01",
      lineItems: [{ description: "Issued work", qty: 1, unitPrice: 1000, taxPercent: 18 }],
    });
    expect(res.status).toBe(201);
    return res.body;
  }

  it("cannot be deleted (409) and stays in the list", async () => {
    const inv = await issued();
    const res = await api.del(`/api/invoices/${inv.id}`);
    expect(res.status).toBe(409);
    const list = await api.get("/api/invoices");
    expect(list.body.some((i: any) => i.id === inv.id)).toBe(true);
  });

  it("cannot have its line items or tax-relevant fields edited, but notes and due date can change", async () => {
    const inv = await issued();
    const lines = await api.patch(`/api/invoices/${inv.id}`, { lineItems: [{ description: "Issued work", qty: 1, unitPrice: 1, taxPercent: 18 }] });
    expect(lines.status).toBe(409);
    const client = await api.patch(`/api/invoices/${inv.id}`, { clientId: kaClientId });
    expect(client.status).toBe(409);
    const discount = await api.patch(`/api/invoices/${inv.id}`, { discount: 500 });
    expect(discount.status).toBe(409);
    const notes = await api.patch(`/api/invoices/${inv.id}`, { notes: "Thanks", dueDate: "2026-08-15" });
    expect(notes.status).toBe(200);
    expect(notes.body.notes).toBe("Thanks");
    expect(notes.body.total).toBe(1180);
  });

  it("can be cancelled, needs a reason, and the number is kept", async () => {
    const inv = await issued();
    expect((await api.post(`/api/invoices/${inv.id}/cancel`, {})).status).toBe(400);
    const res = await api.post(`/api/invoices/${inv.id}/cancel`, { reason: "Raised against the wrong client" });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("CANCELLED");
    expect(res.body.cancelReason).toBe("Raised against the wrong client");
    expect(res.body.number).toBe(inv.number);
    expect((await api.post(`/api/invoices/${inv.id}/cancel`, { reason: "again" })).status).toBe(409);
  });

  it("a draft is soft deleted and disappears from lists", async () => {
    const draft = await api.post("/api/invoices", { clientId: mhClientId, lineItems: [{ description: "Draft", qty: 1, unitPrice: 10 }] });
    expect((await api.del(`/api/invoices/${draft.body.id}`)).status).toBe(204);
    expect((await api.get(`/api/invoices/${draft.body.id}`)).status).toBe(404);
    const list = await api.get("/api/invoices");
    expect(list.body.some((i: any) => i.id === draft.body.id)).toBe(false);
    const [row] = await db.select().from(invoicesTable).where(eq(invoicesTable.id, draft.body.id));
    expect(row.deletedAt).not.toBeNull();
  });

  it("cannot be issued without a client or without lines", async () => {
    const noLines = await api.post("/api/invoices", { clientId: mhClientId, status: "SENT", lineItems: [] });
    expect(noLines.status).toBe(400);
    const noClient = await api.post("/api/invoices", { status: "SENT", lineItems: [{ description: "x", qty: 1, unitPrice: 5 }] });
    expect(noClient.status).toBe(400);
  });

  it("a client with unpaid issued invoices cannot be deleted; a clean one is soft deleted", async () => {
    const clientId = await newClient("Maharashtra");
    const inv = await api.post("/api/invoices", { clientId, status: "SENT", lineItems: [{ description: "x", qty: 1, unitPrice: 100 }] });
    expect(inv.status).toBe(201);
    expect((await api.del(`/api/clients/${clientId}`)).status).toBe(409);
    await api.post(`/api/invoices/${inv.body.id}/cancel`, { reason: "closing the account" });
    expect((await api.del(`/api/clients/${clientId}`)).status).toBe(204);
    const [row] = await db.select().from(clientsTable).where(eq(clientsTable.id, clientId));
    expect(row.deletedAt).not.toBeNull();
    expect((await api.get(`/api/clients/${clientId}`)).status).toBe(404);
  });
});

describe("payments", () => {
  it("derives paid state from payments, blocks overpayment and recomputes when one is reversed", async () => {
    const inv = await api.post("/api/invoices", {
      clientId: mhClientId,
      status: "SENT",
      lineItems: [{ description: "Pay me", qty: 1, unitPrice: 1000, taxPercent: 18 }],
    });
    const id = inv.body.id;

    const over = await api.post(`/api/invoices/${id}/payments`, { amount: 2000 });
    expect(over.status).toBe(409);

    const part = await api.post(`/api/invoices/${id}/payments`, { amount: 500, tdsAmount: 0 });
    expect(part.status).toBe(201);
    expect(part.body.paymentStatus).toBe("PARTIALLY_PAID");
    expect(part.body.remaining).toBe(680);

    const rest = await api.post(`/api/invoices/${id}/payments`, { amount: 600, tdsAmount: 80 });
    expect(rest.status).toBe(201);
    expect(rest.body.status).toBe("PAID");
    expect(rest.body.remaining).toBe(0);

    const detail = await api.get(`/api/invoices/${id}`);
    expect(detail.body.paidAmount).toBe(1180);
    expect(detail.body.balanceDue).toBe(0);
    expect(detail.body.paidAt).toBeTruthy();

    const reversed = await api.del(`/api/invoices/${id}/payments/${rest.body.payment.id}`);
    expect(reversed.status).toBe(200);
    expect(reversed.body.status).toBe("SENT");
    expect(reversed.body.remaining).toBe(680);
  });

  it("does not accept payments on drafts or cancelled invoices", async () => {
    const draft = await api.post("/api/invoices", { clientId: mhClientId, lineItems: [{ description: "x", qty: 1, unitPrice: 100 }] });
    expect((await api.post(`/api/invoices/${draft.body.id}/payments`, { amount: 10 })).status).toBe(409);
  });

  it("marking an invoice delayed twice counts once against the client", async () => {
    const clientId = await newClient("Maharashtra");
    const inv = await api.post("/api/invoices", { clientId, status: "SENT", lineItems: [{ description: "x", qty: 1, unitPrice: 100 }] });
    await api.patch(`/api/invoices/${inv.body.id}/payment`, { paymentStatus: "DELAYED_PAYMENT", delayedDays: 5 });
    await api.patch(`/api/invoices/${inv.body.id}/payment`, { paymentStatus: "DELAYED_PAYMENT", delayedDays: 6 });
    const [client] = await db.select().from(clientsTable).where(eq(clientsTable.id, clientId));
    expect(client.delayCount).toBe("1");
  });
});

describe("GST summary", () => {
  const PERIOD = "2030-06";

  async function invoice(body: Record<string, any>) {
    const res = await api.post("/api/invoices", {
      clientId: mhClientId,
      invoiceDate: "2030-06-10",
      lineItems: [{ description: "GST test", qty: 1, unitPrice: 1000, taxPercent: 18 }],
      ...body,
    });
    expect(res.status).toBe(201);
    return res.body;
  }

  async function purchaseOrder(opts: { status: "DRAFT" | "RECEIVED"; itc: boolean }) {
    const created = await api.post("/api/purchase-orders", {
      orderDate: "2030-06-05",
      vendorGstin: "29BBBBB1111B1Z5",
      lineItems: [{ description: "Props", qty: 1, unitPrice: 500, taxPercent: 18 }],
    });
    expect(created.status).toBe(201);
    if (opts.status === "RECEIVED") {
      const ordered = await api.patch(`/api/purchase-orders/${created.body.id}`, { status: "ORDERED" });
      expect(ordered.status).toBe(200);
      const received = await api.patch(`/api/purchase-orders/${created.body.id}/receipt`, { receiptDate: "2030-06-15", itcEligible: opts.itc });
      expect(received.status).toBe(200);
      expect(received.body.status).toBe("RECEIVED");
    }
    return created.body;
  }

  it("counts only issued, non-cancelled invoices and only received ITC-eligible purchase orders", async () => {
    await invoice({ status: "SENT" });
    await invoice({ status: "DRAFT" });
    const toCancel = await invoice({ status: "SENT" });
    expect((await api.post(`/api/invoices/${toCancel.id}/cancel`, { reason: "test cancel" })).status).toBe(200);
    const proforma = await api.post("/api/invoices", {
      clientId: mhClientId, invoiceType: "PROFORMA", status: "SENT", invoiceDate: "2030-06-11",
      lineItems: [{ description: "Proforma", qty: 1, unitPrice: 1000 }],
    });
    expect(proforma.status).toBe(201);
    await invoice({ status: "SENT", invoiceDate: "2030-07-02" }); // another month

    await purchaseOrder({ status: "RECEIVED", itc: true });
    await purchaseOrder({ status: "RECEIVED", itc: false });
    await purchaseOrder({ status: "DRAFT", itc: true });

    const res = await api.get(`/api/gst/summary?period=${PERIOD}`);
    expect(res.status).toBe(200);
    expect(res.body.period).toBe(PERIOD);
    expect(res.body.from).toBe("2030-06-01");
    expect(res.body.to).toBe("2030-06-30");
    expect(res.body.output.count).toBe(1);
    expect(res.body.output.taxable).toBe(1000);
    expect(res.body.output.cgst).toBe(90);
    expect(res.body.output.sgst).toBe(90);
    expect(res.body.output.igst).toBe(0);
    expect(res.body.output.total).toBe(180);
    expect(res.body.itc.count).toBe(1);
    expect(res.body.itc.taxable).toBe(500);
    expect(res.body.itc.igst).toBe(90);
    expect(res.body.itc.total).toBe(90);
    expect(res.body.net).toEqual({ cgst: 90, sgst: 90, igst: -90, total: 90 });
  });

  it("supports quarters and rejects a bad period", async () => {
    const q = await api.get("/api/gst/summary?period=2030-Q1");
    expect(q.status).toBe(200);
    expect(q.body.from).toBe("2030-04-01");
    expect(q.body.to).toBe("2030-06-30");
    expect(q.body.output.count).toBe(1);
    // Indian financial-year quarters: YYYY is the FY start year.
    const q4 = await api.get("/api/gst/summary?period=2026-Q4");
    expect(q4.body.from).toBe("2027-01-01");
    expect(q4.body.to).toBe("2027-03-31");
    const q1 = await api.get("/api/gst/summary?period=2026-Q1");
    expect(q1.body.from).toBe("2026-04-01");
    expect(q1.body.to).toBe("2026-06-30");
    expect((await api.get("/api/gst/summary?period=June")).status).toBe(400);
  });

  it("defaults to the current month", async () => {
    const res = await api.get("/api/gst/summary");
    expect(res.status).toBe(200);
    expect(res.body.period).toMatch(/^\d{4}-\d{2}$/);
  });
});

describe("purchase orders and quotations", () => {
  it("a purchase order cannot be received while a draft, and is soft deleted", async () => {
    const po = await api.post("/api/purchase-orders", { lineItems: [{ description: "x", qty: 1, unitPrice: 10 }] });
    expect((await api.patch(`/api/purchase-orders/${po.body.id}/receipt`, {})).status).toBe(409);
    expect((await api.del(`/api/purchase-orders/${po.body.id}`)).status).toBe(204);
    expect((await api.get(`/api/purchase-orders/${po.body.id}`)).status).toBe(404);
  });

  it("converting a quotation twice is refused and creates one invoice", async () => {
    const q = await api.post("/api/quotations", { clientId: mhClientId, lineItems: [{ description: "Q", qty: 1, unitPrice: 1000, taxPercent: 18 }] });
    const first = await api.post(`/api/quotations/${q.body.id}/convert-to-invoice`);
    expect(first.status).toBe(201);
    expect(first.body.total).toBe(1180);
    expect(first.body.invoiceType).toBe("TAX_INVOICE");
    const second = await api.post(`/api/quotations/${q.body.id}/convert-to-invoice`);
    expect(second.status).toBe(409);
  });
});

describe("numeric migration helper", () => {
  it("converts a float column to numeric(14,2) once and leaves a numeric column alone", async () => {
    await db.execute(sql`DROP TABLE IF EXISTS fin_migration_scratch`);
    await db.execute(sql`CREATE TABLE fin_migration_scratch (id serial primary key, amount double precision)`);
    await db.execute(sql`INSERT INTO fin_migration_scratch (amount) VALUES (1234.5), (0.1), (99999.995), (NULL)`);
    expect(await convertFloatColumnToNumeric("fin_migration_scratch", "amount")).toBe(true);
    expect(await convertFloatColumnToNumeric("fin_migration_scratch", "amount")).toBe(false);
    const rows = await db.execute(sql`SELECT amount::text AS a FROM fin_migration_scratch ORDER BY id`);
    expect((rows.rows as any[]).map((r) => r.a)).toEqual(["1234.50", "0.10", "100000.00", null]);
    await db.execute(sql`DROP TABLE fin_migration_scratch`);
  });

  it("the money columns of the live schema are numeric", async () => {
    const res = await db.execute(sql`
      SELECT table_name, column_name, data_type FROM information_schema.columns
      WHERE table_schema = current_schema() AND data_type IN ('real', 'double precision')
        AND ((table_name = 'invoices' AND column_name IN ('subtotal', 'tax_amount', 'total', 'discount'))
          OR (table_name = 'payments' AND column_name IN ('amount', 'tds_amount'))
          OR (table_name = 'quotations' AND column_name IN ('subtotal', 'total'))
          OR (table_name = 'purchase_orders' AND column_name IN ('subtotal', 'total'))
          OR (table_name = 'clients' AND column_name = 'monthly_retainer'))`);
    expect(res.rows).toHaveLength(0);
  });
});
