/**
 * Money, GST and formatting helpers: the ONE place the client does tax maths.
 *
 * Totals rule (decisions.md, "Phase 4 contracts"):
 *   per line      lineSubtotal = qty * rate
 *                 lineDiscount (amount or %) is taken BEFORE tax
 *                 taxable      = lineSubtotal - lineDiscount
 *   invoice-level discount is spread over the lines pro-rata to taxable value, before tax
 *   tax           = net taxable * that line's own taxPercent (0 is a valid rate, never defaulted to 18)
 *   split         CGST + SGST when the place of supply is the company's state, else IGST
 *   rounding      every line is rounded to 2 decimals; totals are the sum of the rounded lines
 *
 * The arithmetic is @workspace/money, the same code the server runs (integer paise, half-up, largest
 * remainder for the invoice discount). The server computes and stores the real totals. Use `computeTotals` for live previews while
 * editing, and `resolveDocTotals` when rendering a saved record (it shows the stored totals).
 */

// ─── Basics ──────────────────────────────────────────────────────────────────

import { computeCore, round2 } from "@workspace/money";

// The rounding and the totals arithmetic are the shared integer-paise implementation that the
// server also uses (@workspace/money), so a live preview and the saved invoice always agree.
export { round2 };

/** Parse a number from a number, numeric string or DB numeric. Missing or invalid gives `fallback`. */
export function toNumber(value: unknown, fallback = 0): number {
  if (value === null || value === undefined || value === "") return fallback;
  const n = typeof value === "number" ? value : Number(String(value).replace(/,/g, ""));
  return Number.isFinite(n) ? n : fallback;
}

const CURRENCY_SYMBOLS: Record<string, string> = { INR: "₹", USD: "$", EUR: "€", GBP: "£", AED: "AED " };

export function currencySymbol(currency?: string | null): string {
  const code = (currency || "INR").toUpperCase();
  return CURRENCY_SYMBOLS[code] ?? `${code} `;
}

/** "1,23,456.78" (Indian grouping, always 2 decimals). */
export function formatNumber(value: unknown, decimals = 2): string {
  const n = toNumber(value);
  return n.toLocaleString("en-IN", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

/** The one currency formatter. `formatINR(1234.5)` is "₹1,234.50"; negatives are "-₹1,234.50". */
export function formatINR(value: unknown, opts: { currency?: string | null; decimals?: number } = {}): string {
  const n = toNumber(value);
  const body = formatNumber(Math.abs(n), opts.decimals ?? 2);
  return `${n < 0 && round2(n) !== 0 ? "-" : ""}${currencySymbol(opts.currency)}${body}`;
}

/** Same as formatINR but named for non-rupee call sites. */
export const formatMoney = formatINR;

/** Plural-aware label: pluralize(1, "quotation") is "1 quotation", pluralize(2, "quotation") is "2 quotations". */
export function pluralize(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

// ─── Amount in words ─────────────────────────────────────────────────────────

const ONES = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine",
  "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

function twoDigit(n: number): string {
  if (n < 20) return ONES[n] ?? "";
  return `${TENS[Math.floor(n / 10)]}${n % 10 ? ` ${ONES[n % 10]}` : ""}`.trim();
}

function threeDigit(n: number): string {
  if (n < 100) return twoDigit(n);
  return `${ONES[Math.floor(n / 100)]} Hundred${n % 100 ? ` ${twoDigit(n % 100)}` : ""}`;
}

/** Indian grouping: crore / lakh / thousand. The crore part can itself be 100 or more. */
function indianWords(n: number): string {
  if (n === 0) return "Zero";
  const crore = Math.floor(n / 10000000);
  const lakh = Math.floor((n % 10000000) / 100000);
  const thou = Math.floor((n % 100000) / 1000);
  const rem = n % 1000;
  const parts: string[] = [];
  if (crore) parts.push(`${indianWords(crore)} Crore`);
  if (lakh) parts.push(`${twoDigit(lakh)} Lakh`);
  if (thou) parts.push(`${twoDigit(thou)} Thousand`);
  if (rem) parts.push(threeDigit(rem));
  return parts.join(" ");
}

/** International grouping: thousand / million / billion / trillion. */
function westernWords(n: number): string {
  if (n === 0) return "Zero";
  const scales: Array<[number, string]> = [[1e12, "Trillion"], [1e9, "Billion"], [1e6, "Million"], [1e3, "Thousand"]];
  const parts: string[] = [];
  let rest = n;
  for (const [size, name] of scales) {
    const chunk = Math.floor(rest / size);
    if (chunk) {
      parts.push(`${threeDigit(chunk)} ${name}`);
      rest -= chunk * size;
    }
  }
  if (rest) parts.push(threeDigit(rest));
  return parts.join(" ");
}

const CURRENCY_WORDS: Record<string, { major: [string, string]; minor: [string, string]; indian: boolean }> = {
  INR: { major: ["Rupee", "Rupees"], minor: ["Paisa", "Paise"], indian: true },
  USD: { major: ["Dollar", "Dollars"], minor: ["Cent", "Cents"], indian: false },
  EUR: { major: ["Euro", "Euros"], minor: ["Cent", "Cents"], indian: false },
  GBP: { major: ["Pound", "Pounds"], minor: ["Penny", "Pence"], indian: false },
  AED: { major: ["Dirham", "Dirhams"], minor: ["Fils", "Fils"], indian: false },
};

/**
 * "One Thousand Two Hundred Rupees And Fifty Paise Only". Handles crores of 100 and above,
 * negatives ("Minus ..."), zero, and uses the right currency words for INR / USD / EUR / GBP / AED.
 */
export function amountInWords(amount: number, currency: string | null | undefined = "INR"): string {
  const n = toNumber(amount, NaN);
  if (!Number.isFinite(n)) return "";
  const code = (currency || "INR").toUpperCase();
  const cfg = CURRENCY_WORDS[code] ?? { major: [code, code], minor: ["Cent", "Cents"], indian: false };
  const cents = Math.round(Math.abs(n) * 100);
  const major = Math.floor(cents / 100);
  const minor = cents % 100;
  const words = cfg.indian ? indianWords : westernWords;
  let out = `${words(major)} ${cfg.major[major === 1 ? 0 : 1]}`;
  if (minor > 0) out += ` And ${words(minor)} ${cfg.minor[minor === 1 ? 0 : 1]}`;
  out += " Only";
  return cents > 0 && n < 0 ? `Minus ${out}` : out;
}

// ─── States and place of supply ──────────────────────────────────────────────

export const GST_STATE_CODES: Record<string, string> = {
  "01": "Jammu and Kashmir", "02": "Himachal Pradesh", "03": "Punjab", "04": "Chandigarh",
  "05": "Uttarakhand", "06": "Haryana", "07": "Delhi", "08": "Rajasthan", "09": "Uttar Pradesh",
  "10": "Bihar", "11": "Sikkim", "12": "Arunachal Pradesh", "13": "Nagaland", "14": "Manipur",
  "15": "Mizoram", "16": "Tripura", "17": "Meghalaya", "18": "Assam", "19": "West Bengal",
  "20": "Jharkhand", "21": "Odisha", "22": "Chhattisgarh", "23": "Madhya Pradesh", "24": "Gujarat",
  "26": "Dadra and Nagar Haveli and Daman and Diu", "27": "Maharashtra", "29": "Karnataka", "30": "Goa",
  "31": "Lakshadweep", "32": "Kerala", "33": "Tamil Nadu", "34": "Puducherry",
  "35": "Andaman and Nicobar Islands", "36": "Telangana", "37": "Andhra Pradesh", "38": "Ladakh",
  "97": "Other Territory", "99": "Centre Jurisdiction",
};

function normState(name: string): string {
  return name.toLowerCase().replace(/&/g, "and").replace(/[^a-z]/g, "");
}

const STATE_NAME_TO_CODE: Record<string, string> = (() => {
  const map: Record<string, string> = {};
  for (const [code, name] of Object.entries(GST_STATE_CODES)) map[normState(name)] = code;
  const aliases: Record<string, string> = {
    jammuandkashmir: "01", jk: "01", orissa: "21", uttaranchal: "05", newdelhi: "07", nctofdelhi: "07",
    delhi: "07", pondicherry: "34", andamanandnicobar: "35", dadraandnagarhaveli: "26", damananddiu: "26",
    dnh: "26", mh: "27", ka: "29", tn: "33", dl: "07", gj: "24", up: "09", wb: "19", hr: "06", rj: "08",
    ts: "36", ap: "37", kl: "32", pb: "03", mp: "23", br: "10", od: "21",
  };
  return { ...map, ...aliases };
})();

/** First two digits of a syntactically plausible GSTIN that map to a state, else "". */
export function stateCodeFromGstin(gstin: unknown): string {
  const g = String(gstin ?? "").trim().toUpperCase();
  const code = g.slice(0, 2);
  return /^\d{2}$/.test(code) && GST_STATE_CODES[code] ? code : "";
}

/** A state name, abbreviation or 2-digit code to a 2-digit GST state code ("" when unknown). */
export function stateCodeFromName(state: unknown): string {
  const raw = String(state ?? "").trim();
  if (!raw) return "";
  if (/^\d{1,2}$/.test(raw)) {
    const padded = raw.padStart(2, "0");
    return GST_STATE_CODES[padded] ? padded : "";
  }
  // "27 - Maharashtra" or "27-Maharashtra"
  const lead = raw.match(/^(\d{2})\b/);
  if (lead && GST_STATE_CODES[lead[1]]) return lead[1];
  return STATE_NAME_TO_CODE[normState(raw)] ?? "";
}

/**
 * true when the company's state is known (its state code, its state name, or the state in its GSTIN). When it is
 * not, IGST vs CGST + SGST cannot be decided and screens must warn instead of silently using CGST + SGST.
 */
export function hasCompanyState(c: { stateCode?: unknown; state?: unknown; gstin?: unknown } | null | undefined): boolean {
  if (!c) return false;
  return Boolean(stateCodeFromName(c.stateCode) || stateCodeFromName(c.state) || stateCodeFromGstin(c.gstin));
}

export interface SupplyParties {
  companyStateCode?: string | null;
  companyState?: string | null;
  companyGstin?: string | null;
  /** The place of supply / client state (name or code). */
  supplyState?: string | null;
  supplyGstin?: string | null;
}

/**
 * true = inter-state (IGST), false = intra-state (CGST + SGST), null = cannot tell
 * (the company or the place of supply has no recognisable state).
 */
export function isInterStateSupply(p: SupplyParties): boolean | null {
  const company = stateCodeFromName(p.companyStateCode) || stateCodeFromGstin(p.companyGstin) || stateCodeFromName(p.companyState);
  const supply = stateCodeFromName(p.supplyState) || stateCodeFromGstin(p.supplyGstin);
  if (!company || !supply) return null;
  return company !== supply;
}

/**
 * Decide IGST vs CGST+SGST for a document. The contract rule comes first: CGST + SGST when the
 * place of supply is the company's state, else IGST. Only when either state is unknown does an
 * explicit `gstType` on the record decide, and CGST + SGST is the last resort.
 */
export function resolveInterState(p: SupplyParties & { gstType?: string | null }): boolean {
  const byState = isInterStateSupply(p);
  if (byState !== null) return byState;
  return String(p.gstType ?? "").toUpperCase() === "IGST";
}

// ─── Validators (all optional fields: an empty value is valid) ───────────────

export const GSTIN_REGEX = /^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]$/;
export const IFSC_REGEX = /^[A-Z]{4}0[A-Z0-9]{6}$/;
export const PAN_REGEX = /^[A-Z]{5}\d{4}[A-Z]$/;

export const isValidGstin = (v: string) => !v.trim() || GSTIN_REGEX.test(v.trim().toUpperCase());
export const isValidIfsc = (v: string) => !v.trim() || IFSC_REGEX.test(v.trim().toUpperCase());
export const isValidPan = (v: string) => !v.trim() || PAN_REGEX.test(v.trim().toUpperCase());

// ─── The totals rule ─────────────────────────────────────────────────────────

export interface MoneyLine {
  qty?: number | string | null;
  unitPrice?: number | string | null;
  /** Used only when `unitPrice` is missing (older records stored a line amount). */
  amount?: number | string | null;
  taxPercent?: number | string | null;
  /** Per-line discount, taken before tax. */
  discount?: number | string | null;
  discountType?: string | null;
}

export interface LineTotals {
  lineSubtotal: number;
  lineDiscount: number;
  /** Share of the invoice-level discount allocated to this line. */
  discountShare: number;
  /** Net taxable value of the line (after both discounts). */
  taxable: number;
  taxPercent: number;
  tax: number;
  cgst: number;
  sgst: number;
  igst: number;
  total: number;
}

export interface Totals {
  /** Sum of qty * rate before any discount. */
  subtotal: number;
  lineDiscount: number;
  invoiceDiscount: number;
  /** lineDiscount + invoiceDiscount. */
  discount: number;
  /** Net taxable value (subtotal - discount). */
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
  tax: number;
  roundOff: number;
  total: number;
  interState: boolean;
  lines: LineTotals[];
}

export interface ComputeInput {
  lines: ReadonlyArray<MoneyLine | null | undefined>;
  /** Invoice-level discount: an amount, or a percentage when discountType is "PERCENT". */
  discount?: number | string | null;
  discountType?: string | null;
  /** true = IGST, false = CGST + SGST. */
  interState?: boolean;
  /** Tax rate for lines that have none. Default 0: a missing rate is never silently 18. */
  defaultTaxPercent?: number;
}

const isPercent = (t?: string | null) => String(t ?? "").toUpperCase().startsWith("PERC");

export function computeTotals(input: ComputeInput): Totals {
  const interState = !!input.interState;
  const fallbackRate = input.defaultTaxPercent ?? 0;

  const core = computeCore({
    lines: (input.lines ?? []).map((raw) => {
      const l = raw ?? {};
      const hasPrice = l.unitPrice !== null && l.unitPrice !== undefined && l.unitPrice !== "";
      return {
        qty: toNumber(l.qty, 1),
        unitPrice: hasPrice ? toNumber(l.unitPrice) : 0,
        taxPercent: Math.max(0, toNumber(l.taxPercent, fallbackRate)),
        discount: Math.max(0, toNumber(l.discount)),
        discountType: isPercent(l.discountType) ? "PERCENT" as const : "AMOUNT" as const,
        subtotalOverride: hasPrice ? null : toNumber(l.amount),
      };
    }),
    invoiceDiscount: Math.max(0, toNumber(input.discount)),
    invoiceDiscountType: isPercent(input.discountType) ? "PERCENT" : "AMOUNT",
    taxMode: interState ? "IGST" : "CGST_SGST",
    strict: false,
  });

  const lines: LineTotals[] = core.lines.map((l) => ({
    lineSubtotal: l.lineSubtotal,
    lineDiscount: l.lineDiscount,
    discountShare: l.invoiceDiscountShare,
    taxable: l.taxable,
    taxPercent: l.taxPercent,
    tax: l.taxAmount,
    cgst: l.cgst,
    sgst: l.sgst,
    igst: l.igst,
    total: l.lineTotal,
  }));

  return {
    subtotal: core.subtotal,
    lineDiscount: core.lineDiscountTotal,
    invoiceDiscount: core.invoiceDiscount,
    discount: core.discountAmount,
    taxable: core.taxable,
    cgst: core.cgst,
    sgst: core.sgst,
    igst: core.igst,
    tax: core.taxAmount,
    roundOff: 0,
    total: core.total,
    interState,
    lines,
  };
}

// ─── Saved records ───────────────────────────────────────────────────────────

export interface DocLike {
  id?: string | null;
  lineItems?: ReadonlyArray<MoneyLine | null | undefined> | null;
  subtotal?: unknown;
  taxAmount?: unknown;
  cgstAmount?: unknown;
  sgstAmount?: unknown;
  igstAmount?: unknown;
  discount?: unknown;
  discountType?: unknown;
  roundOff?: unknown;
  total?: unknown;
  gstType?: unknown;
}

export interface DocTotals extends Totals {
  /** true when the numbers are the ones stored by the server. */
  fromServer: boolean;
}

/** A saved record carries server totals when it has an id and a finite total and tax amount. */
export function hasServerTotals(doc: DocLike): boolean {
  if (!doc.id) return false;
  const total = doc.total;
  const tax = doc.taxAmount;
  return total !== null && total !== undefined && total !== "" && Number.isFinite(Number(total))
    && tax !== null && tax !== undefined && tax !== "" && Number.isFinite(Number(tax));
}

/**
 * Totals to DISPLAY for a document. A saved record shows its stored totals (consistent with
 * what the server holds); a draft/preview with no id is computed live with `computeTotals`.
 * Per-line figures are always computed with the rule so a table can show them.
 */
export function resolveDocTotals(doc: DocLike, ctx: { interState: boolean; defaultTaxPercent?: number }): DocTotals {
  const lines = doc.lineItems ?? [];
  const live = computeTotals({
    lines,
    discount: toNumber(doc.discount),
    discountType: doc.discountType as string | undefined,
    interState: ctx.interState,
    defaultTaxPercent: ctx.defaultTaxPercent,
  });
  if (!hasServerTotals(doc)) return { ...live, fromServer: false };

  const total = round2(toNumber(doc.total));
  const tax = round2(toNumber(doc.taxAmount));
  const roundOff = round2(toNumber(doc.roundOff));
  const taxable = round2(total - tax - roundOff);
  const subtotalStored = doc.subtotal === null || doc.subtotal === undefined || doc.subtotal === ""
    ? taxable
    : round2(toNumber(doc.subtotal));
  const subtotal = Math.max(subtotalStored, taxable);
  const discount = round2(subtotal - taxable);

  let cgst = round2(toNumber(doc.cgstAmount));
  let sgst = round2(toNumber(doc.sgstAmount));
  let igst = round2(toNumber(doc.igstAmount));
  if (Math.abs(cgst + sgst + igst - tax) > 0.02) {
    // The split columns are empty or stale: derive it from the stored tax and the supply type.
    if (ctx.interState) { cgst = 0; sgst = 0; igst = tax; }
    else { cgst = round2(tax / 2); sgst = round2(tax - cgst); igst = 0; }
  }
  return {
    ...live,
    subtotal,
    lineDiscount: round2(Math.min(live.lineDiscount, discount)),
    invoiceDiscount: round2(discount - Math.min(live.lineDiscount, discount)),
    discount,
    taxable,
    cgst,
    sgst,
    igst,
    tax,
    roundOff,
    total,
    interState: igst > 0 && cgst === 0 && sgst === 0 ? true : ctx.interState,
    fromServer: true,
  };
}
