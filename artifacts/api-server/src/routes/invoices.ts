import { Router } from "express";
import { db } from "@workspace/db";
import {
  invoicesTable,
  invoiceItemsTable,
  clientsTable,
  paymentsTable,
  employeeExpensesTable,
  agencySettings,
} from "@workspace/db/schema";
import { eq, desc, sql, and, inArray, isNull } from "drizzle-orm";
import { asyncHandler } from "../lib/asyncHandler";
import { createError } from "../middleware/errorHandler";
import { sanitizeAndValidate, validateLineItems, isValidUUID } from "../lib/validation";
import { requirePermission } from "../middleware/auth";
import { parseOptInPage, setTotalCount, selectListFields } from "../lib/pagination";
import { generateInvoiceMasterExcel } from "../lib/invoiceMasterExcel";
import { generateInvoiceMasterPdf } from "../lib/invoiceMasterPdf";
import { generateInvoiceMasterHtml } from "../lib/invoiceMasterHtml";
import { getCompanySettings } from "../lib/companySettings";
import { allocateDocumentNumber, isUniqueViolation, peekNextDocumentNumber, type DocKind } from "../lib/documentNumbers";
import {
  childRows,
  cleanText,
  extractItems,
  normalizeGstin,
  pickFields,
  requireIsoDate,
  runTotals,
} from "../lib/financeDocs";
import {
  financialYearOf,
  lineItemsJson,
  resolveGstType,
  gstTypeWarnings,
  type GstTypeInput,
  type GstWarning,
  round2,
  sumMoney,
  todayIST,
  toMoney,
  toNumber,
  type DocumentTotals,
} from "../lib/money";
import { buildAgeing, isReceivableOverdue, loadIssuedTaxInvoices } from "../lib/receivables";
import { logger } from "../lib/logger";
import { validateBody } from "../middleware/validate";
import {
  CancelInvoiceBody,
  CreateInvoiceBody,
  ExportInvoiceExcelBody,
  ExportInvoicePdfBody,
  GenerateRetainerInvoicesBody,
  RecordInvoicePaymentBody,
  UpdateInvoiceBody,
  UpdateInvoicePaymentDetailsBody,
} from "@workspace/api-zod";

const router = Router();

const INVOICE_STATUSES = ["DRAFT", "SENT", "VIEWED", "PAID", "OVERDUE", "CANCELLED"];
const PAYMENT_STATUSES = ["PAID", "PARTIALLY_PAID", "PENDING", "DELAYED_PAYMENT", "OVERDUE"];
const PAYMENT_METHODS = ["BANK_TRANSFER", "UPI", "CASH", "CARD", "CHEQUE", "OTHER"];

/** Columns a client may send. Totals, numbers, ids, payment state and audit fields are server-controlled. */
const WRITABLE_FIELDS = [
  "clientId", "invoiceType", "status", "invoiceDate", "dueDate", "currency", "gstType", "discount", "discountType",
  "notes", "termsAndConditions", "signatureUrl", "logoUrl", "bankDetails", "shippingAddress", "billingAddress",
  "clientGstin", "clientPhone", "clientEmail", "clientPan", "clientCity", "clientPostalCode", "clientState",
  "placeOfSupply", "businessName", "businessPhone", "businessEmail", "businessPan", "companyGstin",
  "businessAddress", "businessCity", "businessPostalCode", "businessState",
] as const;

/** On an issued invoice these cannot change: the document is the tax record. Cancel it and issue a new one. */
const LOCKED_WHEN_ISSUED = ["clientId", "invoiceType", "invoiceDate", "currency", "discount", "discountType", "clientGstin", "placeOfSupply", "clientState"] as const;
/** Still editable on an issued invoice. */
const EDITABLE_WHEN_ISSUED = ["dueDate", "notes", "termsAndConditions", "signatureUrl", "logoUrl", "bankDetails", "shippingAddress", "billingAddress", "clientPhone", "clientEmail", "clientPan", "clientCity", "clientPostalCode"] as const;

/** What an invoice copies from its client. */
const CLIENT_DETAIL_FIELDS = ["clientGstin", "clientPhone", "clientEmail", "clientPan", "clientCity", "clientPostalCode", "clientState", "billingAddress", "shippingAddress"] as const;

const kindOf = (invoiceType: string | null | undefined): DocKind => (invoiceType === "PROFORMA" ? "PROFORMA" : "INVOICE");

function readFields(body: any): Record<string, any> {
  const source = { ...body };
  if (source.number === undefined && source.invoiceNumber !== undefined) source.number = source.invoiceNumber;
  if (source.billingAddress === undefined && source.clientAddress !== undefined) source.billingAddress = source.clientAddress;
  const picked = pickFields(source, [...WRITABLE_FIELDS, "number"]);
  const out = sanitizeAndValidate(picked, {
    uuids: ["clientId"],
    enums: {
      status: INVOICE_STATUSES,
      invoiceType: ["TAX_INVOICE", "PROFORMA"],
      discountType: ["FIXED", "PERCENT", "AMOUNT"],
      gstType: ["CGST_SGST", "IGST", "UTGST", "NONE"],
    },
  });
  if (out.invoiceDate != null) out.invoiceDate = requireIsoDate(out.invoiceDate, "invoiceDate");
  if (out.dueDate != null) out.dueDate = requireIsoDate(out.dueDate, "dueDate");
  if (out.invoiceDate && out.dueDate && out.dueDate < out.invoiceDate) {
    throw createError("dueDate cannot be before invoiceDate", 400, undefined, "dueDate");
  }
  if (out.clientGstin !== undefined) out.clientGstin = normalizeGstin(out.clientGstin, "clientGstin");
  if (out.currency != null) {
    out.currency = String(out.currency).trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(out.currency)) throw createError("currency must be a 3-letter code", 400, undefined, "currency");
  }
  if (out.discountType != null) out.discountType = discountKind(out.discountType);
  if (out.discount != null) {
    const d = Number(out.discount);
    if (!Number.isFinite(d) || d < 0) throw createError("discount must be zero or more", 400, undefined, "discount");
    out.discount = d;
  }
  for (const key of ["notes", "termsAndConditions", "shippingAddress", "billingAddress"]) {
    if (out[key] !== undefined) out[key] = cleanText(out[key], 5000);
  }
  if (out.number != null) out.number = cleanText(out.number, 40);
  return out;
}

function discountKind(type: unknown): "FIXED" | "PERCENT" {
  return String(type ?? "").toUpperCase() === "PERCENT" ? "PERCENT" : "FIXED";
}

async function loadClient(clientId: string | null | undefined) {
  if (!clientId) return null;
  const [client] = await db.select().from(clientsTable).where(and(eq(clientsTable.id, clientId), isNull(clientsTable.deletedAt)));
  if (!client) throw createError("Client not found", 400, "CLIENT_NOT_FOUND", "clientId");
  return client;
}

/** What decides the GST type: the company's state against the place of supply. */
async function gstInputFor(fields: Record<string, any>, client: { state?: string | null; gstin?: string | null } | null): Promise<GstTypeInput> {
  const company = await getCompanySettings();
  return {
    companyState: company.state,
    companyStateCode: company.stateCode,
    companyGstin: company.gstin,
    placeOfSupply: fields.placeOfSupply ?? fields.clientState ?? client?.state ?? null,
    clientGstin: fields.clientGstin ?? client?.gstin ?? null,
    requested: fields.gstType ?? null,
  };
}

/** Totals for a set of fields: GST type from company state vs place of supply, then the shared totals rule. */
async function totalsFor(
  fields: Record<string, any>,
  items: any[],
  client: { state?: string | null; gstin?: string | null } | null,
  forcedGstType?: string | null,
): Promise<DocumentTotals> {
  const gstType = forcedGstType ? (forcedGstType as any) : resolveGstType(await gstInputFor(fields, client));
  return runTotals({ items, discount: fields.discount ?? 0, discountType: fields.discountType, gstType });
}

/** Warnings to return with a saved invoice (an unset company state is never silent). */
async function warningsFor(fields: Record<string, any>, client: { state?: string | null; gstin?: string | null } | null): Promise<GstWarning[]> {
  return gstTypeWarnings(await gstInputFor(fields, client));
}

/** Columns that store a computed totals object. */
function totalsColumns(t: DocumentTotals, fields: Record<string, any>) {
  return {
    gstType: t.gstType,
    subtotal: t.subtotal,
    taxAmount: t.taxAmount,
    cgstAmount: t.cgst,
    sgstAmount: t.sgst,
    igstAmount: t.igst,
    discount: round2(toNumber(fields.discount, 0)),
    discountType: discountKind(fields.discountType),
    discountAmount: t.discountAmount,
    total: t.total,
    lineItems: lineItemsJson(t) as any,
  };
}

function assertIssuable(fields: Record<string, any>, t: DocumentTotals) {
  if (!fields.clientId) throw createError("Choose a client before issuing the invoice", 400, "CLIENT_REQUIRED", "clientId");
  if (t.lines.length === 0) throw createError("Add at least one line item before issuing the invoice", 400, "ITEMS_REQUIRED", "lineItems");
  if (t.lines.some((l) => !l.description.trim())) throw createError("Every line item needs a description", 400, "DESCRIPTION_REQUIRED", "lineItems");
  if (t.total <= 0) throw createError("The invoice total must be above zero", 400, "TOTAL_REQUIRED", "total");
}

/** Client master data is only updated when the caller opts in (`updateClient: true`) and every value validated. */
async function writeBackClient(clientId: string | null | undefined, fields: Record<string, any>, body: any) {
  if (!clientId || body?.updateClient !== true) return;
  const updates: Record<string, any> = {};
  if (fields.billingAddress) updates.billingAddress = fields.billingAddress;
  if (fields.clientCity) updates.city = fields.clientCity;
  if (fields.clientPostalCode) updates.postalCode = fields.clientPostalCode;
  if (fields.clientState) updates.state = fields.clientState;
  if (fields.clientGstin) updates.gstin = fields.clientGstin;
  if (fields.clientPan) updates.panNumber = fields.clientPan;
  if (fields.clientPhone) updates.phone = fields.clientPhone;
  if (fields.clientEmail) updates.email = fields.clientEmail;
  if (fields.shippingAddress) updates.shippingAddress = fields.shippingAddress;
  if (Object.keys(updates).length === 0) return;
  await db.update(clientsTable).set({ ...updates, updatedAt: new Date() }).where(eq(clientsTable.id, clientId));
}

const paidSubquery = sql<string>`COALESCE((SELECT SUM(p.amount + COALESCE(p.tds_amount, 0)) FROM payments p WHERE p.invoice_id = ${invoicesTable.id} AND p.deleted_at IS NULL AND p.status = 'SUCCESS'), 0)`;

function invoiceColumns() {
  return {
    id: invoicesTable.id,
    number: invoicesTable.number,
    invoiceType: invoicesTable.invoiceType,
    originalProformaNumber: invoicesTable.originalProformaNumber,
    proformaConvertedAt: invoicesTable.proformaConvertedAt,
    clientId: invoicesTable.clientId,
    clientName: clientsTable.companyName,
    status: invoicesTable.status,
    paymentStatus: invoicesTable.paymentStatus,
    delayedDays: invoicesTable.delayedDays,
    paymentNotes: invoicesTable.paymentNotes,
    invoiceDate: invoicesTable.invoiceDate,
    dueDate: invoicesTable.dueDate,
    financialYear: invoicesTable.financialYear,
    placeOfSupply: invoicesTable.placeOfSupply,
    currency: invoicesTable.currency,
    subtotal: invoicesTable.subtotal,
    taxAmount: invoicesTable.taxAmount,
    cgstAmount: invoicesTable.cgstAmount,
    sgstAmount: invoicesTable.sgstAmount,
    igstAmount: invoicesTable.igstAmount,
    discount: invoicesTable.discount,
    discountType: invoicesTable.discountType,
    discountAmount: invoicesTable.discountAmount,
    total: invoicesTable.total,
    paidAmount: paidSubquery,
    paidAt: invoicesTable.paidAt,
    cancelledAt: invoicesTable.cancelledAt,
    cancelReason: invoicesTable.cancelReason,
    lineItems: invoicesTable.lineItems,
    notes: invoicesTable.notes,
    termsAndConditions: invoicesTable.termsAndConditions,
    companyGstin: invoicesTable.companyGstin,
    clientGstin: sql<string>`COALESCE(${invoicesTable.clientGstin}, ${clientsTable.gstin})`,
    billingAddress: sql<string>`COALESCE(${invoicesTable.billingAddress}, ${clientsTable.billingAddress})`,
    shippingAddress: invoicesTable.shippingAddress,
    bankDetails: invoicesTable.bankDetails,
    logoUrl: invoicesTable.logoUrl,
    businessName: invoicesTable.businessName,
    businessPhone: invoicesTable.businessPhone,
    businessEmail: invoicesTable.businessEmail,
    businessPan: invoicesTable.businessPan,
    businessAddress: invoicesTable.businessAddress,
    businessCity: invoicesTable.businessCity,
    businessPostalCode: invoicesTable.businessPostalCode,
    businessState: invoicesTable.businessState,
    clientPhone: sql<string>`COALESCE(${invoicesTable.clientPhone}, ${clientsTable.phone})`,
    clientEmail: sql<string>`COALESCE(${invoicesTable.clientEmail}, ${clientsTable.email})`,
    clientPan: sql<string>`COALESCE(${invoicesTable.clientPan}, ${clientsTable.panNumber})`,
    clientCity: sql<string>`COALESCE(${invoicesTable.clientCity}, ${clientsTable.city})`,
    clientPostalCode: sql<string>`COALESCE(${invoicesTable.clientPostalCode}, ${clientsTable.postalCode})`,
    clientState: sql<string>`COALESCE(${invoicesTable.clientState}, ${clientsTable.state})`,
    gstType: invoicesTable.gstType,
    signatureUrl: invoicesTable.signatureUrl,
    createdAt: invoicesTable.createdAt,
  };
}

function withBalance<T extends { total?: any; paidAmount?: any }>(row: T) {
  const total = toMoney(row.total);
  const paidAmount = toMoney(row.paidAmount);
  return { ...row, total, paidAmount, balanceDue: round2(Math.max(0, total - paidAmount)) };
}

async function fetchInvoice(id: string) {
  const [row] = await db
    .select(invoiceColumns())
    .from(invoicesTable)
    .leftJoin(clientsTable, eq(invoicesTable.clientId, clientsTable.id))
    .where(and(eq(invoicesTable.id, id), isNull(invoicesTable.deletedAt)));
  return row ? withBalance(row) : null;
}

/** Invoices whose JSON line_items is empty (old retainer invoices) fall back to the item rows. */
async function withLines<T extends { id: string; lineItems?: any }>(row: T): Promise<T> {
  if (Array.isArray(row.lineItems) && row.lineItems.length > 0) return row;
  const items = await db.select().from(invoiceItemsTable).where(eq(invoiceItemsTable.invoiceId, row.id));
  return { ...row, lineItems: items.map((i) => ({ description: i.description, hsnSac: i.hsnSac, qty: i.qty, unitPrice: i.unitPrice, taxPercent: i.taxPercent })) };
}

// ---------------------------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------------------------

router.get("/financial-summary", requirePermission("invoices.view"), asyncHandler(async (_req, res) => {
  // Issued, non-deleted tax invoices only. Money collected comes from the payments table (the single source),
  // so partial payments count and drafts, cancelled invoices and proformas do not.
  const invoices = await loadIssuedTaxInvoices();
  const today = todayIST();
  const revenue: number[] = [];
  const billed: number[] = [];
  const outstanding: number[] = [];
  const overdue: number[] = [];
  let paidCount = 0;
  let invoiceCount = 0;
  for (const inv of invoices) {
    invoiceCount += 1;
    if (inv.status === "PAID") paidCount += 1;
    billed.push(inv.total);
    revenue.push(inv.paid);
    if (inv.balance <= 0) continue;
    outstanding.push(inv.balance);
    if (isReceivableOverdue(inv, today)) overdue.push(inv.balance);
  }
  return res.json({
    // Billed = totals of issued, non-cancelled tax invoices. Collected = money actually received (payments + TDS).
    // Outstanding = every unpaid balance, as on the dashboard; overdue = the part of it that is past its due date.
    // totalRevenue keeps its old meaning (collected) for existing readers; new code should read totalCollected.
    totalBilled: sumMoney(billed),
    totalCollected: sumMoney(revenue),
    totalRevenue: sumMoney(revenue),
    outstanding: sumMoney(outstanding),
    overdue: sumMoney(overdue),
    paidCount,
    invoiceCount,
  });
}));

// GET /api/invoices/ageing: unpaid balances per client by days past the due date. Its totals equal the summary's
// outstanding and overdue amounts, because both read the same invoices with the same rule.
router.get("/ageing", requirePermission("invoices.view"), asyncHandler(async (_req, res) => {
  return res.json(buildAgeing(await loadIssuedTaxInvoices()));
}));

// GET /api/invoices/next-number: the number the next create would get (a hint; the real number is allocated on save)
router.get("/next-number", requirePermission("invoices.view"), asyncHandler(async (req, res) => {
  const type = String(req.query.type || "TAX_INVOICE");
  const date = typeof req.query.date === "string" && req.query.date ? requireIsoDate(req.query.date, "date") : todayIST();
  const next = await peekNextDocumentNumber(type === "PROFORMA" ? "PROFORMA" : "INVOICE", date);
  return res.json({ nextNumber: next.number, financialYear: next.financialYear });
}));

// Optional `?limit=&offset=` (or 1-based `?page=`, at most 200 per page). Without them every invoice is returned,
// exactly as before; `X-Total-Count` is always set so a caller can page through the rest.
// Optional filters: `clientId` (one client's invoices, FA-33) and `status`.
router.get("/", requirePermission("invoices.view"), asyncHandler(async (req, res) => {
  const page = parseOptInPage(req);
  const conditions = [isNull(invoicesTable.deletedAt)];
  const clientIdFilter = typeof req.query.clientId === "string" ? req.query.clientId : "";
  if (clientIdFilter) {
    if (!isValidUUID(clientIdFilter)) throw createError("clientId must be a valid id", 400, "VALIDATION_ERROR", "clientId");
    conditions.push(eq(invoicesTable.clientId, clientIdFilter));
  }
  const statusFilter = typeof req.query.status === "string" ? req.query.status.trim().toUpperCase() : "";
  if (statusFilter) conditions.push(eq(invoicesTable.status, statusFilter));
  const where = and(...conditions);
  const [{ total }] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(invoicesTable)
    .where(where);
  const query = db
    .select(invoiceColumns())
    .from(invoicesTable)
    .leftJoin(clientsTable, eq(invoicesTable.clientId, clientsTable.id))
    .where(where)
    .orderBy(desc(invoicesTable.createdAt), desc(invoicesTable.id));
  const rows = page.requested ? await query.limit(page.limit).offset(page.offset) : await query;
  setTotalCount(res, Number(total) || 0);
  return res.json(selectListFields(req, rows.map(withBalance)));
}));

router.get("/:id", requirePermission("invoices.view"), asyncHandler(async (req, res) => {
  const id = req.params.id as string;
  if (!isValidUUID(id)) throw createError("Invalid invoice ID format", 400);
  const row = await fetchInvoice(id);
  if (!row) throw createError("Invoice not found", 404);
  return res.json(await withLines(row));
}));

// ---------------------------------------------------------------------------------------------
// Create / generate / convert
// ---------------------------------------------------------------------------------------------

router.post("/", requirePermission("invoices.create"), validateBody(CreateInvoiceBody), asyncHandler(async (req, res) => {
  const body = req.body ?? {};
  validateLineItems(body, "Invoices");
  const fields = readFields(body);
  const items = extractItems(body) ?? [];
  const status = fields.status ?? "DRAFT";
  if (status === "PAID" || status === "CANCELLED") {
    throw createError("An invoice is created as DRAFT or SENT. Record payments to mark it paid; use cancel to cancel it.", 400, "INVALID_STATUS", "status");
  }
  const client = await loadClient(fields.clientId);
  const totals = await totalsFor(fields, items, client);
  if (status !== "DRAFT") assertIssuable(fields, totals);

  const invoiceDate = fields.invoiceDate ?? todayIST();
  const invoiceType = fields.invoiceType === "PROFORMA" ? "PROFORMA" : "TAX_INVOICE";
  const userId = (req as any).userId as string | undefined;

  let created;
  try {
    created = await db.transaction(async (tx) => {
      const alloc = await allocateDocumentNumber(tx, { kind: kindOf(invoiceType), date: invoiceDate, requested: fields.number });
      const { number: _n, status: _s, invoiceType: _t, invoiceDate: _d, ...rest } = fields;
      const [row] = await tx
        .insert(invoicesTable)
        .values({
          ...rest,
          ...totalsColumns(totals, fields),
          number: alloc.number,
          financialYear: alloc.financialYear,
          invoiceType,
          invoiceDate,
          status,
          paymentStatus: "PENDING",
          placeOfSupply: fields.placeOfSupply ?? fields.clientState ?? client?.state ?? null,
          createdBy: userId,
          updatedBy: userId,
        } as any)
        .returning();
      if (totals.lines.length > 0) {
        await tx.insert(invoiceItemsTable).values(childRows(totals, "invoiceId", row.id, userId) as any);
      }
      return { row, alloc };
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw createError("That invoice number is already in use", 409, "NUMBER_TAKEN", "number");
    throw err;
  }

  await writeBackClient(fields.clientId, fields, body);
  return res.status(201).json({
    ...created.row,
    numberChanged: Boolean(fields.number) && fields.number !== created.row.number,
    requestedNumber: fields.number ?? null,
    warnings: await warningsFor(fields, client),
  });
}));

// 1-Click Generate Monthly Retainer Invoices for all active clients (idempotent per client and month)
router.post("/generate-retainers", requirePermission("invoices.create"), validateBody(GenerateRetainerInvoicesBody), asyncHandler(async (req, res) => {
  const requested = typeof req.body?.month === "string" ? req.body.month.trim() : "";
  if (requested && !/^\d{4}-(0[1-9]|1[0-2])$/.test(requested)) {
    throw createError("month must be in YYYY-MM format", 400, undefined, "month");
  }
  const today = todayIST();
  const period = requested || today.slice(0, 7);
  const monthLabel = new Date(`${period}-01T00:00:00Z`).toLocaleString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });

  const activeClients = await db
    .select()
    .from(clientsTable)
    .where(and(eq(clientsTable.status, "ACTIVE"), isNull(clientsTable.deletedAt), sql`${clientsTable.monthlyRetainer} > 0`));
  if (activeClients.length === 0) {
    return res.json({ message: "No active clients with retainer amounts found", count: 0, skipped: 0, period, invoices: [] });
  }

  const [settingsRow] = await db.select({ taxPercent: agencySettings.taxPercent }).from(agencySettings).where(eq(agencySettings.id, "default"));
  const taxRate = settingsRow?.taxPercent != null ? toNumber(settingsRow.taxPercent, 18) : 18;
  const userId = (req as any).userId as string | undefined;
  const dueDate = new Date(Date.parse(`${today}T00:00:00Z`) + 15 * 86400000).toISOString().slice(0, 10);

  const generated: any[] = [];
  let skipped = 0;
  for (const client of activeClients) {
    const retainerAmount = toMoney(client.monthlyRetainer);
    if (retainerAmount <= 0) continue;

    // Already billed for this period (new rows carry retainer_period; older ones are matched by their notes).
    const existing = await db.execute(sql`
      SELECT 1 FROM invoices
      WHERE client_id = ${client.id} AND deleted_at IS NULL AND status IS DISTINCT FROM 'CANCELLED'
        AND (retainer_period = ${period}
             OR (retainer_period IS NULL AND notes LIKE 'Monthly Retainer billing for%' AND left(COALESCE(invoice_date, ''), 7) = ${period}))
      LIMIT 1`);
    if ((existing.rows ?? []).length > 0) { skipped += 1; continue; }

    try {
      const row = await db.transaction(async (tx) => {
        // A cancelled invoice keeps no claim on the month: the unique (client, period) key would block the new one.
        await tx.update(invoicesTable)
          .set({ retainerPeriod: null })
          .where(and(eq(invoicesTable.clientId, client.id), eq(invoicesTable.retainerPeriod, period), eq(invoicesTable.status, "CANCELLED")));

        const unbilled = await tx
          .select()
          .from(employeeExpensesTable)
          .where(and(
            eq(employeeExpensesTable.clientId, client.id),
            eq(employeeExpensesTable.reimbursable, true),
            // Charging the client does not depend on whether the employee has been paid back yet.
            inArray(employeeExpensesTable.status, ["APPROVED", "REIMBURSED"]),
            isNull(employeeExpensesTable.billedInvoiceId),
            isNull(employeeExpensesTable.deletedAt),
          ))
          .for("update");

        const items = [
          { description: `Monthly Digital Marketing & Creative Retainer (${monthLabel})`, qty: 1, unitPrice: retainerAmount, taxPercent: taxRate },
          ...unbilled.map((e) => ({ description: `Reimbursable Expense: ${e.description || e.category}`, qty: 1, unitPrice: toMoney(e.amount), taxPercent: taxRate })),
        ];
        const fields = { clientGstin: client.gstin, placeOfSupply: client.state, gstType: "CGST_SGST" };
        const totals = await totalsFor(fields, items, client);
        const alloc = await allocateDocumentNumber(tx, { kind: "INVOICE", date: today });
        const [inv] = await tx
          .insert(invoicesTable)
          .values({
            number: alloc.number,
            financialYear: alloc.financialYear,
            retainerPeriod: period,
            clientId: client.id,
            invoiceType: "TAX_INVOICE",
            status: "DRAFT",
            paymentStatus: "PENDING",
            invoiceDate: today,
            dueDate,
            currency: "INR",
            clientGstin: client.gstin || null,
            clientPhone: client.phone || null,
            clientEmail: client.email || null,
            placeOfSupply: client.state || null,
            ...totalsColumns(totals, { discount: 0, discountType: "FIXED" }),
            notes: `Monthly Retainer billing for ${monthLabel}.\nDeliverable Quotas: Active in Agency OS Client Workspace.`,
            createdBy: userId,
            updatedBy: userId,
          } as any)
          .returning();
        await tx.insert(invoiceItemsTable).values(childRows(totals, "invoiceId", inv.id, userId) as any);
        for (const exp of unbilled) {
          await tx.update(employeeExpensesTable).set({ billedInvoiceId: inv.id, updatedAt: new Date() }).where(eq(employeeExpensesTable.id, exp.id));
        }
        return inv;
      });
      generated.push(row);
    } catch (err) {
      // A parallel run won the unique (client, period) key: nothing to do, the invoice exists.
      if (isUniqueViolation(err)) { skipped += 1; continue; }
      throw err;
    }
  }

  return res.status(generated.length > 0 ? 201 : 200).json({
    message: `Generated ${generated.length} monthly retainer invoices.`,
    count: generated.length,
    skipped,
    period,
    invoices: generated,
  });
}));

// Convert Proforma Invoice to Tax Invoice
router.post("/:id/convert-to-tax-invoice", requirePermission("invoices.edit"), asyncHandler(async (req, res) => {
  const id = req.params.id as string;
  if (!isValidUUID(id)) throw createError("Invalid invoice ID format", 400);

  const updated = await db.transaction(async (tx) => {
    const [existingInv] = await tx.select().from(invoicesTable).where(and(eq(invoicesTable.id, id), isNull(invoicesTable.deletedAt))).for("update");
    if (!existingInv) throw createError("Invoice not found", 404);
    if (existingInv.invoiceType !== "PROFORMA") throw createError("Only a proforma invoice can be converted to a tax invoice", 409, "NOT_PROFORMA");
    if (existingInv.status === "CANCELLED") throw createError("A cancelled proforma cannot be converted", 409, "INVOICE_CANCELLED");

    const date = todayIST();
    // A draft proforma becomes an issued tax invoice here, so it must pass the same checks as issuing one.
    const isDraft = existingInv.status === "DRAFT" || !existingInv.status;
    if (isDraft) {
      const client = await loadClient(existingInv.clientId);
      const items = Array.isArray(existingInv.lineItems) ? (existingInv.lineItems as any[]) : [];
      assertIssuable(existingInv, await totalsFor(existingInv, items, client, existingInv.gstType));
    }
    // A due date before the new invoice date keeps its payment term, counted from today.
    let dueDate = existingInv.dueDate;
    if (dueDate && String(dueDate).slice(0, 10) < date) {
      const day = (d: string) => Date.parse(`${d.slice(0, 10)}T00:00:00Z`);
      const term = existingInv.invoiceDate ? Math.max(0, day(String(dueDate)) - day(String(existingInv.invoiceDate))) : 0;
      dueDate = new Date(day(date) + term).toISOString().slice(0, 10);
    }
    const alloc = await allocateDocumentNumber(tx, { kind: "INVOICE", date });
    const [row] = await tx
      .update(invoicesTable)
      .set({
        invoiceType: "TAX_INVOICE",
        originalProformaNumber: existingInv.number,
        number: alloc.number,
        financialYear: alloc.financialYear,
        invoiceDate: date,
        dueDate,
        proformaConvertedAt: new Date(),
        status: isDraft ? "SENT" : existingInv.status,
        updatedAt: new Date(),
        updatedBy: (req as any).userId,
      })
      .where(eq(invoicesTable.id, id))
      .returning();
    return row;
  });
  return res.json(updated);
}));

// ---------------------------------------------------------------------------------------------
// Update, cancel, delete
// ---------------------------------------------------------------------------------------------

router.patch("/:id", requirePermission("invoices.edit"), validateBody(UpdateInvoiceBody), asyncHandler(async (req, res) => {
  const id = req.params.id as string;
  if (!isValidUUID(id)) throw createError("Invalid invoice ID format", 400);
  const body = req.body ?? {};
  validateLineItems(body, "Invoices");
  const fields = readFields(body);
  const incomingItems = extractItems(body);
  const userId = (req as any).userId as string | undefined;

  const result = await db.transaction(async (tx) => {
    const [existing] = await tx.select().from(invoicesTable).where(and(eq(invoicesTable.id, id), isNull(invoicesTable.deletedAt))).for("update");
    if (!existing) throw createError("Invoice not found", 404);
    if (existing.status === "CANCELLED") throw createError("A cancelled invoice cannot be edited", 409, "INVOICE_CANCELLED");
    const issued = existing.status !== "DRAFT";

    if (fields.status === "PAID") throw createError("Record a payment to mark an invoice as paid", 400, "INVALID_STATUS", "status");
    if (fields.status === "CANCELLED") throw createError("Use POST /invoices/:id/cancel (a reason is required)", 400, "INVALID_STATUS", "status");
    if (fields.status === "DRAFT" && issued) throw createError("An issued invoice cannot go back to draft", 409, "INVOICE_ISSUED", "status");
    if (existing.status === "PAID" && fields.status && fields.status !== "PAID") {
      throw createError("A paid invoice keeps its status; remove the payment to reopen it", 409, "INVOICE_PAID", "status");
    }

    const existingItems = Array.isArray(existing.lineItems) ? (existing.lineItems as any[]) : [];
    const items = incomingItems ?? existingItems;
    if (!issued) {
      // Another client: drop the previous client's details that were not sent again.
      const clientChanged = fields.clientId !== undefined && fields.clientId !== existing.clientId;
      if (clientChanged) for (const key of CLIENT_DETAIL_FIELDS) if (!(key in fields)) fields[key] = null;
      // The place of supply follows the state (or client) being saved, unless the caller names one itself.
      if (fields.placeOfSupply === undefined && fields.clientState !== undefined) {
        fields.placeOfSupply = fields.clientState ?? (await loadClient(fields.clientId ?? existing.clientId))?.state ?? null;
      }
    }
    const merged: Record<string, any> = {
      clientId: existing.clientId,
      invoiceType: existing.invoiceType,
      invoiceDate: existing.invoiceDate,
      currency: existing.currency,
      discount: existing.discount,
      discountType: existing.discountType,
      clientGstin: existing.clientGstin,
      clientState: existing.clientState,
      placeOfSupply: existing.placeOfSupply,
      gstType: existing.gstType,
      ...fields,
    };
    const client = await loadClient(merged.clientId);

    const set: Record<string, any> = { updatedAt: new Date(), updatedBy: userId };

    if (issued) {
      // Lines and tax-relevant fields are frozen once issued. Same values are fine (a form re-sends them).
      // Compare against what the user saw: invoice value, else the client master value the list shows.
      const effective: Record<string, any> = {
        ...existing,
        invoiceDate: existing.invoiceDate ? String(existing.invoiceDate).slice(0, 10) : existing.invoiceDate,
        clientGstin: existing.clientGstin ?? client?.gstin ?? null,
        clientState: existing.clientState ?? client?.state ?? null,
        placeOfSupply: existing.placeOfSupply ?? existing.clientState ?? client?.state ?? null,
      };
      const changed = LOCKED_WHEN_ISSUED.filter((k) => k in fields && String(fields[k] ?? "") !== String(effective[k] ?? ""));
      if (changed.length > 0) {
        throw createError(`An issued invoice cannot change: ${changed.join(", ")}. Cancel it and issue a new one.`, 409, "INVOICE_ISSUED");
      }
      if (incomingItems) {
        const recomputed = await totalsFor(merged, items, client, existing.gstType);
        const same =
          recomputed.lines.length === existingItems.length &&
          recomputed.subtotal === toMoney(existing.subtotal) &&
          recomputed.taxAmount === toMoney(existing.taxAmount) &&
          recomputed.total === toMoney(existing.total);
        if (!same) throw createError("The line items of an issued invoice cannot be edited. Cancel it and issue a new one.", 409, "INVOICE_ISSUED", "lineItems");
      }
      if ("number" in fields && fields.number && fields.number !== existing.number) {
        throw createError("The number of an issued invoice cannot change", 409, "INVOICE_ISSUED", "number");
      }
      for (const key of EDITABLE_WHEN_ISSUED) if (key in fields) set[key] = fields[key];
      if (fields.status && ["SENT", "VIEWED", "OVERDUE"].includes(fields.status)) set.status = fields.status;
    } else {
      // Draft: everything editable, totals recomputed from the lines.
      const totals = await totalsFor(merged, items, client);
      const nextStatus = fields.status ?? existing.status ?? "DRAFT";
      if (nextStatus !== "DRAFT") assertIssuable(merged, totals);
      const { number: _n, status: _s, ...rest } = fields;
      Object.assign(set, rest, totalsColumns(totals, merged), { status: nextStatus });
      await tx.delete(invoiceItemsTable).where(eq(invoiceItemsTable.invoiceId, id));
      if (totals.lines.length > 0) await tx.insert(invoiceItemsTable).values(childRows(totals, "invoiceId", id, userId) as any);
      if (fields.placeOfSupply !== undefined || fields.clientState !== undefined) {
        set.placeOfSupply = merged.placeOfSupply ?? merged.clientState ?? null;
      }
      // Number and financial year: a new date in another financial year, or a different requested number, re-allocates.
      const date = merged.invoiceDate ?? todayIST();
      const fy = financialYearOf(date);
      const typeChanged = merged.invoiceType !== existing.invoiceType;
      const requested = fields.number && fields.number !== existing.number ? fields.number : null;
      if (fy !== existing.financialYear || requested || typeChanged) {
        const alloc = await allocateDocumentNumber(tx, { kind: kindOf(merged.invoiceType), date, requested });
        set.number = alloc.number;
        set.financialYear = alloc.financialYear;
      }
      if (!existing.invoiceDate && !fields.invoiceDate) set.invoiceDate = date;
    }

    const [row] = await tx.update(invoicesTable).set(set as any).where(eq(invoicesTable.id, id)).returning();
    return row;
  }).catch((err) => {
    if (isUniqueViolation(err)) throw createError("That invoice number is already in use", 409, "NUMBER_TAKEN", "number");
    throw err;
  });

  await writeBackClient(result.clientId, fields, body);
  const resultClient = await loadClient(result.clientId).catch((): null => null);
  return res.json({ ...result, warnings: await warningsFor(result as any, resultClient) });
}));

/** Expenses charged on an invoice that is cancelled or deleted can be charged again. */
async function releaseBilledExpenses(tx: any, invoiceId: string) {
  await tx.update(employeeExpensesTable).set({ billedInvoiceId: null, updatedAt: new Date() }).where(eq(employeeExpensesTable.billedInvoiceId, invoiceId));
}

// Cancel an invoice (issued invoices are cancelled, never deleted). A reason is required.
router.post("/:id/cancel", requirePermission("invoices.edit"), validateBody(CancelInvoiceBody, "A cancellation reason is required"), asyncHandler(async (req, res) => {
  const id = req.params.id as string;
  if (!isValidUUID(id)) throw createError("Invalid invoice ID format", 400);
  const reason = cleanText(req.body?.reason, 500);
  if (!reason || reason.length < 3) throw createError("A cancellation reason is required", 400, "REASON_REQUIRED", "reason");

  const row = await db.transaction(async (tx) => {
    const [inv] = await tx.select().from(invoicesTable).where(and(eq(invoicesTable.id, id), isNull(invoicesTable.deletedAt))).for("update");
    if (!inv) throw createError("Invoice not found", 404);
    if (inv.status === "CANCELLED") throw createError("The invoice is already cancelled", 409, "INVOICE_CANCELLED");
    const paid = await tx.execute(sql`SELECT COUNT(*) AS n FROM payments WHERE invoice_id = ${id} AND deleted_at IS NULL AND status = 'SUCCESS'`);
    if (Number((paid.rows?.[0] as any)?.n ?? 0) > 0) {
      throw createError("This invoice has payments recorded. Reverse them before cancelling.", 409, "HAS_PAYMENTS");
    }
    const [updated] = await tx
      .update(invoicesTable)
      .set({ status: "CANCELLED", cancelledAt: new Date(), cancelReason: reason, cancelledBy: (req as any).userId, updatedAt: new Date(), updatedBy: (req as any).userId })
      .where(eq(invoicesTable.id, id))
      .returning();
    await releaseBilledExpenses(tx, id);
    return updated;
  });
  logger.info({ invoiceId: id, userId: (req as any).userId }, "Invoice cancelled");
  return res.json(row);
}));

// Soft delete. Only drafts can be deleted; an issued invoice is a tax record and must be cancelled instead.
router.delete("/:id", requirePermission("invoices.delete"), asyncHandler(async (req, res) => {
  const id = req.params.id as string;
  if (!isValidUUID(id)) throw createError("Invalid invoice ID format", 400);
  await db.transaction(async (tx) => {
    const [inv] = await tx.select().from(invoicesTable).where(and(eq(invoicesTable.id, id), isNull(invoicesTable.deletedAt))).for("update");
    if (!inv) throw createError("Invoice not found", 404);
    if (inv.status !== "DRAFT") {
      throw createError("An issued invoice cannot be deleted. Cancel it (with a reason) instead.", 409, "INVOICE_ISSUED");
    }
    await tx.update(invoicesTable).set({ deletedAt: new Date(), deletedBy: (req as any).userId, updatedAt: new Date() }).where(eq(invoicesTable.id, id));
    await releaseBilledExpenses(tx, id);
  });
  return res.status(204).send();
}));

// ---------------------------------------------------------------------------------------------
// Payments
// ---------------------------------------------------------------------------------------------

/** Recomputes the invoice's payment state from its payments (the single source). Run inside the lock. */
async function syncPaymentState(tx: any, invoiceId: string) {
  const [inv] = await tx.select().from(invoicesTable).where(eq(invoicesTable.id, invoiceId));
  const pay = await tx.execute(sql`
    SELECT COALESCE(SUM(amount + COALESCE(tds_amount, 0)), 0) AS collected, MAX(payment_date) AS last_paid
    FROM payments WHERE invoice_id = ${invoiceId} AND deleted_at IS NULL AND status = 'SUCCESS'`);
  const collected = toMoney((pay.rows?.[0] as any)?.collected);
  const total = toMoney(inv.total);
  let status = inv.status;
  let paymentStatus = "PENDING";
  let paidAt: Date | null = null;
  if (total > 0 && collected >= total) {
    status = "PAID";
    paymentStatus = "PAID";
    const last = (pay.rows?.[0] as any)?.last_paid;
    paidAt = last ? new Date(last) : new Date();
  } else {
    if (inv.status === "PAID") status = "SENT";
    if (collected > 0) paymentStatus = "PARTIALLY_PAID";
    else if (inv.paymentStatus === "DELAYED_PAYMENT" || inv.paymentStatus === "OVERDUE") paymentStatus = inv.paymentStatus;
  }
  await tx.update(invoicesTable).set({ status, paymentStatus, paidAt, updatedAt: new Date() }).where(eq(invoicesTable.id, invoiceId));
  return { collected, total, remaining: round2(Math.max(0, total - collected)), status, paymentStatus };
}

// GET /api/invoices/:id/payments: list all recorded payments and TDS
router.get("/:id/payments", requirePermission("invoices.view"), asyncHandler(async (req, res) => {
  const invoiceId = req.params.id as string;
  if (!isValidUUID(invoiceId)) throw createError("Invalid invoice ID format", 400);

  const [inv] = await db.select({ total: invoicesTable.total }).from(invoicesTable).where(and(eq(invoicesTable.id, invoiceId), isNull(invoicesTable.deletedAt)));
  if (!inv) throw createError("Invoice not found", 404);
  const rows = await db
    .select()
    .from(paymentsTable)
    .where(and(eq(paymentsTable.invoiceId, invoiceId), isNull(paymentsTable.deletedAt)))
    .orderBy(desc(paymentsTable.paymentDate));

  const totalPaid = sumMoney(rows.filter((p) => p.status === "SUCCESS").map((p) => toMoney(p.amount) + toMoney(p.tdsAmount)));
  const invoiceTotal = toMoney(inv.total);
  return res.json({
    payments: rows,
    totalPaid,
    remaining: round2(Math.max(0, invoiceTotal - totalPaid)),
    invoiceTotal,
  });
}));

// POST /api/invoices/:id/payments: record a payment (with optional TDS); status is derived from the payments
router.post("/:id/payments", requirePermission("invoices.edit"), validateBody(RecordInvoicePaymentBody), asyncHandler(async (req, res) => {
  const invoiceId = req.params.id as string;
  if (!isValidUUID(invoiceId)) throw createError("Invalid invoice ID format", 400);

  const { amount, tdsAmount = 0, paymentMethod = "BANK_TRANSFER", referenceNumber, paymentDate, notes } = req.body || {};
  const numAmount = toMoney(amount, NaN);
  if (!Number.isFinite(numAmount) || numAmount <= 0) throw createError("Payment amount must be greater than zero", 400, "INVALID_AMOUNT", "amount");
  const numTds = toMoney(tdsAmount, NaN);
  if (!Number.isFinite(numTds) || numTds < 0) throw createError("TDS amount cannot be negative", 400, "INVALID_AMOUNT", "tdsAmount");
  const method = String(paymentMethod || "BANK_TRANSFER").toUpperCase().replace(/[\s-]+/g, "_");
  if (!PAYMENT_METHODS.includes(method)) throw createError(`paymentMethod must be one of ${PAYMENT_METHODS.join(", ")}`, 400, undefined, "paymentMethod");
  let when = new Date();
  if (paymentDate) {
    when = new Date(paymentDate);
    if (Number.isNaN(when.getTime())) throw createError("paymentDate is not a valid date", 400, undefined, "paymentDate");
    if (when.getTime() > Date.now() + 24 * 3600 * 1000) throw createError("paymentDate cannot be in the future", 400, undefined, "paymentDate");
  }

  const out = await db.transaction(async (tx) => {
    const [inv] = await tx.select().from(invoicesTable).where(and(eq(invoicesTable.id, invoiceId), isNull(invoicesTable.deletedAt))).for("update");
    if (!inv) throw createError("Invoice not found", 404);
    if (inv.status === "DRAFT") throw createError("Issue the invoice before recording payments", 409, "INVOICE_DRAFT");
    if (inv.status === "CANCELLED") throw createError("A cancelled invoice cannot receive payments", 409, "INVOICE_CANCELLED");

    const pay = await tx.execute(sql`
      SELECT COALESCE(SUM(amount + COALESCE(tds_amount, 0)), 0) AS collected
      FROM payments WHERE invoice_id = ${invoiceId} AND deleted_at IS NULL AND status = 'SUCCESS'`);
    const before = toMoney((pay.rows?.[0] as any)?.collected);
    const remaining = round2(toMoney(inv.total) - before);
    if (round2(numAmount + numTds) > remaining) {
      throw createError(`Payment (with TDS) of ${round2(numAmount + numTds)} is more than the balance due of ${Math.max(0, remaining)}`, 409, "OVERPAYMENT", "amount");
    }

    const [payment] = await tx
      .insert(paymentsTable)
      .values({
        invoiceId,
        amount: numAmount,
        tdsAmount: numTds,
        paymentMethod: method,
        referenceNumber: cleanText(referenceNumber, 100),
        paymentDate: when,
        status: "SUCCESS",
        notes: cleanText(notes, 1000),
        createdBy: (req as any).userId,
      })
      .returning();
    const state = await syncPaymentState(tx, invoiceId);
    return { payment, state };
  });

  return res.status(201).json({
    payment: out.payment,
    totalCollected: out.state.collected,
    remaining: out.state.remaining,
    status: out.state.status,
    paymentStatus: out.state.paymentStatus,
  });
}));

// DELETE /api/invoices/:id/payments/:paymentId: soft-delete (reverse) a payment and re-derive the invoice state
router.delete("/:id/payments/:paymentId", requirePermission("invoices.delete"), asyncHandler(async (req, res) => {
  const invoiceId = req.params.id as string;
  const paymentId = req.params.paymentId as string;
  if (!isValidUUID(invoiceId) || !isValidUUID(paymentId)) throw createError("Invalid ID format", 400);
  const state = await db.transaction(async (tx) => {
    const [inv] = await tx.select().from(invoicesTable).where(and(eq(invoicesTable.id, invoiceId), isNull(invoicesTable.deletedAt))).for("update");
    if (!inv) throw createError("Invoice not found", 404);
    const [reversed] = await tx
      .update(paymentsTable)
      .set({ deletedAt: new Date(), deletedBy: (req as any).userId, updatedAt: new Date() })
      .where(and(eq(paymentsTable.id, paymentId), eq(paymentsTable.invoiceId, invoiceId), isNull(paymentsTable.deletedAt)))
      .returning({ id: paymentsTable.id });
    if (!reversed) throw createError("Payment not found", 404);
    return syncPaymentState(tx, invoiceId);
  });
  return res.json({ totalCollected: state.collected, remaining: state.remaining, status: state.status, paymentStatus: state.paymentStatus });
}));

// Record payment and track delayed payment behaviour. PAID records a payment for the remaining balance so the
// payments table stays the single source of paid amounts.
router.patch("/:id/payment", requirePermission("invoices.edit"), validateBody(UpdateInvoicePaymentDetailsBody), asyncHandler(async (req, res) => {
  const id = req.params.id as string;
  if (!isValidUUID(id)) throw createError("Invalid invoice ID format", 400);

  const { paymentStatus, delayedDays, paymentNotes } = req.body ?? {};
  if (paymentStatus !== undefined && !PAYMENT_STATUSES.includes(String(paymentStatus))) {
    throw createError(`paymentStatus must be one of ${PAYMENT_STATUSES.join(", ")}`, 400, undefined, "paymentStatus");
  }
  let days: number | undefined;
  if (delayedDays !== undefined && delayedDays !== null && delayedDays !== "") {
    days = Number(delayedDays);
    if (!Number.isFinite(days) || days < 0 || days > 3650) throw createError("delayedDays must be between 0 and 3650", 400, undefined, "delayedDays");
  }

  const updated = await db.transaction(async (tx) => {
    const [inv] = await tx.select().from(invoicesTable).where(and(eq(invoicesTable.id, id), isNull(invoicesTable.deletedAt))).for("update");
    if (!inv) throw createError("Invoice not found", 404);
    if (inv.status === "DRAFT") throw createError("Issue the invoice before recording payment details", 409, "INVOICE_DRAFT");
    if (inv.status === "CANCELLED") throw createError("A cancelled invoice cannot be updated", 409, "INVOICE_CANCELLED");

    const wasDelayed = inv.paymentStatus === "DELAYED_PAYMENT" || toNumber(inv.delayedDays) > 0;
    const isDelayed = paymentStatus === "DELAYED_PAYMENT" || (days ?? 0) > 0;

    if (paymentStatus === "PAID") {
      const pay = await tx.execute(sql`SELECT COALESCE(SUM(amount + COALESCE(tds_amount, 0)), 0) AS collected FROM payments WHERE invoice_id = ${id} AND deleted_at IS NULL AND status = 'SUCCESS'`);
      const remaining = round2(toMoney(inv.total) - toMoney((pay.rows?.[0] as any)?.collected));
      if (remaining > 0) {
        await tx.insert(paymentsTable).values({
          invoiceId: id, amount: remaining, tdsAmount: 0, paymentMethod: "OTHER", paymentDate: new Date(), status: "SUCCESS",
          notes: "Marked as paid in full", createdBy: (req as any).userId,
        });
      }
      await syncPaymentState(tx, id);
    }

    const set: Record<string, any> = { updatedAt: new Date() };
    if (paymentStatus !== undefined && paymentStatus !== "PAID") set.paymentStatus = paymentStatus;
    if (days !== undefined) set.delayedDays = days;
    if (paymentNotes !== undefined) set.paymentNotes = cleanText(paymentNotes, 2000);
    const [row] = await tx.update(invoicesTable).set(set as any).where(eq(invoicesTable.id, id)).returning();

    // The client's behaviour flag moves only when this call newly marks the invoice as delayed.
    if (inv.clientId && isDelayed && !wasDelayed) {
      const [client] = await tx.select().from(clientsTable).where(eq(clientsTable.id, inv.clientId));
      if (client) {
        const count = parseInt(client.delayCount || "0", 10) + 1;
        await tx.update(clientsTable).set({
          delayCount: String(count),
          paymentBehavior: count > 1 ? "FREQUENT_DELAYED" : "ONE_TIME_DELAYED",
          updatedAt: new Date(),
        }).where(eq(clientsTable.id, inv.clientId));
      }
    }
    return row;
  });
  return res.json(updated);
}));

// ---------------------------------------------------------------------------------------------
// Exports (company details come from the settings only)
// ---------------------------------------------------------------------------------------------

function exportName(prefix: string, number: string | null | undefined, clientName: string | null | undefined, ext: string) {
  const client = (clientName || "Client").replace(/[^a-zA-Z0-9_-]/g, "_");
  return `${prefix}_${(number || "Draft").replace(/[^a-zA-Z0-9_-]/g, "_")}_${client}.${ext}`;
}

async function sendExcel(res: any, inv: any) {
  const company = await getCompanySettings();
  const buffer = await generateInvoiceMasterExcel(inv, company);
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", `attachment; filename="${exportName("Invoice", inv.number || inv.invoiceNumber, inv.clientName, "xlsx")}"`);
  res.setHeader("Content-Length", buffer.length);
  return res.send(buffer);
}

async function sendPdf(res: any, inv: any) {
  const company = await getCompanySettings();
  const pdf = await generateInvoiceMasterPdf(inv, company);
  if (pdf && pdf.length > 0) {
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${exportName("Invoice", inv.number || inv.invoiceNumber, inv.clientName, "pdf")}"`);
    res.setHeader("Content-Length", pdf.length);
    return res.send(pdf);
  }
  // Graceful fallback to printable Master HTML if headless browser environment is unavailable
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  return res.send(generateInvoiceMasterHtml(inv, company));
}

// POST /api/invoices/export-excel
router.post("/export-excel", requirePermission("invoices.view"), validateBody(ExportInvoiceExcelBody), asyncHandler(async (req, res) => {
  if (!req.body || typeof req.body !== "object") throw createError("Missing invoice data", 400);
  return sendExcel(res, req.body);
}));

// GET /api/invoices/:id/excel
router.get("/:id/excel", requirePermission("invoices.view"), asyncHandler(async (req, res) => {
  const invoiceId = req.params.id as string;
  if (!isValidUUID(invoiceId)) throw createError("Invalid invoice ID format", 400);
  const row = await fetchInvoice(invoiceId);
  if (!row) throw createError("Invoice not found", 404);
  return sendExcel(res, await withLines(row));
}));

// POST /api/invoices/export-pdf
router.post("/export-pdf", requirePermission("invoices.view"), validateBody(ExportInvoicePdfBody), asyncHandler(async (req, res) => {
  if (!req.body || typeof req.body !== "object") throw createError("Missing invoice data", 400);
  return sendPdf(res, req.body);
}));

// GET /api/invoices/:id/pdf
router.get("/:id/pdf", requirePermission("invoices.view"), asyncHandler(async (req, res) => {
  const invoiceId = req.params.id as string;
  if (!isValidUUID(invoiceId)) throw createError("Invalid invoice ID format", 400);
  const row = await fetchInvoice(invoiceId);
  if (!row) throw createError("Invoice not found", 404);
  return sendPdf(res, await withLines(row));
}));

export default router;
