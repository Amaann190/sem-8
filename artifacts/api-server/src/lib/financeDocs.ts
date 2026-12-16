import { createError } from "../middleware/errorHandler";
import { isValidUUID } from "./validation";
import { MoneyError, computeDocumentTotals, type DocumentTotals, type TotalsInput } from "./money";

/** Small helpers shared by the invoice, quotation and purchase order routes (Phase 4). */

export const GSTIN_PATTERN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

/** The line items array of a request body (`lineItems` or `items`), or undefined when the body has none. */
export function extractItems(body: any): any[] | undefined {
  if (!body || typeof body !== "object") return undefined;
  for (const key of ["lineItems", "items"]) {
    if (Array.isArray(body[key])) return body[key];
  }
  return undefined;
}

/** Runs the totals rule and turns its validation errors into a 400. */
export function runTotals(input: TotalsInput): DocumentTotals {
  try {
    return computeDocumentTotals(input);
  } catch (err) {
    if (err instanceof MoneyError) throw createError(err.message, 400, "INVALID_AMOUNT", err.field);
    throw err;
  }
}

/** Only the listed keys of an object (a whitelist stops mass assignment of ids, totals and audit fields). */
export function pickFields(body: any, allowed: readonly string[]): Record<string, any> {
  const out: Record<string, any> = {};
  if (!body || typeof body !== "object") return out;
  for (const key of allowed) {
    if (body[key] !== undefined) out[key] = body[key];
  }
  return out;
}

/** "YYYY-MM-DD" from a date or ISO datetime string; throws a 400 for anything that is not a real calendar date. */
export function requireIsoDate(value: unknown, field: string): string {
  const s = String(value ?? "").trim().slice(0, 10);
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) throw createError(`${field} must be a date (YYYY-MM-DD)`, 400, undefined, field);
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (d.getUTCFullYear() !== Number(m[1]) || d.getUTCMonth() !== Number(m[2]) - 1 || d.getUTCDate() !== Number(m[3])) {
    throw createError(`${field} is not a valid calendar date`, 400, undefined, field);
  }
  return s;
}

/** Uppercased GSTIN, null for empty, a 400 for a malformed one. */
export function normalizeGstin(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null;
  const v = String(value).trim().toUpperCase();
  if (!v) return null;
  if (!GSTIN_PATTERN.test(v)) throw createError("Invalid GSTIN format", 400, "INVALID_GSTIN", field);
  return v;
}

export function requireUuid(value: unknown, field: string): string {
  const v = String(value ?? "");
  if (!isValidUUID(v)) throw createError(`Invalid UUID format for field: ${field}`, 400, undefined, field);
  return v;
}

/** Trimmed string capped at `max`, or null when empty. */
export function cleanText(value: unknown, max = 1000): string | null {
  if (value === undefined || value === null) return null;
  const s = String(value).trim();
  if (!s || s === "null" || s === "undefined") return null;
  return s.slice(0, max);
}

/** Item rows for the child table (invoice_items, quotation_items, purchase_order_items), from computed totals. */
export function childRows(totals: DocumentTotals, fk: string, parentId: string, userId?: string | null, withItemName = false) {
  return totals.lines.map((l) => ({
    [fk]: parentId,
    ...(withItemName ? { itemName: l.itemName } : {}),
    description: l.description,
    hsnSac: l.hsnSac,
    qty: l.qty,
    unitPrice: l.unitPrice,
    taxPercent: l.taxPercent,
    discount: l.discount,
    discountType: l.discountType,
    taxableAmount: l.taxable,
    taxAmount: l.taxAmount,
    createdBy: userId ?? null,
    updatedBy: userId ?? null,
  }));
}
