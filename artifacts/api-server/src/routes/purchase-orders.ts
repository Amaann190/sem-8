import { Router } from "express";
import { db } from "@workspace/db";
import { purchaseOrdersTable, purchaseOrderItemsTable, clientsTable, vendorsTable } from "@workspace/db/schema";
import { eq, desc, and, isNull } from "drizzle-orm";
import { parseOptInPage, setTotalCount, countWhere } from "../lib/pagination";
import { asyncHandler } from "../lib/asyncHandler";
import { createError } from "../middleware/errorHandler";
import { sanitizeAndValidate, validateLineItems, isValidUUID } from "../lib/validation";
import { requirePermission } from "../middleware/auth";
import { getCompanySettings } from "../lib/companySettings";
import { allocateDocumentNumber, isUniqueViolation } from "../lib/documentNumbers";
import { childRows, cleanText, extractItems, normalizeGstin, pickFields, requireIsoDate, runTotals } from "../lib/financeDocs";
import { financialYearOf, lineItemsJson, resolveGstType, round2, todayIST, toMoney, toNumber, type DocumentTotals } from "../lib/money";
import { validateBody } from "../middleware/validate";
import { CreatePurchaseOrderBody, ReceivePurchaseOrderBody, UpdatePurchaseOrderBody } from "@workspace/api-zod";

const router = Router();

const PO_STATUSES = ["DRAFT", "SENT", "APPROVED", "ORDERED", "PARTIALLY_RECEIVED", "RECEIVED", "CANCELLED"];
const PAYMENT_MODES = ["BANK_TRANSFER", "UPI", "CREDIT_CARD", "CASH", "CHEQUE", "OTHER"];

/** Columns a client may send. Numbers, totals, receipt/ITC state, ids and audit fields are server-controlled. */
const WRITABLE_FIELDS = [
  "clientId", "vendorId", "status", "orderDate", "deliveryDate", "currency", "gstType", "discount", "discountType",
  "companyGstin", "vendorGstin", "vendorNameSnapshot", "billingAddress", "shippingAddress", "paymentMode", "notes",
  "termsAndConditions",
] as const;

function readFields(body: any): Record<string, any> {
  const out = sanitizeAndValidate(pickFields(body, [...WRITABLE_FIELDS, "number"]), {
    uuids: ["clientId", "vendorId"],
    enums: {
      status: PO_STATUSES,
      paymentMode: PAYMENT_MODES,
      discountType: ["FIXED", "PERCENT", "AMOUNT"],
      gstType: ["CGST_SGST", "IGST", "UTGST", "NONE"],
    },
  });
  for (const key of ["orderDate", "deliveryDate"]) {
    if (out[key] != null) out[key] = requireIsoDate(out[key], key);
  }
  if (out.orderDate && out.deliveryDate && out.deliveryDate < out.orderDate) {
    throw createError("deliveryDate cannot be before orderDate", 400, undefined, "deliveryDate");
  }
  if (out.vendorGstin !== undefined) out.vendorGstin = normalizeGstin(out.vendorGstin, "vendorGstin");
  if (out.companyGstin !== undefined) out.companyGstin = normalizeGstin(out.companyGstin, "companyGstin");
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

async function totalsFor(fields: Record<string, any>, items: any[]): Promise<DocumentTotals> {
  const company = await getCompanySettings();
  // A purchase is intra-state when the vendor's state matches the company state: the GSTIN on the order decides,
  // else the state (or GSTIN) saved on the chosen vendor or client.
  let party: { state: string | null; gstin: string | null } | undefined;
  if (!fields.vendorGstin && fields.vendorId) {
    [party] = await db.select({ state: vendorsTable.state, gstin: vendorsTable.gstin }).from(vendorsTable).where(eq(vendorsTable.id, fields.vendorId));
  } else if (!fields.vendorGstin && fields.clientId) {
    [party] = await db.select({ state: clientsTable.state, gstin: clientsTable.gstin }).from(clientsTable).where(eq(clientsTable.id, fields.clientId));
  }
  const gstType = resolveGstType({
    companyState: company.state,
    companyStateCode: company.stateCode,
    companyGstin: company.gstin,
    placeOfSupply: party?.state ?? null,
    clientGstin: fields.vendorGstin || party?.gstin || null,
    requested: fields.gstType ?? null,
  });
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

async function checkRefs(fields: Record<string, any>) {
  if (fields.clientId) {
    const [c] = await db.select({ id: clientsTable.id }).from(clientsTable).where(and(eq(clientsTable.id, fields.clientId), isNull(clientsTable.deletedAt)));
    if (!c) throw createError("Client not found", 400, "CLIENT_NOT_FOUND", "clientId");
  }
  if (fields.vendorId) {
    const [v] = await db.select({ id: vendorsTable.id, gstin: vendorsTable.gstin, name: vendorsTable.name }).from(vendorsTable).where(eq(vendorsTable.id, fields.vendorId));
    if (!v) throw createError("Vendor not found", 400, "VENDOR_NOT_FOUND", "vendorId");
    return v;
  }
  return null;
}

const PO_COLS = {
  id: purchaseOrdersTable.id,
  number: purchaseOrdersTable.number,
  clientId: purchaseOrdersTable.clientId,
  clientName: clientsTable.companyName,
  vendorId: purchaseOrdersTable.vendorId,
  status: purchaseOrdersTable.status,
  orderDate: purchaseOrdersTable.orderDate,
  financialYear: purchaseOrdersTable.financialYear,
  deliveryDate: purchaseOrdersTable.deliveryDate,
  currency: purchaseOrdersTable.currency,
  gstType: purchaseOrdersTable.gstType,
  companyGstin: purchaseOrdersTable.companyGstin,
  vendorGstin: purchaseOrdersTable.vendorGstin,
  vendorNameSnapshot: purchaseOrdersTable.vendorNameSnapshot,
  billingAddress: purchaseOrdersTable.billingAddress,
  shippingAddress: purchaseOrdersTable.shippingAddress,
  subtotal: purchaseOrdersTable.subtotal,
  taxAmount: purchaseOrdersTable.taxAmount,
  cgstAmount: purchaseOrdersTable.cgstAmount,
  sgstAmount: purchaseOrdersTable.sgstAmount,
  igstAmount: purchaseOrdersTable.igstAmount,
  discount: purchaseOrdersTable.discount,
  discountType: purchaseOrdersTable.discountType,
  discountAmount: purchaseOrdersTable.discountAmount,
  total: purchaseOrdersTable.total,
  receiptNumber: purchaseOrdersTable.receiptNumber,
  receiptUrl: purchaseOrdersTable.receiptUrl,
  receiptDate: purchaseOrdersTable.receiptDate,
  itcEligible: purchaseOrdersTable.itcEligible,
  paymentMode: purchaseOrdersTable.paymentMode,
  notes: purchaseOrdersTable.notes,
  termsAndConditions: purchaseOrdersTable.termsAndConditions,
  lineItems: purchaseOrdersTable.lineItems,
  createdAt: purchaseOrdersTable.createdAt,
};

router.get("/", requirePermission("purchase_orders.view"), asyncHandler(async (req, res) => {
  const page = parseOptInPage(req);
  const listQuery = db
    .select(PO_COLS)
    .from(purchaseOrdersTable)
    .leftJoin(clientsTable, eq(purchaseOrdersTable.clientId, clientsTable.id))
    .where(isNull(purchaseOrdersTable.deletedAt))
    .orderBy(desc(purchaseOrdersTable.createdAt), purchaseOrdersTable.id)
    .$dynamic();
  const rows = await (page.requested ? listQuery.limit(page.limit).offset(page.offset) : listQuery);
  setTotalCount(res, page.requested ? await countWhere(purchaseOrdersTable, isNull(purchaseOrdersTable.deletedAt)) : rows.length);
  return res.json(rows);
}));

router.get("/:id", requirePermission("purchase_orders.view"), asyncHandler(async (req, res) => {
  const id = req.params.id as string;
  if (!isValidUUID(id)) throw createError("Invalid purchase order ID format", 400);
  const [row] = await db
    .select(PO_COLS)
    .from(purchaseOrdersTable)
    .leftJoin(clientsTable, eq(purchaseOrdersTable.clientId, clientsTable.id))
    .where(and(eq(purchaseOrdersTable.id, id), isNull(purchaseOrdersTable.deletedAt)));
  if (!row) throw createError("Not found", 404);
  return res.json(row);
}));

router.post("/", requirePermission("purchase_orders.create"), validateBody(CreatePurchaseOrderBody), asyncHandler(async (req, res) => {
  const body = req.body ?? {};
  validateLineItems(body, "PurchaseOrders");
  const fields = readFields(body);
  const items = extractItems(body) ?? [];
  const vendor = await checkRefs(fields);
  if (vendor) {
    fields.vendorGstin = fields.vendorGstin ?? vendor.gstin ?? null;
    fields.vendorNameSnapshot = fields.vendorNameSnapshot ?? vendor.name ?? null;
  }
  const status = fields.status ?? "DRAFT";
  if (status === "RECEIVED" || status === "PARTIALLY_RECEIVED") {
    throw createError("Record the receipt (PATCH /purchase-orders/:id/receipt) to mark a purchase order received", 400, "INVALID_STATUS", "status");
  }
  const totals = await totalsFor(fields, items);
  const orderDate = fields.orderDate ?? todayIST();
  const userId = (req as any).userId as string | undefined;

  try {
    const row = await db.transaction(async (tx) => {
      const alloc = await allocateDocumentNumber(tx, { kind: "PURCHASE_ORDER", date: orderDate, requested: fields.number });
      const { number: _n, orderDate: _d, ...rest } = fields;
      const [created] = await tx
        .insert(purchaseOrdersTable)
        .values({
          ...rest,
          ...totalsColumns(totals, fields),
          number: alloc.number,
          financialYear: alloc.financialYear,
          orderDate,
          status,
          itcEligible: "false",
          createdBy: userId,
          updatedBy: userId,
        } as any)
        .returning();
      if (totals.lines.length > 0) await tx.insert(purchaseOrderItemsTable).values(childRows(totals, "purchaseOrderId", created.id, userId) as any);
      return created;
    });
    return res.status(201).json(row);
  } catch (err) {
    if (isUniqueViolation(err)) throw createError("That purchase order number is already in use", 409, "NUMBER_TAKEN", "number");
    throw err;
  }
}));

router.patch("/:id", requirePermission("purchase_orders.edit"), validateBody(UpdatePurchaseOrderBody), asyncHandler(async (req, res) => {
  const id = req.params.id as string;
  if (!isValidUUID(id)) throw createError("Invalid purchase order ID format", 400);
  const body = req.body ?? {};
  validateLineItems(body, "PurchaseOrders");
  const fields = readFields(body);
  const incoming = extractItems(body);
  const userId = (req as any).userId as string | undefined;
  const vendor = await checkRefs(fields);
  if (vendor && fields.vendorGstin === undefined) fields.vendorGstin = vendor.gstin ?? null;
  if (vendor && fields.vendorNameSnapshot === undefined) fields.vendorNameSnapshot = vendor.name ?? null;

  const row = await db.transaction(async (tx) => {
    const [existing] = await tx.select().from(purchaseOrdersTable).where(and(eq(purchaseOrdersTable.id, id), isNull(purchaseOrdersTable.deletedAt))).for("update");
    if (!existing) throw createError("Not found", 404);
    if (existing.status === "CANCELLED") throw createError("A cancelled purchase order cannot be edited", 409, "PO_CANCELLED");
    if (fields.status === "RECEIVED" || fields.status === "PARTIALLY_RECEIVED") {
      throw createError("Record the receipt (PATCH /purchase-orders/:id/receipt) to mark a purchase order received", 400, "INVALID_STATUS", "status");
    }
    const received = existing.status === "RECEIVED" || existing.status === "PARTIALLY_RECEIVED";
    if (received && incoming) throw createError("A received purchase order's line items cannot be edited", 409, "PO_RECEIVED", "lineItems");
    // Once received it is a purchase on record: it can be cancelled or annotated, nothing else (un-receiving it would
    // move its input credit to another GST period).
    if (received) {
      const locked = Object.keys(fields).filter((k) => !["status", "notes", "termsAndConditions"].includes(k));
      if (locked.length > 0 || (fields.status !== undefined && fields.status !== "CANCELLED")) {
        throw createError("A received purchase order cannot be changed. It can only be cancelled.", 409, "PO_RECEIVED");
      }
    }

    const merged: Record<string, any> = {
      clientId: existing.clientId,
      vendorId: existing.vendorId,
      discount: existing.discount,
      discountType: existing.discountType,
      vendorGstin: existing.vendorGstin,
      gstType: existing.gstType,
      orderDate: existing.orderDate,
      ...fields,
    };
    const set: Record<string, any> = { ...fields, updatedAt: new Date(), updatedBy: userId };
    delete set.number;

    if (!received) {
      const items = incoming ?? (Array.isArray(existing.lineItems) ? (existing.lineItems as any[]) : []);
      const totals = await totalsFor(merged, items);
      Object.assign(set, totalsColumns(totals, merged));
      await tx.delete(purchaseOrderItemsTable).where(eq(purchaseOrderItemsTable.purchaseOrderId, id));
      if (totals.lines.length > 0) await tx.insert(purchaseOrderItemsTable).values(childRows(totals, "purchaseOrderId", id, userId) as any);

      const date = merged.orderDate ?? todayIST();
      const requested = fields.number && fields.number !== existing.number ? fields.number : null;
      if (requested || financialYearOf(date) !== existing.financialYear) {
        const alloc = await allocateDocumentNumber(tx, { kind: "PURCHASE_ORDER", date, requested });
        set.number = alloc.number;
        set.financialYear = alloc.financialYear;
      }
    }
    const [updated] = await tx.update(purchaseOrdersTable).set(set as any).where(eq(purchaseOrdersTable.id, id)).returning();
    return updated;
  }).catch((err) => {
    if (isUniqueViolation(err)) throw createError("That purchase order number is already in use", 409, "NUMBER_TAKEN", "number");
    throw err;
  });
  return res.json(row);
}));

// Record the goods receipt. Only an ordered (not draft / cancelled) PO can be received; ITC is claimed only when
// the caller marks it eligible here (the default is not eligible).
router.patch("/:id/receipt", requirePermission("purchase_orders.edit"), validateBody(ReceivePurchaseOrderBody), asyncHandler(async (req, res) => {
  const id = req.params.id as string;
  if (!isValidUUID(id)) throw createError("Invalid purchase order ID format", 400);
  const { receiptNumber, receiptUrl, receiptDate, itcEligible, paymentMode, vendorGstin, vendorNameSnapshot } = req.body ?? {};

  if (paymentMode != null && paymentMode !== "" && !PAYMENT_MODES.includes(String(paymentMode))) {
    throw createError(`paymentMode must be one of ${PAYMENT_MODES.join(", ")}`, 400, undefined, "paymentMode");
  }
  const gstin = vendorGstin ? normalizeGstin(vendorGstin, "vendorGstin") : undefined;
  const receivedOn = receiptDate ? requireIsoDate(receiptDate, "receiptDate") : todayIST();

  const row = await db.transaction(async (tx) => {
    const [po] = await tx.select().from(purchaseOrdersTable).where(and(eq(purchaseOrdersTable.id, id), isNull(purchaseOrdersTable.deletedAt))).for("update");
    if (!po) throw createError("Not found", 404);
    if (po.status === "DRAFT" || po.status === "CANCELLED") {
      throw createError(`A ${String(po.status).toLowerCase()} purchase order cannot be received`, 409, "INVALID_STATUS");
    }
    if (po.status === "RECEIVED") {
      // Receiving again would move the PO (and its ITC) to another GST period after it may have been filed.
      throw createError("This purchase order is already received. Cancel it and raise a new one to change the receipt.", 409, "ALREADY_RECEIVED");
    }
    const eligible = itcEligible === undefined ? po.itcEligible : String(itcEligible === true || itcEligible === "true");
    const effectiveGstin = gstin ?? po.vendorGstin;
    if (eligible === "true" && !effectiveGstin) {
      throw createError("ITC needs the vendor's GSTIN on the purchase order", 400, "VENDOR_GSTIN_REQUIRED", "vendorGstin");
    }
    // A GSTIN added with the bill can move the tax between CGST + SGST and IGST (the total does not change).
    let split = {};
    const items = Array.isArray(po.lineItems) ? (po.lineItems as any[]) : [];
    if (gstin && gstin !== po.vendorGstin && items.length > 0) {
      const t = await totalsFor({ ...po, vendorGstin: gstin }, items);
      if (t.total === toMoney(po.total)) split = { gstType: t.gstType, cgstAmount: t.cgst, sgstAmount: t.sgst, igstAmount: t.igst };
    }
    const [updated] = await tx
      .update(purchaseOrdersTable)
      .set({
        ...split,
        receiptNumber: cleanText(receiptNumber, 100),
        receiptUrl: cleanText(receiptUrl, 1000),
        receiptDate: receivedOn,
        itcEligible: eligible,
        paymentMode: paymentMode || po.paymentMode,
        vendorGstin: gstin ?? undefined,
        vendorNameSnapshot: cleanText(vendorNameSnapshot, 200) ?? undefined,
        status: "RECEIVED",
        updatedAt: new Date(),
        updatedBy: (req as any).userId,
      })
      .where(eq(purchaseOrdersTable.id, id))
      .returning();
    return updated;
  });
  return res.json(row);
}));

// Soft delete: the number stays used. A received PO (it may carry claimed ITC) must be cancelled instead.
router.delete("/:id", requirePermission("purchase_orders.delete"), asyncHandler(async (req, res) => {
  const id = req.params.id as string;
  if (!isValidUUID(id)) throw createError("Invalid purchase order ID format", 400);
  await db.transaction(async (tx) => {
    const [po] = await tx.select().from(purchaseOrdersTable).where(and(eq(purchaseOrdersTable.id, id), isNull(purchaseOrdersTable.deletedAt))).for("update");
    if (!po) throw createError("Not found", 404);
    if (po.status === "RECEIVED" || po.status === "PARTIALLY_RECEIVED") {
      throw createError("A received purchase order cannot be deleted", 409, "PO_RECEIVED");
    }
    await tx.update(purchaseOrdersTable).set({ deletedAt: new Date(), deletedBy: (req as any).userId, updatedAt: new Date() }).where(eq(purchaseOrdersTable.id, id));
  });
  return res.status(204).send();
}));

export default router;
