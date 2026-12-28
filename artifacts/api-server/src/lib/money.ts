/**
 * Money helpers and the document totals rule (Phase 4, decisions.md "Money" and "Phase 4 contracts").
 *
 * Wire format: JSON numbers rounded to 2 decimals (rates to 3). Database: numeric. Drizzle columns use
 * `mode: "number"`, so rows already come back as numbers; `toMoney` / `toNumber` exist for raw SQL results
 * (db.execute returns numeric as strings) and for anything parsed from user input.
 *
 * Totals rule (one implementation for invoices, quotations and purchase orders):
 *  - per line:  lineSubtotal = qty * unitPrice
 *               lineDiscount (amount or percent of lineSubtotal) is applied BEFORE tax
 *               taxable = lineSubtotal - lineDiscount
 *  - invoice-level discount (amount or percent of the sum of taxable values) is spread over the lines
 *    pro-rata to taxable value (largest remainder, so the shares add up to the discount exactly), before tax
 *  - tax per line at that line's own taxPercent (0 is respected; only a missing value falls back to the default)
 *  - every line is rounded to 2 decimals; document totals are the sums of the rounded lines
 *  - CGST + SGST (half each) when the place of supply is the company's state, else IGST
 */

// The rounding and the totals rule live in @workspace/money (integer paise, shared with the web app).
export { MoneyError, round2, round3 } from "@workspace/money";
import { MoneyError, computeCore, round2, round3, sumPaise, type DiscountKind, type TaxMode } from "@workspace/money";

// ---------------------------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------------------------

/** Parses a number, numeric string ("1234.50"), null or undefined. Anything unparseable becomes `fallback`. */
export function toNumber(v: unknown, fallback = 0): number {
  if (v === null || v === undefined || v === "") return fallback;
  if (typeof v === "number") return Number.isFinite(v) ? v : fallback;
  if (typeof v === "string") {
    const n = Number(v.trim());
    return Number.isFinite(n) ? n : fallback;
  }
  return fallback;
}

/** Parses a database numeric / user value and rounds it to 2 decimals. */
export function toMoney(v: unknown, fallback = 0): number {
  return round2(toNumber(v, fallback));
}

/** Parses a rate and rounds it to 3 decimals. */
export function toRate(v: unknown, fallback = 0): number {
  return round3(toNumber(v, fallback));
}

/** Sums values in whole paise, so the total is exact however many terms there are. */
export function sumMoney(values: Iterable<unknown>): number {
  return sumPaise(Array.from(values, (v) => toNumber(v)));
}

/** Rounds every money field of a row (raw SQL results come back as strings). Unlisted keys are untouched. */
export function moneyRow<T extends Record<string, any>>(row: T, keys: readonly string[]): T {
  const out: Record<string, any> = { ...row };
  for (const k of keys) if (k in out && out[k] !== null && out[k] !== undefined) out[k] = toMoney(out[k]);
  return out as T;
}

// ---------------------------------------------------------------------------------------------
// Dates and financial years
// ---------------------------------------------------------------------------------------------

/** Today's calendar date in India (YYYY-MM-DD), whatever the server's timezone is. */
export function todayIST(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(now);
}

/**
 * Indian financial year (April to March) of a calendar date, e.g. "2026-04-01" -> "2026-27",
 * "2027-03-31" -> "2026-27". `startMonth` is 1-12 (default 4).
 */
export function financialYearOf(date: string | Date | null | undefined, startMonth = 4): string {
  let y: number;
  let m: number;
  if (date instanceof Date) {
    const iso = todayIST(date);
    [y, m] = iso.split("-").map(Number);
  } else if (typeof date === "string" && /^\d{4}-\d{2}/.test(date.trim())) {
    const parts = date.trim().slice(0, 10).split("-").map(Number);
    y = parts[0];
    m = parts[1];
  } else {
    const iso = todayIST();
    [y, m] = iso.split("-").map(Number);
  }
  const sm = Number.isInteger(startMonth) && startMonth >= 1 && startMonth <= 12 ? startMonth : 4;
  const start = m >= sm ? y : y - 1;
  if (sm === 1) return String(start);
  return `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
}

// ---------------------------------------------------------------------------------------------
// Indian states (GST state codes)
// ---------------------------------------------------------------------------------------------

const STATE_CODE_BY_NAME: Record<string, string> = {
  "jammu and kashmir": "01", "jammu & kashmir": "01", "himachal pradesh": "02", "punjab": "03", "chandigarh": "04",
  "uttarakhand": "05", "haryana": "06", "delhi": "07", "new delhi": "07", "rajasthan": "08", "uttar pradesh": "09",
  "bihar": "10", "sikkim": "11", "arunachal pradesh": "12", "nagaland": "13", "manipur": "14", "mizoram": "15",
  "tripura": "16", "meghalaya": "17", "assam": "18", "west bengal": "19", "jharkhand": "20", "odisha": "21",
  "orissa": "21", "chhattisgarh": "22", "madhya pradesh": "23", "gujarat": "24",
  "dadra and nagar haveli and daman and diu": "26", "daman and diu": "26", "dadra and nagar haveli": "26",
  "maharashtra": "27", "andhra pradesh": "37", "karnataka": "29", "goa": "30", "lakshadweep": "31", "kerala": "32",
  "tamil nadu": "33", "puducherry": "34", "pondicherry": "34", "andaman and nicobar islands": "35",
  "andaman & nicobar islands": "35", "telangana": "36", "ladakh": "38",
};

/** Names with spaces and punctuation removed, plus the abbreviations the web preview accepts. */
const stateKey = (s: string) => s.toLowerCase().replace(/&/g, "and").replace(/[^a-z]/g, "");
const STATE_CODE_BY_KEY: Record<string, string> = {
  ...Object.fromEntries(Object.entries(STATE_CODE_BY_NAME).map(([name, code]) => [stateKey(name), code])),
  jk: "01", uttaranchal: "05", nctofdelhi: "07", andamanandnicobar: "35", dnh: "26", mh: "27", ka: "29", tn: "33",
  dl: "07", gj: "24", up: "09", wb: "19", hr: "06", rj: "08", ts: "36", ap: "37", kl: "32", pb: "03", mp: "23",
  br: "10", od: "21",
};

/** GST state code ("27") for a state name, a two-digit code, or a GSTIN. null when unknown. */
export function stateCodeOf(value: string | null | undefined): string | null {
  if (!value) return null;
  const v = String(value).trim();
  if (!v) return null;
  if (/^\d{2}$/.test(v)) return v;
  if (/^\d{2}[A-Z0-9]{13}$/i.test(v)) return v.slice(0, 2);
  // "27 - Maharashtra"
  const lead = v.match(/^(\d{2})\b/);
  if (lead) return lead[1];
  return STATE_CODE_BY_KEY[stateKey(v)] ?? null;
}

export type GstType = "CGST_SGST" | "IGST" | "UTGST" | "NONE";

export interface GstTypeInput {
  /** Company (supplier) state name or code, and the company GSTIN as a fallback source of the code. */
  companyState?: string | null;
  companyStateCode?: string | null;
  companyGstin?: string | null;
  /** Place of supply (state name or code) and the recipient's GSTIN as a fallback source of the code. */
  placeOfSupply?: string | null;
  clientState?: string | null;
  clientGstin?: string | null;
  /** Used only when the states cannot be compared. */
  requested?: string | null;
}

/**
 * CGST + SGST when the place of supply state equals the company state, else IGST.
 * When either state is unknown it falls back to the requested type (default CGST_SGST).
 * An explicit "NONE" (no GST) is always honoured.
 */
export function resolveGstType(input: GstTypeInput): GstType {
  const requested = String(input.requested ?? "").toUpperCase();
  if (requested === "NONE") return "NONE";
  const supplier = stateCodeOf(input.companyStateCode) ?? stateCodeOf(input.companyGstin) ?? stateCodeOf(input.companyState);
  const recipient = stateCodeOf(input.placeOfSupply) ?? stateCodeOf(input.clientState) ?? stateCodeOf(input.clientGstin);
  if (supplier && recipient) return supplier === recipient ? "CGST_SGST" : "IGST";
  if (requested === "IGST" || requested === "UTGST") return requested as GstType;
  return "CGST_SGST";
}

export interface GstWarning {
  code: "COMPANY_STATE_NOT_SET" | "PLACE_OF_SUPPLY_UNKNOWN";
  message: string;
}

/**
 * Why a document's GST type is only a guess. When the company's state is unknown, `resolveGstType` cannot compare
 * states and falls back to CGST + SGST; that must never be silent (QA M1), so routes return these warnings.
 */
export function gstTypeWarnings(input: GstTypeInput): GstWarning[] {
  if (String(input.requested ?? "").toUpperCase() === "NONE") return [];
  const supplier = stateCodeOf(input.companyStateCode) ?? stateCodeOf(input.companyGstin) ?? stateCodeOf(input.companyState);
  const recipient = stateCodeOf(input.placeOfSupply) ?? stateCodeOf(input.clientState) ?? stateCodeOf(input.clientGstin);
  if (!supplier) {
    return [{
      code: "COMPANY_STATE_NOT_SET",
      message: "Your company state is not set (Settings > Company), so IGST vs CGST + SGST could not be decided. CGST + SGST was used. Set the state, then re-save this document.",
    }];
  }
  if (!recipient) {
    return [{
      code: "PLACE_OF_SUPPLY_UNKNOWN",
      message: "The client's state / place of supply is not set, so IGST vs CGST + SGST could not be decided. CGST + SGST was used.",
    }];
  }
  return [];
}

// ---------------------------------------------------------------------------------------------
// Totals
// ---------------------------------------------------------------------------------------------

export type { DiscountKind };

export function normalizeDiscountType(v: unknown): DiscountKind {
  return String(v ?? "").toUpperCase() === "PERCENT" ? "PERCENT" : "AMOUNT";
}

export interface LineInput {
  itemName?: string | null;
  description?: string | null;
  hsnSac?: string | null;
  qty?: unknown;
  unitPrice?: unknown;
  /** 0 is respected; only undefined / null / "" falls back to `defaultTaxPercent`. */
  taxPercent?: unknown;
  /** Line discount: a currency amount, or a percent when discountType is PERCENT. Applied before tax. */
  discount?: unknown;
  discountType?: unknown;
}

export interface ComputedLine {
  itemName: string | null;
  description: string;
  hsnSac: string | null;
  qty: number;
  unitPrice: number;
  taxPercent: number;
  /** The discount exactly as entered (amount or percent) and its kind. */
  discount: number;
  discountType: DiscountKind;
  lineSubtotal: number;
  lineDiscount: number;
  /** This line's pro-rata part of the invoice-level discount. */
  invoiceDiscountShare: number;
  /** What tax is charged on: lineSubtotal - lineDiscount - invoiceDiscountShare. */
  taxable: number;
  taxAmount: number;
  cgst: number;
  sgst: number;
  igst: number;
  /** taxable + taxAmount */
  lineTotal: number;
  /** lineSubtotal - lineDiscount: the amount printed in the Amount column. */
  amount: number;
}

export interface TotalsInput {
  items: LineInput[];
  /** Invoice-level discount as entered and its kind (FIXED / AMOUNT / PERCENT). */
  discount?: unknown;
  discountType?: unknown;
  gstType?: GstType;
  defaultTaxPercent?: number;
}

export interface DocumentTotals {
  lines: ComputedLine[];
  gstType: GstType;
  subtotal: number;
  /** Sum of line discounts. */
  lineDiscountTotal: number;
  /** The invoice-level discount in currency. */
  invoiceDiscount: number;
  /** lineDiscountTotal + invoiceDiscount. */
  discountAmount: number;
  /** subtotal - discountAmount, the value tax is charged on. */
  taxable: number;
  taxAmount: number;
  cgst: number;
  sgst: number;
  igst: number;
  /** taxable + taxAmount */
  total: number;
}

const MAX_LINES = 500;

function requireNumber(v: unknown, field: string, index: number, opts: { min?: number; max?: number; fallback?: number } = {}): number {
  if (v === undefined || v === null || v === "") {
    if (opts.fallback !== undefined) return opts.fallback;
    throw new MoneyError(`Line ${index + 1}: ${field} is required`, field);
  }
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v.trim()) : NaN;
  if (!Number.isFinite(n)) throw new MoneyError(`Line ${index + 1}: ${field} must be a number`, field);
  if (opts.min !== undefined && n < opts.min) throw new MoneyError(`Line ${index + 1}: ${field} cannot be below ${opts.min}`, field);
  if (opts.max !== undefined && n > opts.max) throw new MoneyError(`Line ${index + 1}: ${field} cannot be above ${opts.max}`, field);
  return n;
}

/** The one totals calculation (validation here, the arithmetic in @workspace/money). Throws MoneyError. */
export function computeDocumentTotals(input: TotalsInput): DocumentTotals {
  const items = Array.isArray(input.items) ? input.items : [];
  if (items.length > MAX_LINES) throw new MoneyError(`A document can have at most ${MAX_LINES} lines`, "lineItems");
  const defaultTax = input.defaultTaxPercent ?? 18;
  const gstType: GstType = input.gstType ?? "CGST_SGST";
  // UTGST is stored like CGST + SGST (half each), as before.
  const taxMode: TaxMode = gstType === "NONE" ? "NONE" : gstType === "IGST" ? "IGST" : "CGST_SGST";

  const parsed = items.map((raw, i) => {
    if (!raw || typeof raw !== "object") throw new MoneyError(`Line ${i + 1} is not a valid item`, "lineItems");
    return {
      raw,
      qty: requireNumber(raw.qty, "qty", i, { min: 0, fallback: 1 }),
      unitPrice: requireNumber(raw.unitPrice, "unitPrice", i, { min: 0, fallback: 0 }),
      taxPercent: requireNumber(raw.taxPercent, "taxPercent", i, { min: 0, max: 100, fallback: defaultTax }),
      discountType: normalizeDiscountType(raw.discountType),
      discount: requireNumber(raw.discount, "discount", i, { min: 0, fallback: 0 }),
    };
  });

  const invRaw = toNumber(input.discount, 0);
  if (invRaw < 0) throw new MoneyError("Discount cannot be negative", "discount");

  const core = computeCore({
    lines: parsed.map((p) => ({
      qty: p.qty, unitPrice: p.unitPrice, taxPercent: p.taxPercent, discount: p.discount, discountType: p.discountType,
    })),
    invoiceDiscount: invRaw,
    invoiceDiscountType: normalizeDiscountType(input.discountType),
    taxMode,
    strict: true,
  });

  const lines: ComputedLine[] = core.lines.map((c, i) => ({
    itemName: parsed[i].raw.itemName ? String(parsed[i].raw.itemName) : null,
    description: parsed[i].raw.description == null ? "" : String(parsed[i].raw.description),
    hsnSac: parsed[i].raw.hsnSac ? String(parsed[i].raw.hsnSac) : null,
    qty: c.qty,
    unitPrice: c.unitPrice,
    taxPercent: c.taxPercent,
    discount: c.discount,
    discountType: c.discountType,
    lineSubtotal: c.lineSubtotal,
    lineDiscount: c.lineDiscount,
    invoiceDiscountShare: c.invoiceDiscountShare,
    taxable: c.taxable,
    taxAmount: c.taxAmount,
    cgst: c.cgst,
    sgst: c.sgst,
    igst: c.igst,
    lineTotal: c.lineTotal,
    amount: c.beforeInvoiceDiscount,
  }));

  return {
    lines,
    gstType,
    subtotal: core.subtotal,
    lineDiscountTotal: core.lineDiscountTotal,
    invoiceDiscount: core.invoiceDiscount,
    discountAmount: core.discountAmount,
    taxable: core.taxable,
    taxAmount: core.taxAmount,
    cgst: core.cgst,
    sgst: core.sgst,
    igst: core.igst,
    total: core.total,
  };
}

/** The JSON stored in the `line_items` column and returned to clients: input fields plus computed amounts. */
export function lineItemsJson(totals: DocumentTotals) {
  return totals.lines.map((l) => ({
    ...(l.itemName ? { itemName: l.itemName } : {}),
    description: l.description,
    ...(l.hsnSac ? { hsnSac: l.hsnSac } : {}),
    qty: l.qty,
    unitPrice: l.unitPrice,
    taxPercent: l.taxPercent,
    discount: l.discount,
    discountType: l.discountType,
    amount: l.amount,
    taxableAmount: l.taxable,
    taxAmount: l.taxAmount,
  }));
}
