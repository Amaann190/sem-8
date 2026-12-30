// Sales and finance routes check a JSON body with the schema from the spec before the handler runs. A wrong type is
// refused with the name of the field, what the screens send is still saved in full, and columns that only the server
// writes cannot be set through a body.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import ExcelJS from "exceljs";
import { eq, inArray } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  activityLogsTable,
  auditLogsTable,
  clientLifecycleEventsTable,
  clientsTable,
  employeeExpensesTable,
  invoicesTable,
  leadContactsTable,
  leadsTable,
  projectsTable,
  proposalItemsTable,
  proposalsTable,
  purchaseOrdersTable,
  quotationsTable,
  tasksTable,
  usersTable,
  vendorsTable,
} from "@workspace/db/schema";
import app from "../../artifacts/api-server/src/app";
import { API_ORIGIN_HEADERS, bearer, createRoot, createUser, type SeededUser } from "../security/helpers";

type Method = "post" | "patch";
type Json = Record<string, any>;

let root: SeededUser;
/** Files expenses and may manage them, so an input credit on an own expense is kept. */
let accountant: SeededUser;
/** Holds none of the sales and finance permissions. */
let outsider: SeededUser;

const leadIds: string[] = [];
const clientIds: string[] = [];
const vendorIds: string[] = [];
const proposalIds: string[] = [];
const invoiceIds: string[] = [];
const orderIds: string[] = [];
const expenseIds: string[] = [];

/** `body` undefined sends no body at all, as the approve button does. */
function call(method: Method, url: string, user: SeededUser | null, body?: unknown) {
  let req = request(app)[method](`/api${url}`).set(API_ORIGIN_HEADERS);
  if (user) req = req.set(bearer(user.token));
  return body === undefined ? req : req.send(body as object);
}

async function ok(method: Method, url: string, body?: unknown, status = 200, user = root): Promise<any> {
  const res = await call(method, url, user, body);
  expect(res.status, `${method} ${url}: ${JSON.stringify(res.body)}`).toBe(status);
  return res.body;
}

/** Every value that was sent is in the stored row. A blank text is stored as null, a day as a point in time. */
function expectStored(row: Json, sent: Json) {
  for (const [key, value] of Object.entries(sent)) {
    if (value === undefined) continue;
    const stored = row[key] instanceof Date ? row[key].toISOString().slice(0, 10) : row[key];
    expect({ [key]: stored ?? null }).toEqual({ [key]: value === "" ? null : value });
  }
}

const unique = () => crypto.randomUUID().slice(0, 8);
const LONG = "Line one\nLine two";
const GSTIN = "27ABCDE1234F1Z5";
const LINE = { description: "Reel", hsnSac: "998361", qty: 2.5, unitPrice: 1500.75, taxPercent: 18 };

const leadRow = async (id: string) => (await db.select().from(leadsTable).where(eq(leadsTable.id, id)))[0];
const clientRow = async (id: string) => (await db.select().from(clientsTable).where(eq(clientsTable.id, id)))[0];
const proposalRow = async (id: string) => (await db.select().from(proposalsTable).where(eq(proposalsTable.id, id)))[0];
const invoiceRow = async (id: string) => (await db.select().from(invoicesTable).where(eq(invoicesTable.id, id)))[0];
const orderRow = async (id: string) => (await db.select().from(purchaseOrdersTable).where(eq(purchaseOrdersTable.id, id)))[0];
const vendorRow = async (id: string) => (await db.select().from(vendorsTable).where(eq(vendorsTable.id, id)))[0];
const expenseRow = async (id: string) => (await db.select().from(employeeExpensesTable).where(eq(employeeExpensesTable.id, id)))[0];

async function newLead(values: Json = {}): Promise<string> {
  const lead = await ok("post", "/leads", { title: "Validation lead", companyName: `Validation Co ${unique()}`, value: 1000, ...values }, 201);
  leadIds.push(lead.id);
  return lead.id;
}
async function newClient(values: Json = {}): Promise<string> {
  const [row] = await db.insert(clientsTable).values({ companyName: `Validation Client ${unique()}`, ...values } as any).returning({ id: clientsTable.id });
  clientIds.push(row.id);
  return row.id;
}
async function newProposal(values: Json = {}): Promise<Json> {
  const proposal = await ok("post", "/proposals", { title: "Validation offer", ...values }, 201);
  proposalIds.push(proposal.id);
  return proposal;
}
async function newInvoice(values: Json = {}): Promise<string> {
  const invoice = await ok("post", "/invoices", { clientId: await newClient(), status: "SENT", lineItems: [LINE], ...values }, 201);
  invoiceIds.push(invoice.id);
  return invoice.id;
}
async function newOrder(values: Json = {}): Promise<string> {
  const order = await ok("post", "/purchase-orders", { status: "DRAFT", lineItems: [LINE], ...values }, 201);
  orderIds.push(order.id);
  return order.id;
}
async function newVendor(values: Json = {}): Promise<string> {
  const vendor = await ok("post", "/vendors", { name: `Validation Vendor ${unique()}`, ...values }, 201);
  vendorIds.push(vendor.id);
  return vendor.id;
}
async function newExpense(values: Json = {}): Promise<string> {
  const body = { category: "TRAVEL", description: "Validation cab", spendDate: "2026-01-15", amount: 500.25, ...values };
  const expense = await ok("post", "/expenses", body, 201, accountant);
  expenseIds.push(expense.id);
  return expense.id;
}

beforeAll(async () => {
  root = await createRoot();
  accountant = await createUser({ systemRole: "EMPLOYEE", allowedModules: ["expenses"], name: "Validation Accountant" });
  outsider = await createUser({ systemRole: "EMPLOYEE", allowedModules: [], name: "Validation Outsider" });
});

afterAll(async () => {
  const converted = leadIds.length ? await db.select({ id: leadsTable.convertedClientId }).from(leadsTable).where(inArray(leadsTable.id, leadIds)) : [];
  clientIds.push(...converted.flatMap((r) => r.id ?? []));
  const clients = [...new Set(clientIds)];

  await db.delete(employeeExpensesTable).where(inArray(employeeExpensesTable.id, expenseIds));
  await db.delete(purchaseOrdersTable).where(inArray(purchaseOrdersTable.id, orderIds));
  await db.delete(vendorsTable).where(inArray(vendorsTable.id, vendorIds));
  await db.delete(proposalsTable).where(inArray(proposalsTable.id, proposalIds));
  await db.delete(quotationsTable).where(inArray(quotationsTable.clientId, clients));
  await db.delete(invoicesTable).where(inArray(invoicesTable.id, invoiceIds));
  await db.delete(invoicesTable).where(inArray(invoicesTable.clientId, clients));
  const projects = (await db.select({ id: projectsTable.id }).from(projectsTable).where(inArray(projectsTable.clientId, clients))).map((p) => p.id);
  await db.delete(tasksTable).where(inArray(tasksTable.projectId, projects));
  await db.delete(projectsTable).where(inArray(projectsTable.id, projects));
  await db.delete(leadContactsTable).where(inArray(leadContactsTable.leadId, leadIds));
  await db.delete(leadsTable).where(inArray(leadsTable.id, leadIds));
  await db.delete(activityLogsTable).where(inArray(activityLogsTable.clientId, clients));
  await db.delete(clientLifecycleEventsTable).where(inArray(clientLifecycleEventsTable.clientId, clients));
  await db.delete(clientsTable).where(inArray(clientsTable.id, clients));
  const users = [root, accountant, outsider].map((u) => u.id);
  await db.delete(auditLogsTable).where(inArray(auditLogsTable.adminUserId, users));
  await db.delete(usersTable).where(inArray(usersTable.id, users));
});

describe("a body of the wrong type", () => {
  // No such record. The body is checked before the record is looked up, so the answer is 400 and not 404.
  const ID = "3f1c2a9e-5b7d-4c1e-9a52-0d6e8f7a1b2c";
  const REFUSED: [method: Method, url: string, body: Json, path: string][] = [
    ["post", "/leads", { title: 5 }, "title"],
    ["patch", `/leads/${ID}`, { value: "12" }, "value"],
    ["post", `/leads/${ID}/convert`, { monthlyRetainer: "5000" }, "monthlyRetainer"],
    ["post", `/leads/${ID}/contacts`, { subject: ["Call"] }, "subject"],
    ["post", `/clients/${ID}/activity`, { type: "NOTE", title: 5 }, "title"],
    ["post", "/clients", { companyName: 5 }, "companyName"],
    ["patch", `/clients/${ID}`, { companyName: 5 }, "companyName"],
    ["post", `/clients/${ID}/close-contract`, { action: "PAUSE", notes: 5 }, "notes"],
    ["post", `/clients/${ID}/revive`, { notes: ["Back"] }, "notes"],
    ["post", "/proposals", { title: "Offer", lineItems: [{ description: "Reel", qty: "2", unitPrice: 1, totalPrice: 2 }] }, "lineItems.0.qty"],
    ["patch", `/proposals/${ID}`, { value: "100" }, "value"],
    ["post", "/invoices", { lineItems: "Reel" }, "lineItems"],
    ["post", "/invoices/generate-retainers", { month: 202612 }, "month"],
    ["patch", `/invoices/${ID}`, { dueDate: 5 }, "dueDate"],
    ["post", `/invoices/${ID}/cancel`, { reason: 5 }, "reason"],
    ["post", `/invoices/${ID}/payments`, { amount: "100" }, "amount"],
    ["patch", `/invoices/${ID}/payment`, { delayedDays: "5" }, "delayedDays"],
    ["post", "/invoices/export-excel", { number: 5 }, "number"],
    ["post", "/invoices/export-pdf", { lineItems: {} }, "lineItems"],
    ["post", "/quotations", { lineItems: "Reel" }, "lineItems"],
    ["patch", `/quotations/${ID}`, { discount: "5" }, "discount"],
    ["post", "/purchase-orders", { discount: "5" }, "discount"],
    ["patch", `/purchase-orders/${ID}`, { vendorId: 5 }, "vendorId"],
    ["patch", `/purchase-orders/${ID}/receipt`, { itcEligible: "true" }, "itcEligible"],
    ["post", "/vendors", { name: "Studio One", followerCount: "12000" }, "followerCount"],
    ["patch", `/vendors/${ID}`, { isActive: "yes" }, "isActive"],
    ["post", "/expenses", { description: "Cab", amount: "500" }, "amount"],
    ["patch", `/expenses/${ID}/approve`, { itcEligible: "true" }, "itcEligible"],
    ["patch", `/expenses/${ID}/reject`, { rejectionReason: 5 }, "rejectionReason"],
  ];

  it.each(REFUSED)("%s %s names the field; without the permission it stays 403, signed out 401", async (method, url, body, path) => {
    const res = await call(method, url, root, body);
    expect(res.status, JSON.stringify(res.body)).toBe(400);
    expect(res.body).toMatchObject({ code: "VALIDATION_ERROR", field: path.split(".")[0] });
    expect(res.body.error.details).toEqual([expect.objectContaining({ in: "body", path })]);

    expect((await call(method, url, outsider, body)).status).toBe(403);
    expect((await call(method, url, null, body)).status).toBe(401);
  });

  it("a cancellation without a reason keeps its own message, and a reason that is too short its own code", async () => {
    const id = await newInvoice();
    for (const body of [{}, { reason: null }, { reason: 5 }]) {
      const res = await call("post", `/invoices/${id}/cancel`, root, body);
      expect([res.status, res.body.code, res.body.message]).toEqual([400, "VALIDATION_ERROR", "A cancellation reason is required"]);
    }
    const short = await call("post", `/invoices/${id}/cancel`, root, { reason: " x " });
    expect([short.status, short.body.code, short.body.message]).toEqual([400, "REASON_REQUIRED", "A cancellation reason is required"]);
    expect((await invoiceRow(id)).status).toBe("SENT");
  });
});

describe("leads", () => {
  const full = {
    title: "Acme", stage: "PROPOSAL_SENT", companyName: "Acme", contactName: "Asha", email: "asha@example.com", phone: "9876543210",
    value: 50000.5, probability: 40, source: "Referral", expectedCloseDate: "2026-12-31", nextCallDate: "2026-12-30", description: LONG, notes: LONG,
  };

  it("saves the fullest and the emptiest form, and clears fields on an edit", async () => {
    const id = await newLead(full);
    expectStored(await leadRow(id), full);
    const empty = await ok("post", "/leads", { title: "Acme", stage: "LEAD" }, 201);
    leadIds.push(empty.id);
    expectStored(await leadRow(empty.id), { title: "Acme", stage: "LEAD", companyName: null, value: null, nextCallDate: null });

    const cleared = { ...Object.fromEntries(Object.keys(full).map((key) => [key, null])), title: "Acme 2", stage: "CONTACTED" };
    await ok("patch", `/leads/${id}`, cleared);
    expectStored(await leadRow(id), cleared);
    // The employee screen, and a card dragged to another stage.
    const employeeForm = { title: "Acme", stage: "WON", nextCallDate: "2027-01-10", description: "", notes: LONG };
    await ok("patch", `/leads/${id}`, employeeForm);
    expectStored(await leadRow(id), employeeForm);
    await ok("patch", `/leads/${id}`, { stage: "NEGOTIATION" });
    expect((await leadRow(id)).stage).toBe("NEGOTIATION");
  });

  it("converts with the full dialog, with nothing but zeros, and without a body", async () => {
    const convert = async (body?: Json) => {
      const leadId = await newLead({ value: 700 });
      const res = await ok("post", `/leads/${leadId}/convert`, body);
      expect((await leadRow(leadId)).convertedClientId).toBe(res.client.id);
      return { res, client: await clientRow(res.client.id) };
    };
    const filled = await convert({ monthlyRetainer: 25000.5, projectTemplate: "BRANDING", createDocument: "INVOICE" });
    expect(filled.client.monthlyRetainer).toBe(25000.5);
    expect(filled.res.project.name).toContain("Brand Identity");
    expect(filled.res.document.invoiceType).toBe("PROFORMA");

    const zero = await convert({ monthlyRetainer: 0, projectTemplate: "SOCIAL_MEDIA", createDocument: "NONE" });
    expect(zero.client.monthlyRetainer).toBe(0);
    expect(zero.res.document).toBeNull();

    expect((await convert()).client.monthlyRetainer).toBe(700);
  });

  it("the link to the converted client is written by the conversion only", async () => {
    const other = await newClient();
    const id = await newLead({ convertedClientId: other });
    expect((await leadRow(id)).convertedClientId).toBeNull();
    // A lead that claims a client could not be converted.
    await ok("patch", `/leads/${id}`, { convertedClientId: other });
    const { client } = await ok("post", `/leads/${id}/convert`, { createProject: false });

    for (const convertedClientId of [null, "", other]) {
      const res = await ok("patch", `/leads/${id}`, { convertedClientId, notes: "Called today" });
      expect(res).toMatchObject({ convertedClientId: client.id, notes: "Called today" });
      await ok("patch", `/leads/${id}`, { convertedClientId });
    }
    expect((await leadRow(id)).convertedClientId).toBe(client.id);
    const again = await call("post", `/leads/${id}/convert`, root, {});
    expect([again.status, again.body.code]).toEqual([409, "ALREADY_CONVERTED"]);
  });

  it("saves a contact note with and without its text", async () => {
    const id = await newLead();
    const sent = { type: "CALL", subject: "Called", body: LONG };
    expectStored(await ok("post", `/leads/${id}/contacts`, sent, 201), sent);
    expectStored(await ok("post", `/leads/${id}/contacts`, { subject: "Met" }, 201), { type: "NOTE", subject: "Met", body: null });
    expect(await db.select().from(leadContactsTable).where(eq(leadContactsTable.leadId, id))).toHaveLength(2);
  });
});

describe("clients", () => {
  it("saves an activity with and without a description", async () => {
    const id = await newClient();
    await ok("post", `/clients/${id}/activity`, { type: "NOTE", title: "Called", description: LONG }, 201);
    await ok("post", `/clients/${id}/activity`, { type: "CALL", title: "Rang" }, 201);
    const rows = await db.select().from(activityLogsTable).where(eq(activityLogsTable.clientId, id));
    expect(rows.map((r) => [r.type, r.title, r.description]).sort()).toEqual([["CALL", "Rang", null], ["NOTE", "Called", LONG]]);
  });

  it("pauses, closes and revives a contract with what the dialogs send", async () => {
    const id = await newClient();
    await ok("post", `/clients/${id}/close-contract`, { action: "PAUSE", reason: "BUDGET", targetRevivalDate: "2027-03-01", notes: LONG });
    expectStored(await clientRow(id), { status: "CONTRACT_PAUSED", closeReason: "BUDGET", targetRevivalDate: "2027-03-01", contractNotes: LONG });

    await ok("post", `/clients/${id}/revive`, { notes: "Revived from dashboard" });
    expectStored(await clientRow(id), { status: "ACTIVE", closeReason: null, closedAt: null, targetRevivalDate: null, contractNotes: "Revived: Revived from dashboard" });

    await ok("post", `/clients/${id}/close-contract`, { action: "CLOSE", reason: "" });
    expectStored(await clientRow(id), { status: "CONTRACT_CLOSED", closeReason: "Contract concluded / deal paused", contractNotes: null });

    await ok("post", `/clients/${id}/revive`); // no body
    expect(await clientRow(id)).toMatchObject({ status: "ACTIVE", closedAt: null });
    const events = await db.select().from(clientLifecycleEventsTable).where(eq(clientLifecycleEventsTable.clientId, id));
    expect(events.map((e) => e.toStatus).sort()).toEqual(["ACTIVE", "ACTIVE", "CONTRACT_CLOSED", "CONTRACT_PAUSED"]);
  });
});

describe("proposals", () => {
  const pricingTiers = [
    { id: "t-basic", name: "Basic", price: 10000, description: "", features: [] },
    { id: "t-pro", name: "Pro", price: 25000, description: "", features: [] },
  ];
  const optionalAddOns = [{ id: "a-seo", name: "SEO audit", price: 4000, description: "" }];

  it("saves the fullest and the emptiest form, an edit that clears it, and the status menu", async () => {
    const clientId = await newClient();
    const full = { title: "Social media", clientId, template: "social", notes: LONG };
    const { id } = await newProposal(full);
    expectStored(await proposalRow(id), { ...full, status: "DRAFT" });
    const empty = { title: "Social media", clientId: null, template: "social", notes: "" };
    expectStored(await proposalRow((await newProposal(empty)).id), empty);

    const cleared = { ...empty, status: "DRAFT" };
    await ok("patch", `/proposals/${id}`, cleared);
    expectStored(await proposalRow(id), cleared);
    await ok("patch", `/proposals/${id}`, { status: "SENT" });
    expectStored(await proposalRow(id), { ...cleared, status: "SENT" });
  });

  it("still computes the value from the lines, and still saves tiers and add-ons", async () => {
    const lineItems = [{ description: "Reel", qty: 2, unitPrice: 100.5, totalPrice: 1 }, { qty: 1, unitPrice: 50, totalPrice: 50 }];
    const { id } = await newProposal({ value: 5, scope: "Reels", validUntil: "2099-01-31", lineItems, pricingTiers, optionalAddOns });
    expectStored(await proposalRow(id), { value: 251, scope: "Reels", validUntil: "2099-01-31", pricingTiers, optionalAddOns });
    const items = await db.select().from(proposalItemsTable).where(eq(proposalItemsTable.proposalId, id));
    expect(items.map((i) => [i.description, i.qty, i.unitPrice, i.totalPrice]).sort()).toEqual([["", 1, 50, 50], ["Reel", 2, 100.5, 201]]);

    await ok("patch", `/proposals/${id}`, { pricingTiers: pricingTiers.slice(0, 1), optionalAddOns: [], items: [lineItems[1]] });
    expectStored(await proposalRow(id), { value: 50, pricingTiers: pricingTiers.slice(0, 1), optionalAddOns: [] });
  });

  it("only the client's signature chooses a tier and add-ons", async () => {
    const chosen = { selectedTierId: "t-pro", selectedAddOnIds: ["a-seo"], updatedAt: "2020-01-01T00:00:00.000Z" };
    const { id, shareToken } = await newProposal({ clientId: await newClient(), status: "SENT", pricingTiers, optionalAddOns, ...chosen });
    const before = await proposalRow(id);
    expect(before).toMatchObject({ selectedTierId: null, selectedAddOnIds: [] });
    expect(before.updatedAt.getTime()).toBeGreaterThan(Date.parse("2020-01-02"));

    // Sent alone, nothing is left to change: the answer is the proposal as it is.
    expect(await ok("patch", `/proposals/${id}`, chosen)).toMatchObject({ id, title: "Validation offer", selectedTierId: null, selectedAddOnIds: [] });
    expect(await proposalRow(id)).toEqual(before);
    await ok("patch", `/proposals/${id}`, { ...chosen, notes: "Ask again" });
    expect(await proposalRow(id)).toEqual({ ...before, notes: "Ask again" });

    const signed = await request(app).post(`/api/public/proposals/${shareToken}/accept`).set(API_ORIGIN_HEADERS)
      .send({ signatureName: "Asha Rao", selectedTierId: "t-basic", selectedAddOnIds: ["a-seo"] });
    expect(signed.status, JSON.stringify(signed.body)).toBe(200);
    const after = await proposalRow(id);
    expect(after).toMatchObject({ status: "APPROVED", signatureName: "Asha Rao", selectedTierId: "t-basic", selectedAddOnIds: ["a-seo"], value: 14000 });

    const late = await call("patch", `/proposals/${id}`, root, chosen);
    expect([late.status, late.body.code]).toEqual([409, "PROPOSAL_SIGNED"]);
    expect(await proposalRow(id)).toEqual(after);
  });
});

describe("invoices", () => {
  it("bills the retainers of the month that was picked, and of this month without a body", async () => {
    const clientId = await newClient({ status: "ACTIVE", monthlyRetainer: 1200.5 });
    // Clients that other tests left behind are billed as well: their invoices are removed at the end.
    for (const body of [{ month: "2031-05" }, undefined]) {
      const res = await ok("post", "/invoices/generate-retainers", body, 201);
      invoiceIds.push(...res.invoices.map((i: Json) => i.id));
      if (body) expect(res.period).toBe("2031-05");
      expect(res.invoices.find((i: Json) => i.clientId === clientId)).toMatchObject({ retainerPeriod: res.period, subtotal: 1200.5 });
    }
    await db.update(clientsTable).set({ status: "CONTRACT_CLOSED" }).where(eq(clientsTable.id, clientId));
  });

  it("saves the payment details form and the reason of a cancellation", async () => {
    const id = await newInvoice();
    await ok("patch", `/invoices/${id}/payment`, { paymentStatus: "OVERDUE", delayedDays: 5, paymentNotes: LONG });
    expectStored(await invoiceRow(id), { paymentStatus: "OVERDUE", delayedDays: 5, paymentNotes: LONG });
    await ok("patch", `/invoices/${id}/payment`, { delayedDays: 0, paymentNotes: "" });
    expectStored(await invoiceRow(id), { paymentStatus: "OVERDUE", delayedDays: 0, paymentNotes: "" });

    await ok("post", `/invoices/${id}/cancel`, { reason: "Wrong client" });
    expectStored(await invoiceRow(id), { status: "CANCELLED", cancelReason: "Wrong client" });
  });

  const exported = {
    number: "INV-PREVIEW-1", clientName: "Export & Co", invoiceDate: "2026-12-29", dueDate: "2027-01-10", currency: "INR", notes: LONG,
    termsAndConditions: LONG, discount: 0, lineItems: [LINE, { description: "Poster set", qty: 1, unitPrice: 10 }],
  };

  it("exports a sent invoice as an Excel file with every line", async () => {
    const res = await call("post", "/invoices/export-excel", root, exported).buffer(true).parse((r, done) => {
      const chunks: Buffer[] = [];
      r.on("data", (c: Buffer) => chunks.push(c));
      r.on("end", () => done(null, Buffer.concat(chunks)));
    });
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/spreadsheetml/);
    expect(res.headers["content-disposition"]).toContain("Invoice_INV-PREVIEW-1_Export___Co.xlsx");
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(res.body);
    const cells: string[] = [];
    book.worksheets[0].eachRow((row) => row.eachCell((cell) => cells.push(String(cell.value ?? ""))));
    for (const text of ["INV-PREVIEW-1", "Export & Co", "Reel", "998361", "Poster set"]) expect(cells.join("\n")).toContain(text);
  });

  it("exports a sent invoice as a page to print where no PDF program is installed", async () => {
    const python = process.env.PLAYWRIGHT_PYTHON;
    process.env.PLAYWRIGHT_PYTHON = "no-python-for-this-test"; // no browser is started
    try {
      const res = await call("post", "/invoices/export-pdf", root, exported);
      expect(res.status).toBe(200);
      expect(res.headers["content-type"]).toMatch(/text\/html/);
      for (const text of ["INV-PREVIEW-1", "Export &amp; Co", "Reel", "Poster set"]) expect(res.text).toContain(text);
    } finally {
      if (python === undefined) delete process.env.PLAYWRIGHT_PYTHON;
      else process.env.PLAYWRIGHT_PYTHON = python;
    }
  });

  it("exports a saved invoice as the API returns it, and takes null in every field", async () => {
    const saved = (await request(app).get(`/api/invoices/${await newInvoice()}`).set(bearer(root.token))).body;
    expect(saved).toMatchObject({ dueDate: null, notes: null, termsAndConditions: null });
    const nothing = Object.fromEntries(Object.keys(exported).map((key) => [key, null]));
    for (const body of [saved, nothing]) {
      const res = await call("post", "/invoices/export-excel", root, body);
      expect([res.status, res.headers["content-type"]]).toEqual([200, expect.stringMatching(/spreadsheetml/)]);
    }
  });

  it("an export without a body still says what is missing", async () => {
    for (const kind of ["excel", "pdf"]) {
      const res = await call("post", `/invoices/export-${kind}`, root);
      expect([res.status, res.body.message]).toEqual([400, "Missing invoice data"]);
    }
  });
});

describe("purchase orders", () => {
  const empty = {
    number: "", status: "DRAFT", vendorGstin: null, billingAddress: "", shippingAddress: "", notes: "", termsAndConditions: "",
    lineItems: [], clientId: null, vendorId: null,
  };

  it("saves the fullest and the emptiest form, and an edit that clears it", async () => {
    // A later financial year, so that the number asked for is free and the series of this year does not move.
    const full = {
      number: "PO-1007", status: "SENT", orderDate: "2041-12-29", deliveryDate: "2042-01-05", vendorGstin: GSTIN, billingAddress: LONG,
      shippingAddress: LONG, notes: LONG, termsAndConditions: LONG, clientId: await newClient(), vendorId: await newVendor(), vendorNameSnapshot: "Studio One",
    };
    const id = await newOrder(full);
    const stored = await orderRow(id);
    expectStored(stored, full);
    expect(stored.lineItems).toEqual([expect.objectContaining(LINE)]);

    const { number: _number, lineItems: _lines, ...blank } = empty;
    const emptyOrder = await orderRow(await newOrder(empty));
    expectStored(emptyOrder, blank);
    expect(emptyOrder).toMatchObject({ lineItems: [], total: 0 });

    await ok("patch", `/purchase-orders/${id}`, { ...full, notes: "Changed" });
    expectStored(await orderRow(id), { ...full, notes: "Changed" });
    const { status: _status, ...cleared } = empty;
    await ok("patch", `/purchase-orders/${id}`, { ...cleared, vendorNameSnapshot: null });
    const { status: _s, ...kept } = blank;
    expectStored(await orderRow(id), { ...kept, vendorNameSnapshot: null, number: full.number, status: "SENT", lineItems: [] });
    await ok("patch", `/purchase-orders/${id}`, { status: "ORDERED" });
    expect((await orderRow(id)).status).toBe("ORDERED");
  });

  it("saves the receipt dialog, filled in and nearly empty", async () => {
    const full = {
      receiptNumber: "R-1", receiptDate: "2026-12-29", receiptUrl: "https://example.com/bill.pdf", vendorGstin: GSTIN, paymentMode: "BANK_TRANSFER",
    };
    const first = await newOrder({ status: "SENT" });
    await ok("patch", `/purchase-orders/${first}/receipt`, { ...full, itcEligible: true });
    expectStored(await orderRow(first), { ...full, itcEligible: "true", status: "RECEIVED" });

    const empty = { receiptNumber: "R-2", receiptDate: "2026-12-29", receiptUrl: "", vendorGstin: "", paymentMode: "CASH" };
    const second = await newOrder({ status: "SENT" });
    await ok("patch", `/purchase-orders/${second}/receipt`, { ...empty, itcEligible: false });
    expectStored(await orderRow(second), { ...empty, itcEligible: "false", status: "RECEIVED" });
  });
});

describe("vendors", () => {
  it("saves the fullest and the emptiest form", async () => {
    const full = {
      name: "Asha", vendorType: "INFLUENCER", email: "asha@example.com", phone: "9876543210", niche: "Food", city: "Pune", state: "Maharashtra",
      instagramHandle: "asha", followerCount: 12000, commercialRatePerReel: 1500.5,
    };
    expectStored(await vendorRow(await newVendor(full)), full);
    expectStored(await vendorRow(await newVendor({ name: "Studio One", vendorType: "VENDOR" })), { name: "Studio One", vendorType: "VENDOR", email: null });
  });

  it("updates every field and clears them again", async () => {
    const id = await newVendor();
    const full = {
      name: "Studio Two", contactPerson: "Asha", email: "two@example.com", phone: "9876543210", address: LONG, city: "Pune", state: "Maharashtra",
      postalCode: "411001", gstin: GSTIN, pan: "ABCDE1234F", category: "Print", vendorType: "FREELANCER", instagramHandle: "two", youtubeHandle: "two",
      niche: "Food", followerCount: 10, engagementRate: "4%", commercialRatePerReel: 99.5, isActive: false,
    };
    await ok("patch", `/vendors/${id}`, full);
    expectStored(await vendorRow(id), full);
    expect(await vendorRow(id)).toMatchObject({ updatedBy: root.id, createdBy: root.id, deletedAt: null });

    const { name: _n, vendorType: _v, isActive: _a, ...optional } = full;
    const cleared = Object.fromEntries(Object.keys(optional).map((key) => [key, null]));
    await ok("patch", `/vendors/${id}`, cleared);
    expectStored(await vendorRow(id), { ...cleared, name: "Studio Two", vendorType: "FREELANCER" });
  });
});

describe("expenses", () => {
  it("saves the fullest and the emptiest form", async () => {
    const full = {
      category: "TRAVEL", description: "Cab", spendDate: "2026-01-15", amount: 500.25, taxPercent: 5, vendorName: "Cab Co", vendorGstin: GSTIN,
      itcEligible: true, reimbursable: true, receiptReference: "https://example.com/bill.pdf", notes: LONG,
    };
    expectStored(await expenseRow(await newExpense(full)), { ...full, status: "SUBMITTED", userId: accountant.id });
    const empty = {
      category: "OTHER", description: "Cab", spendDate: "2026-01-15", amount: 1, taxPercent: 0, vendorName: "", vendorGstin: "", itcEligible: false,
      reimbursable: false, receiptReference: "", notes: "",
    };
    expectStored(await expenseRow(await newExpense(empty)), { ...empty, status: "SUBMITTED" });
  });

  it("the approve button sends no body; an input credit can be set along with it", async () => {
    const plain = await newExpense();
    await ok("patch", `/expenses/${plain}/approve`);
    expect(await expenseRow(plain)).toMatchObject({ status: "APPROVED", approvedBy: root.id, itcEligible: false });

    const credited = await newExpense({ vendorGstin: GSTIN });
    await ok("patch", `/expenses/${credited}/approve`, { itcEligible: true });
    expect(await expenseRow(credited)).toMatchObject({ status: "APPROVED", itcEligible: true });
  });

  it("rejects with the typed reason, and with the usual one without a body", async () => {
    const typed = await newExpense();
    await ok("patch", `/expenses/${typed}/reject`, { rejectionReason: "No receipt" });
    expect(await expenseRow(typed)).toMatchObject({ status: "REJECTED", rejectionReason: "No receipt" });
    const plain = await newExpense();
    await ok("patch", `/expenses/${plain}/reject`);
    expect(await expenseRow(plain)).toMatchObject({ status: "REJECTED", rejectionReason: "Rejected by manager/accountant" });
  });
});
