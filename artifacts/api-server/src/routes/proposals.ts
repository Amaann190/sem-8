import { Router } from "express";
import { db } from "@workspace/db";
import { proposalsTable, proposalItemsTable, clientsTable } from "@workspace/db/schema";
import { eq, desc, and, isNull } from "drizzle-orm";
import { asyncHandler } from "../lib/asyncHandler";
import { createError } from "../middleware/errorHandler";
import { syncParentInsert, syncParentUpdate } from "../lib/dbSync";
import { sanitizeAndValidate, validateLineItems, isValidUUID } from "../lib/validation";
import { requirePermission } from "../middleware/auth";
import crypto from "crypto";
import { round2, sumMoney } from "../lib/money";

// Columns that the request body must never set: the share token and signature are server-controlled.
const PROTECTED_PROPOSAL_FIELDS = ["shareToken", "signatureName", "signedAt", "deletedAt", "createdBy", "updatedBy"] as const;

const router = Router();

/** With line items, the proposal value is their sum (the client's own `value` is ignored). */
function applyItemsValue(sanitized: any, payload: any) {
  const items = Array.isArray(payload?.lineItems) ? payload.lineItems : Array.isArray(payload?.items) ? payload.items : null;
  if (!items) return;
  sanitized.value = sumMoney(items.map((it: any) => round2(Number(it?.qty ?? 1) * Number(it?.unitPrice ?? 0))));
}

function sanitizeProposal(body: any, isUpdate = false) {
  for (const key of PROTECTED_PROPOSAL_FIELDS) delete body[key];
  validateLineItems(body, "Proposals");
  return sanitizeAndValidate(body, {
    uuids: ["clientId"],
    textDates: ["validUntil"],
    numbers: ["value"],
    enums: {
      status: ["DRAFT", "SENT", "APPROVED", "REJECTED", "ACCEPTED", "DECLINED", "REVOKED"],
    }
  });
}

const proposalSyncConfig = {
  parentTable: proposalsTable,
  childTable: proposalItemsTable,
  foreignKeyField: "proposalId",
  payloadKeys: ["lineItems", "items"],
  mapItem: (item: any, parentId: string) => {
    const qty = item.qty !== undefined ? Number(item.qty) : 1;
    const unitPrice = item.unitPrice !== undefined ? Number(item.unitPrice) : 0;
    if (!Number.isFinite(qty) || qty < 0) throw createError("Line item qty must be zero or more", 400, undefined, "qty");
    if (!Number.isFinite(unitPrice) || unitPrice < 0) throw createError("Line item unitPrice must be zero or more", 400, undefined, "unitPrice");
    return {
      proposalId: parentId,
      description: item.description || "",
      qty,
      unitPrice,
      // Always computed here: a client-supplied totalPrice is ignored.
      totalPrice: round2(qty * unitPrice),
      createdBy: item.createdBy || null,
      updatedBy: item.updatedBy || null,
    };
  },
};

router.get("/", requirePermission("proposals.view"), asyncHandler(async (req, res) => {
  const [rows, allItems] = await Promise.all([
    db
      .select({
        id: proposalsTable.id,
        title: proposalsTable.title,
        clientId: proposalsTable.clientId,
        clientName: clientsTable.companyName,
        status: proposalsTable.status,
        template: proposalsTable.template,
        value: proposalsTable.value,
        validUntil: proposalsTable.validUntil,
        scope: proposalsTable.scope,
        deliverables: proposalsTable.deliverables,
        timeline: proposalsTable.timeline,
        notes: proposalsTable.notes,
        shareToken: proposalsTable.shareToken,
        createdAt: proposalsTable.createdAt,
      })
      .from(proposalsTable)
      .leftJoin(clientsTable, eq(proposalsTable.clientId, clientsTable.id))
      .where(isNull(clientsTable.deletedAt))
      .orderBy(desc(proposalsTable.createdAt)),
    db.select().from(proposalItemsTable),
  ]);

  const itemsByProposal = new Map<string, any[]>();
  for (const item of allItems) {
    if (!item.proposalId) continue;
    const list = itemsByProposal.get(item.proposalId) || [];
    list.push(item);
    itemsByProposal.set(item.proposalId, list);
  }

  const result = rows.map((r) => {
    const items = itemsByProposal.get(r.id) || [];
    return {
      ...r,
      items,
      lineItems: items,
    };
  });

  return res.json(result);
}));

router.get("/:id", requirePermission("proposals.view"), asyncHandler(async (req, res) => {
  if (!isValidUUID(req.params.id as string)) {
    throw createError("Invalid proposal ID format", 400);
  }
  const [row] = await db
    .select({
      id: proposalsTable.id,
      title: proposalsTable.title,
      clientId: proposalsTable.clientId,
      clientName: clientsTable.companyName,
      status: proposalsTable.status,
      template: proposalsTable.template,
      value: proposalsTable.value,
      validUntil: proposalsTable.validUntil,
      scope: proposalsTable.scope,
      deliverables: proposalsTable.deliverables,
      timeline: proposalsTable.timeline,
      notes: proposalsTable.notes,
      shareToken: proposalsTable.shareToken,
      createdAt: proposalsTable.createdAt,
    })
    .from(proposalsTable)
    .leftJoin(clientsTable, eq(proposalsTable.clientId, clientsTable.id))
    .where(and(eq(proposalsTable.id, req.params.id as string), isNull(clientsTable.deletedAt)));

  if (!row) throw createError("Not found", 404);

  const items = await db
    .select()
    .from(proposalItemsTable)
    .where(eq(proposalItemsTable.proposalId, row.id));

  return res.json({
    ...row,
    items,
    lineItems: items,
  });
}));

router.post("/", requirePermission("proposals.create"), asyncHandler(async (req, res) => {
  const { id: _id, createdAt: _ts, ...body } = req.body;
  const sanitized = sanitizeProposal(body, false);
  // Random, unguessable link credential (the proposal id is never a credential).
  sanitized.shareToken = crypto.randomBytes(24).toString("base64url");
  applyItemsValue(sanitized, req.body);
  const row = await syncParentInsert(proposalSyncConfig, sanitized, req.body);
  return res.status(201).json(row);
}));

router.patch("/:id", requirePermission("proposals.edit"), asyncHandler(async (req, res) => {
  if (!isValidUUID(req.params.id as string)) {
    throw createError("Invalid proposal ID format", 400);
  }
  const { id: _id, createdAt: _ts, ...body } = req.body;
  const sanitized = sanitizeProposal(body, true);
  applyItemsValue(sanitized, req.body);
  const row = await syncParentUpdate(proposalSyncConfig, req.params.id as string, sanitized, req.body);
  if (!row) throw createError("Not found", 404);
  return res.json(row);
}));

router.delete("/:id", requirePermission("proposals.delete"), asyncHandler(async (req, res) => {
  if (!isValidUUID(req.params.id as string)) {
    throw createError("Invalid proposal ID format", 400);
  }
  await db.delete(proposalsTable).where(eq(proposalsTable.id, (req.params.id as string)));
  return res.status(204).send();
}));

export default router;
