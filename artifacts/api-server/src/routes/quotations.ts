import { Router } from "express";
import { db } from "@workspace/db";
import { quotationsTable, quotationItemsTable, invoicesTable, invoiceItemsTable, clientsTable } from "@workspace/db/schema";
import { eq, desc, and, isNull, ne, sql } from "drizzle-orm";
import { parseOptInPage, setTotalCount, countWhere } from "../lib/pagination";
import { asyncHandler } from "../lib/asyncHandler";
import { createError } from "../middleware/errorHandler";
import { sanitizeAndValidate, validateLineItems, isValidUUID } from "../lib/validation";
import { requirePermission } from "../middleware/auth";
import { getCompanySettings } from "../lib/companySettings";
import { allocateDocumentNumber, isUniqueViolation } from "../lib/documentNumbers";
import { childRows, cleanText, extractItems, normalizeGstin, pickFields, requireIsoDate, runTotals } from "../lib/financeDocs";
import { gstTypeWarnings, lineItemsJson, resolveGstType, round2, todayIST, toNumber, type DocumentTotals } from "../lib/money";
import { validateBody } from "../middleware/validate";
import { CreateQuotationBody, UpdateQuotationBody } from "@workspace/api-zod";

const router = Router();

const QUOTATION_STATUSES = ["DRAFT", "SENT", "ACCEPTED", "DECLINED", "APPROVED", "REJECTED", "EXPIRED"];

/** Columns a client may send. Numbers, totals, ids and audit fields are server-controlled. */
const WRITABLE_FIELDS = [
  "clientId", "status", "quotationDate", "validUntil", "dueDate", "currency", "gstType", "discount", "discountType",
  "companyName", "companyPhone", "companyGstin", "companyAddress", "companyCity", "companyPostal", "companyState",
  "companyEmail", "companyPan", "logoUrl", "clientName", "clientPhone", "clientGstin", "clientAddress", "clientCity",
  "clientPostal", "clientState", "clientEmail", "clientPan", "billingAddress", "shippingAddress", "notes",
  "termsAndConditions", "signatureText", "bankDetails",
] as const;

function readFields(body: any): Record<string, any> {
  const out = sanitizeAndValidate(pickFields(body, [...WRITABLE_FIELDS, "number"]), {
    uuids: ["clientId"],
    enums: {
      status: QUOTATION_STATUSES,
      discountType: ["FIXED", "PERCENT", "AMOUNT"],
      gstType: ["CGST_SGST", "IGST", "UTGST", "NONE"],
    },
  });
  for (const key of ["quotationDate", "validUntil", "dueDate"]) {
    if (out[key] != null) out[key] = requireIsoDate(out[key], key);
  }
  if (out.quotationDate && out.validUntil && out.validUntil < out.quotationDate) {
    throw createError("validUntil cannot be before quotationDate", 400, undefined, "validUntil");
  }
  if (out.clientGstin !== undefined) out.clientGstin = normalizeGstin(out.clientGstin, "clientGstin");
  if (out.discountType != null) out.discountType = String(out.discountType).toUpperCase() === "PERCENT" ? "PERCENT" : "AMOUNT";
  if (out.discount != null) {
    const d = Number(out.discount);
    if (!Number.isFinite(d) || d < 0) throw createError("discount must be zero or more", 400, undefined, "discount");
    out.discount = d;
  }
  if (out.currency != null) {
    out.currency = String(out.currency).trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(out.currency)) throw createError("currency must be a 3-letter code", 400, undefined, "currency");
  }
  if (out.number != null) out.number = cleanText(out.number, 40);
  return out;
}

async function gstInputFor(fields: Record<string, any>, clientState: string | null, clientGstin: string | null) {
  const company = await getCompanySettings();
  return {
    companyState: company.state,
    companyStateCode: company.stateCode,
    companyGstin: company.gstin,
    placeOfSupply: fields.clientState ?? clientState,
    clientGstin: fields.clientGstin ?? clientGstin,
    requested: fields.gstType ?? null,
  };
}

async function totalsFor(fields: Record<string, any>, items: any[], clientState: string | null, clientGstin: string | null): Promise<DocumentTotals> {
  const gstType = resolveGstType(await gstInputFor(fields, clientState, clientGstin));
  return runTotals({ items, discount: fields.discount ?? 0, discountType: fields.discountType, gstType });
}

function totalsColumns(t: DocumentTotals, fields: Record<string, any>) {
  return {
    gstType: t.gstType,
    subtotal: t.subtotal,
    taxAmount: t.taxAmount,
    cgstAmount: t.cgst,
    sgstAmount: t.sgst,
    igstAmount: t.igst,
    discount: round2(toNumber(fields.discount, 0)),
    discountType: String(fields.discountType ?? "").toUpperCase() === "PERCENT" ? "PERCENT" : "AMOUNT",
    discountAmount: t.discountAmount,
    total: t.total,
    lineItems: lineItemsJson(t) as any,
  };
}

async function clientOf(clientId: string | null | undefined) {
  if (!clientId) return null;
  const [client] = await db.select().from(clientsTable).where(and(eq(clientsTable.id, clientId), isNull(clientsTable.deletedAt)));
  if (!client) throw createError("Client not found", 400, "CLIENT_NOT_FOUND", "clientId");
  return client;
}

/** The invoice a quotation was converted to, while it still stands (a deleted or cancelled one frees the quotation). */
async function liveInvoiceId(executor: Pick<typeof db, "select">, invoiceId: string | null) {
  if (!invoiceId) return null;
  const [inv] = await executor.select({ id: invoicesTable.id }).from(invoicesTable)
    .where(and(eq(invoicesTable.id, invoiceId), isNull(invoicesTable.deletedAt), ne(invoicesTable.status, "CANCELLED")));
  return inv?.id ?? null;
}

const CONVERTED_MESSAGE = "This quotation was converted to an invoice and can no longer be changed";

router.get("/", requirePermission("quotations.view"), asyncHandler(async (req, res) => {
  const page = parseOptInPage(req);
  const listQuery = db
    .select({
      id: quotationsTable.id,
      number: quotationsTable.number,
      isProforma: quotationsTable.isProforma,
      proformaNumber: quotationsTable.proformaNumber,
      convertedInvoiceId: sql<string | null>`(SELECT i.id FROM invoices i WHERE i.id = ${quotationsTable.convertedInvoiceId} AND i.deleted_at IS NULL AND i.status IS DISTINCT FROM 'CANCELLED')`,
      clientId: quotationsTable.clientId,
      joinedClientName: clientsTable.companyName,
      status: quotationsTable.status,
      quotationDate: quotationsTable.quotationDate,
      financialYear: quotationsTable.financialYear,
      validUntil: quotationsTable.validUntil,
      dueDate: quotationsTable.dueDate,
      currency: quotationsTable.currency,
      companyName: quotationsTable.companyName,
      companyPhone: quotationsTable.companyPhone,
      companyGstin: quotationsTable.companyGstin,
      companyAddress: quotationsTable.companyAddress,
      companyCity: quotationsTable.companyCity,
      companyPostal: quotationsTable.companyPostal,
      companyState: quotationsTable.companyState,
      companyEmail: quotationsTable.companyEmail,
      companyPan: quotationsTable.companyPan,
      logoUrl: quotationsTable.logoUrl,
      clientName: quotationsTable.clientName,
      clientPhone: quotationsTable.clientPhone,
      clientGstin: quotationsTable.clientGstin,
      clientAddress: quotationsTable.clientAddress,
      clientCity: quotationsTable.clientCity,
      clientPostal: quotationsTable.clientPostal,
      clientState: quotationsTable.clientState,
      clientEmail: quotationsTable.clientEmail,
      clientPan: quotationsTable.clientPan,
      billingAddress: quotationsTable.billingAddress,
      shippingAddress: quotationsTable.shippingAddress,
      lineItems: quotationsTable.lineItems,
      subtotal: quotationsTable.subtotal,
      taxAmount: quotationsTable.taxAmount,
      cgstAmount: quotationsTable.cgstAmount,
      sgstAmount: quotationsTable.sgstAmount,
      igstAmount: quotationsTable.igstAmount,
      gstType: quotationsTable.gstType,
      discount: quotationsTable.discount,
      discountType: quotationsTable.discountType,
      discountAmount: quotationsTable.discountAmount,
      total: quotationsTable.total,
      notes: quotationsTable.notes,
      termsAndConditions: quotationsTable.termsAndConditions,
      signatureText: quotationsTable.signatureText,
      bankDetails: quotationsTable.bankDetails,
      createdAt: quotationsTable.createdAt,
    })
    .from(quotationsTable)
    .leftJoin(clientsTable, eq(quotationsTable.clientId, clientsTable.id))
    .where(isNull(quotationsTable.deletedAt))
    .orderBy(desc(quotationsTable.createdAt), quotationsTable.id)
    .$dynamic();
  const rows = await (page.requested ? listQuery.limit(page.limit).offset(page.offset) : listQuery);
  setTotalCount(res, page.requested ? await countWhere(quotationsTable, isNull(quotationsTable.deletedAt)) : rows.length);

  return res.json(rows.map((r) => ({ ...r, clientName: r.clientName || r.joinedClientName || null })));
}));

router.get("/:id", requirePermission("quotations.view"), asyncHandler(async (req, res) => {
  const id = req.params.id as string;
  if (!isValidUUID(id)) throw createError("Invalid quotation ID format", 400);
  const [row] = await db.select().from(quotationsTable).where(and(eq(quotationsTable.id, id), isNull(quotationsTable.deletedAt)));
  if (!row) throw createError("Not found", 404);
  return res.json(row);
}));

router.post("/", requirePermission("quotations.create"), validateBody(CreateQuotationBody), asyncHandler(async (req, res) => {
  const body = req.body ?? {};
  validateLineItems(body, "Quotations");
  const fields = readFields(body);
  const items = extractItems(body) ?? [];
  const client = await clientOf(fields.clientId);
  const totals = await totalsFor(fields, items, client?.state ?? null, client?.gstin ?? null);
  const quotationDate = fields.quotationDate ?? todayIST();
  const userId = (req as any).userId as string | undefined;

  try {
    const row = await db.transaction(async (tx) => {
      const alloc = await allocateDocumentNumber(tx, { kind: "QUOTATION", date: quotationDate, requested: fields.number });
      const { number: _n, quotationDate: _d, ...rest } = fields;
      const [created] = await tx
        .insert(quotationsTable)
        .values({
          ...rest,
          ...totalsColumns(totals, fields),
          number: alloc.number,
          financialYear: alloc.financialYear,
          quotationDate,
          status: fields.status ?? "DRAFT",
          createdBy: userId,
          updatedBy: userId,
        } as any)
        .returning();
      if (totals.lines.length > 0) await tx.insert(quotationItemsTable).values(childRows(totals, "quotationId", created.id, userId, true) as any);
      return created;
    });
    return res.status(201).json({ ...row, warnings: gstTypeWarnings(await gstInputFor(fields, client?.state ?? null, client?.gstin ?? null)) });
  } catch (err) {
    if (isUniqueViolation(err)) throw createError("That quotation number is already in use", 409, "NUMBER_TAKEN", "number");
    throw err;
  }
}));

router.patch("/:id", requirePermission("quotations.edit"), validateBody(UpdateQuotationBody), asyncHandler(async (req, res) => {
  const id = req.params.id as string;
  if (!isValidUUID(id)) throw createError("Invalid quotation ID format", 400);
  const body = req.body ?? {};
  validateLineItems(body, "Quotations");
  const fields = readFields(body);
  const incoming = extractItems(body);
  const userId = (req as any).userId as string | undefined;

  const row = await db.transaction(async (tx) => {
    const [existing] = await tx.select().from(quotationsTable).where(and(eq(quotationsTable.id, id), isNull(quotationsTable.deletedAt))).for("update");
    if (!existing) throw createError("Not found", 404);
    if (await liveInvoiceId(tx, existing.convertedInvoiceId)) throw createError(CONVERTED_MESSAGE, 409, "ALREADY_CONVERTED");
    // Another client: the stored name and PAN belong to the previous one.
    if (fields.clientId !== undefined && fields.clientId !== existing.clientId) {
      fields.clientName ??= null;
      fields.clientPan ??= null;
    }

    const merged: Record<string, any> = {
      clientId: existing.clientId,
      discount: existing.discount,
      discountType: existing.discountType,
      clientState: existing.clientState,
      clientGstin: existing.clientGstin,
      gstType: existing.gstType,
      quotationDate: existing.quotationDate,
      ...fields,
    };
    const client = await clientOf(merged.clientId);
    const items = incoming ?? (Array.isArray(existing.lineItems) ? (existing.lineItems as any[]) : []);
    const totals = await totalsFor(merged, items, client?.state ?? null, client?.gstin ?? null);

    const { number: _n, ...rest } = fields;
    const set: Record<string, any> = { ...rest, ...totalsColumns(totals, merged), updatedAt: new Date(), updatedBy: userId };

    await tx.delete(quotationItemsTable).where(eq(quotationItemsTable.quotationId, id));
    if (totals.lines.length > 0) await tx.insert(quotationItemsTable).values(childRows(totals, "quotationId", id, userId, true) as any);

    const date = merged.quotationDate ?? todayIST();
    const requested = fields.number && fields.number !== existing.number ? fields.number : null;
    const fy = (await import("../lib/money")).financialYearOf(date);
    if (requested || fy !== existing.financialYear) {
      const alloc = await allocateDocumentNumber(tx, { kind: "QUOTATION", date, requested });
      set.number = alloc.number;
      set.financialYear = alloc.financialYear;
    }
    const [updated] = await tx.update(quotationsTable).set(set as any).where(eq(quotationsTable.id, id)).returning();
    return updated;
  }).catch((err) => {
    if (isUniqueViolation(err)) throw createError("That quotation number is already in use", 409, "NUMBER_TAKEN", "number");
    throw err;
  });
  return res.json(row);
}));

// Soft delete: the number stays used and the row stays in the database.
router.delete("/:id", requirePermission("quotations.delete"), asyncHandler(async (req, res) => {
  const id = req.params.id as string;
  if (!isValidUUID(id)) throw createError("Invalid quotation ID format", 400);
  const [existing] = await db.select({ convertedInvoiceId: quotationsTable.convertedInvoiceId }).from(quotationsTable).where(eq(quotationsTable.id, id));
  if (await liveInvoiceId(db, existing?.convertedInvoiceId ?? null)) throw createError(CONVERTED_MESSAGE, 409, "ALREADY_CONVERTED");
  const [row] = await db
    .update(quotationsTable)
    .set({ deletedAt: new Date(), deletedBy: (req as any).userId, updatedAt: new Date() })
    .where(and(eq(quotationsTable.id, id), isNull(quotationsTable.deletedAt)))
    .returning({ id: quotationsTable.id });
  if (!row) throw createError("Not found", 404);
  return res.status(204).send();
}));

/** Shared by both conversions: one transaction, the quotation is locked, and a second conversion is refused. */
async function convertQuotation(req: any, res: any, mode: "TAX_INVOICE" | "PROFORMA") {
  const id = req.params.id as string;
  if (!isValidUUID(id)) throw createError("Invalid quotation ID format", 400);
  const userId = req.userId as string | undefined;

  const invoice = await db.transaction(async (tx) => {
    const [quot] = await tx.select().from(quotationsTable).where(and(eq(quotationsTable.id, id), isNull(quotationsTable.deletedAt))).for("update");
    if (!quot) throw createError("Quotation not found", 404);
    if (await liveInvoiceId(tx, quot.convertedInvoiceId)) {
      throw createError("This quotation was already converted to an invoice", 409, "ALREADY_CONVERTED");
    }
    const client = await clientOf(quot.clientId);
    const items = Array.isArray(quot.lineItems) ? (quot.lineItems as any[]) : [];
    const company = await getCompanySettings();
    const gstType = resolveGstType({
      companyState: company.state,
      companyStateCode: company.stateCode,
      companyGstin: company.gstin,
      placeOfSupply: quot.clientState ?? client?.state ?? null,
      clientGstin: quot.clientGstin ?? client?.gstin ?? null,
      requested: quot.gstType,
    });
    const discountType = String(quot.discountType ?? "").toUpperCase() === "PERCENT" ? "PERCENT" : "FIXED";
    const totals = runTotals({ items, discount: quot.discount ?? 0, discountType, gstType });

    const today = todayIST();
    const alloc = await allocateDocumentNumber(tx, { kind: mode === "PROFORMA" ? "PROFORMA" : "INVOICE", date: today });
    const [inv] = await tx
      .insert(invoicesTable)
      .values({
        number: alloc.number,
        financialYear: alloc.financialYear,
        invoiceType: mode,
        clientId: quot.clientId,
        status: "DRAFT",
        paymentStatus: "PENDING",
        invoiceDate: today,
        currency: quot.currency || "INR",
        gstType: totals.gstType,
        subtotal: totals.subtotal,
        taxAmount: totals.taxAmount,
        cgstAmount: totals.cgst,
        sgstAmount: totals.sgst,
        igstAmount: totals.igst,
        discount: round2(toNumber(quot.discount, 0)),
        discountType,
        discountAmount: totals.discountAmount,
        total: totals.total,
        lineItems: lineItemsJson(totals) as any,
        notes: quot.notes,
        companyGstin: quot.companyGstin,
        clientGstin: quot.clientGstin,
        placeOfSupply: quot.clientState ?? client?.state ?? null,
        // The editor saves the address as clientAddress: the invoice prints billingAddress.
        billingAddress: quot.billingAddress || quot.clientAddress,
        clientPhone: quot.clientPhone,
        clientEmail: quot.clientEmail,
        clientPan: quot.clientPan,
        clientCity: quot.clientCity,
        clientPostalCode: quot.clientPostal,
        clientState: quot.clientState,
        shippingAddress: quot.shippingAddress,
        termsAndConditions: quot.termsAndConditions,
        bankDetails: quot.bankDetails as any,
        createdBy: userId,
        updatedBy: userId,
      } as any)
      .returning();
    if (totals.lines.length > 0) await tx.insert(invoiceItemsTable).values(childRows(totals, "invoiceId", inv.id, userId) as any);

    await tx
      .update(quotationsTable)
      .set({
        status: "APPROVED",
        convertedInvoiceId: inv.id,
        ...(mode === "PROFORMA" ? { isProforma: "true", proformaNumber: alloc.number } : {}),
        updatedAt: new Date(),
        updatedBy: userId,
      })
      .where(eq(quotationsTable.id, id));
    return inv;
  });
  return res.status(201).json(invoice);
}

router.post("/:id/convert-to-invoice", requirePermission("quotations.edit"), requirePermission("invoices.create"), asyncHandler(async (req, res) => {
  return convertQuotation(req, res, "TAX_INVOICE");
}));

router.post("/:id/convert-to-proforma-invoice", requirePermission("quotations.edit"), requirePermission("invoices.create"), asyncHandler(async (req, res) => {
  return convertQuotation(req, res, "PROFORMA");
}));

export default router;
