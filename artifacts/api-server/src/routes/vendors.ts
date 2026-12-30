import { Router } from "express";
import { db } from "@workspace/db";
import { vendorsTable } from "@workspace/db/schema";
import { eq, desc, asc, and, isNull, or, ilike } from "drizzle-orm";
import { parseOptInPage, setTotalCount, countWhere } from "../lib/pagination";
import { asyncHandler } from "../lib/asyncHandler";
import { createError } from "../middleware/errorHandler";
import { sanitizeAndValidate, isValidUUID } from "../lib/validation";
import { requirePermission } from "../middleware/auth";
import { validateBody } from "../middleware/validate";
import { CreateVendorBody, UpdateVendorBody } from "@workspace/api-zod";

const router = Router();

// Only these columns are client-writable; ids, audit fields and soft-delete state are server-controlled.
const WRITABLE_VENDOR_FIELDS = [
  "name", "contactPerson", "email", "phone", "address", "city", "state", "postalCode", "gstin", "pan",
  "category", "vendorType", "instagramHandle", "youtubeHandle", "niche", "followerCount", "engagementRate",
  "commercialRatePerReel", "isActive",
] as const;
const GSTIN_PATTERN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const PAN_PATTERN = /^[A-Z]{5}[0-9]{4}[A-Z]$/;

function sanitizeVendor(body: any, isUpdate = false) {
  if (!body || typeof body !== "object") throw createError("Request body is required", 400);
  if (!isUpdate && (!body.name || typeof body.name !== "string" || body.name.trim() === "")) {
    throw createError("Vendor / Creator name is required", 400);
  }
  const picked: Record<string, unknown> = {};
  for (const key of WRITABLE_VENDOR_FIELDS) {
    if (body[key] !== undefined) picked[key] = body[key];
  }
  const result = sanitizeAndValidate(picked, {
    numbers: ["followerCount", "commercialRatePerReel"],
    enums: {
      vendorType: ["VENDOR", "FREELANCER", "INFLUENCER"],
    },
  });
  for (const key of Object.keys(result)) {
    if (typeof result[key] === "string" && result[key].length > 500) {
      throw createError(`${key} is too long (max 500 characters)`, 400, undefined, key);
    }
  }
  if (result.gstin) {
    result.gstin = String(result.gstin).trim().toUpperCase();
    if (!GSTIN_PATTERN.test(result.gstin)) throw createError("Invalid GSTIN format", 400, undefined, "gstin");
  }
  if (result.pan) {
    result.pan = String(result.pan).trim().toUpperCase();
    if (!PAN_PATTERN.test(result.pan)) throw createError("Invalid PAN format", 400, undefined, "pan");
  }
  if (result.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(result.email))) {
    throw createError("Invalid email address", 400, undefined, "email");
  }
  for (const key of ["followerCount", "commercialRatePerReel"] as const) {
    if (result[key] != null && (!Number.isFinite(Number(result[key])) || Number(result[key]) < 0)) {
      throw createError(`${key} must be a non-negative number`, 400, undefined, key);
    }
  }
  if (result.followerCount != null) result.followerCount = Math.floor(Number(result.followerCount));
  return result;
}

/** Escapes LIKE wildcards so a search term is matched literally. */
function likePattern(term: string): string {
  return `%${term.replace(/[\\%_]/g, (c) => "\\" + c)}%`;
}

// GET /api/vendors — list all active vendors and influencers
router.get("/", requirePermission("purchase_orders.view"), asyncHandler(async (req, res) => {
  const { type, niche, search } = req.query as Record<string, string>;

  const conditions = [isNull(vendorsTable.deletedAt)];

  if (type) {
    conditions.push(eq(vendorsTable.vendorType, type.toUpperCase()));
  }
  if (niche) {
    conditions.push(ilike(vendorsTable.niche, likePattern(niche.slice(0, 100))));
  }
  if (search && search.trim()) {
    const q = likePattern(search.trim().slice(0, 100));
    conditions.push(
      or(
        ilike(vendorsTable.name, q),
        ilike(vendorsTable.instagramHandle, q),
        ilike(vendorsTable.contactPerson, q),
        ilike(vendorsTable.email, q),
        ilike(vendorsTable.city, q)
      )!
    );
  }

  const page = parseOptInPage(req);
  const where = and(...conditions);
  const listQuery = db.select().from(vendorsTable).where(where).orderBy(asc(vendorsTable.name), vendorsTable.id).$dynamic();
  const rows = await (page.requested ? listQuery.limit(page.limit).offset(page.offset) : listQuery);
  setTotalCount(res, page.requested ? await countWhere(vendorsTable, where) : rows.length);

  return res.json(rows);
}));

// GET /api/vendors/:id — get single vendor/creator
router.get("/:id", requirePermission("purchase_orders.view"), asyncHandler(async (req, res) => {
  const id = req.params.id as string;
  if (!isValidUUID(id)) throw createError("Invalid vendor ID format", 400);

  const [row] = await db
    .select()
    .from(vendorsTable)
    .where(and(eq(vendorsTable.id, id), isNull(vendorsTable.deletedAt)));

  if (!row) throw createError("Vendor not found", 404);
  return res.json(row);
}));

// POST /api/vendors — create vendor or creator
router.post("/", requirePermission("purchase_orders.create"), validateBody(CreateVendorBody), asyncHandler(async (req, res) => {
  const sanitized = sanitizeVendor(req.body, false);
  const userId = (req as any).userId;

  const [row] = await db
    .insert(vendorsTable)
    .values({
      ...sanitized,
      createdBy: userId,
    })
    .returning();

  return res.status(201).json(row);
}));

// PATCH /api/vendors/:id — update vendor
router.patch("/:id", requirePermission("purchase_orders.edit"), validateBody(UpdateVendorBody), asyncHandler(async (req, res) => {
  const id = req.params.id as string;
  if (!isValidUUID(id)) throw createError("Invalid vendor ID format", 400);

  const sanitized = sanitizeVendor(req.body, true);
  const userId = (req as any).userId;

  const [row] = await db
    .update(vendorsTable)
    .set({
      ...sanitized,
      updatedAt: new Date(),
      updatedBy: userId,
    })
    .where(and(eq(vendorsTable.id, id), isNull(vendorsTable.deletedAt)))
    .returning();

  if (!row) throw createError("Vendor not found", 404);
  return res.json(row);
}));

// DELETE /api/vendors/:id — soft delete vendor
router.delete("/:id", requirePermission("purchase_orders.delete"), asyncHandler(async (req, res) => {
  const id = req.params.id as string;
  if (!isValidUUID(id)) throw createError("Invalid vendor ID format", 400);

  const [row] = await db
    .update(vendorsTable)
    .set({
      deletedAt: new Date(),
      isActive: false,
      updatedBy: (req as any).userId,
    })
    .where(and(eq(vendorsTable.id, id), isNull(vendorsTable.deletedAt)))
    .returning({ id: vendorsTable.id });

  if (!row) throw createError("Vendor not found", 404);
  return res.status(204).send();
}));

export default router;

