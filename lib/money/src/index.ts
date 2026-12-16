/**
 * @workspace/money: the ONE totals rule, used by the API server (what gets stored) and the web app
 * (live previews and prints), so the two can never disagree.
 *
 * Everything is integer arithmetic: amounts in paise, quantities and rates in thousandths
 * (rates in milli-percent: 18% is 18000). Every rounding step is "half away from zero" on exact
 * integers, so 10.5 x 622.41 = 6535.305 gives 6535.31 deterministically and no float error leaks.
 *
 * The rule (decisions.md, "Phase 4 contracts"):
 *  - per line:  lineSubtotal = qty x unitPrice, a line discount (amount or percent of the subtotal) comes off
 *               BEFORE tax: beforeInvoiceDiscount = lineSubtotal - lineDiscount
 *  - the invoice-level discount (amount, or percent of the sum of those values) is spread over the lines
 *    pro-rata to that value with a largest-remainder allocation, so the parts add up to the discount exactly
 *  - tax per line at the line's own rate (0 is a valid rate), on the value left after both discounts
 *  - CGST takes half of a line's tax rounded up to the paisa, SGST the rest; IGST takes all of it
 *  - every line is rounded to paise and each total is the exact sum of its rounded lines
 */

export class MoneyError extends Error {
  readonly field?: string;
  constructor(message: string, field?: string) {
    super(message);
    this.name = "MoneyError";
    this.field = field;
  }
}

// ---------------------------------------------------------------------------------------------
// Exact decimal -> integer scaling and rounding
// ---------------------------------------------------------------------------------------------

/**
 * `value x 10^scale` as an integer, rounding half away from zero on the DECIMAL text of the value
 * (not on its binary float), so 1.005 at scale 2 is 101 and 6535.305 is 653531. Non-finite or
 * unparseable input is 0.
 */
export function toScaledInt(value: number | string | null | undefined, scale: number): bigint {
  if (value === null || value === undefined || value === "") return 0n;
  if (typeof value === "number" && !Number.isFinite(value)) return 0n;
  const text = (typeof value === "number" ? String(value) : String(value).trim()).replace(/,/g, "");
  const m = /^([+-]?)(\d*)\.?(\d*)(?:e([+-]?\d+))?$/i.exec(text);
  if (!m || (m[2] === "" && m[3] === "")) return 0n;
  const negative = m[1] === "-";
  const exp = m[4] ? Number(m[4]) : 0;
  if (!Number.isFinite(exp) || Math.abs(exp) > 400) return 0n;
  const all = m[2] + m[3];
  const digits = all.replace(/^0+(?=\d)/, "");
  const lead = all.length - digits.length;
  // Position of the decimal point inside `digits` once scaled.
  const point = m[2].length - lead + exp + scale;
  let whole: string;
  let nextDigit: string;
  if (point >= digits.length) {
    whole = digits + "0".repeat(point - digits.length);
    nextDigit = "0";
  } else if (point >= 0) {
    whole = digits.slice(0, point);
    nextDigit = digits[point];
  } else {
    whole = "";
    nextDigit = "0";
  }
  let n = BigInt(whole === "" ? "0" : whole);
  if (nextDigit >= "5") n += 1n;
  return negative ? -n : n;
}

/** Integer division rounding half away from zero (exact, any sign; `den` must be positive). */
export function divRound(num: bigint, den: bigint): bigint {
  if (num < 0n) return -((2n * -num + den) / (2n * den));
  return (2n * num + den) / (2n * den);
}

/** Rounds to `decimals` places (half away from zero on the decimal text). */
export function roundTo(n: number, decimals: number): number {
  if (typeof n !== "number" || !Number.isFinite(n)) return 0;
  const out = Number(toScaledInt(n, decimals)) / 10 ** decimals;
  return out === 0 ? 0 : out;
}

/** Rounds to 2 decimals, half away from zero: round2(1.005) is 1.01, round2(6535.305) is 6535.31. */
export function round2(n: number): number {
  return roundTo(n, 2);
}

/** Rounds to 3 decimals (rates and quantities). */
export function round3(n: number): number {
  return roundTo(n, 3);
}

/** Whole paise of an amount (half away from zero). */
export function toPaise(n: number | string | null | undefined): number {
  return Number(toScaledInt(n, 2));
}

/** Paise back to a 2-decimal number. */
export function fromPaise(p: number | bigint): number {
  const out = Number(p) / 100;
  return out === 0 ? 0 : out;
}

/** Sums amounts in whole paise, so the total is exact however many terms there are. */
export function sumPaise(values: Iterable<number | string | null | undefined>): number {
  let paise = 0n;
  for (const v of values) paise += toScaledInt(v, 2);
  return fromPaise(paise);
}

// ---------------------------------------------------------------------------------------------
// Largest-remainder allocation
// ---------------------------------------------------------------------------------------------

/**
 * Splits `totalPaise` over `weights` (paise) pro-rata with the largest-remainder method: each part is
 * the floor of its exact share, and the leftover paise go one each to the largest fractional
 * remainders (ties to the earlier line). The parts ALWAYS sum to `totalPaise` (when it does not exceed
 * the sum of the weights) and a zero-weight line gets nothing.
 */
export function allocatePaise(totalPaise: number, weights: number[]): number[] {
  const W = weights.map((w) => BigInt(Math.max(0, Math.round(w))));
  const sum = W.reduce((a, b) => a + b, 0n);
  if (totalPaise <= 0 || sum <= 0n) return W.map(() => 0);
  const D = BigInt(Math.min(Math.round(totalPaise), Number(sum)));
  const parts: bigint[] = [];
  const rem: { i: number; r: bigint }[] = [];
  let allocated = 0n;
  W.forEach((w, i) => {
    const num = D * w;
    const q = num / sum;
    parts.push(q);
    allocated += q;
    rem.push({ i, r: num % sum });
  });
  let left = D - allocated;
  rem.sort((a, b) => (a.r === b.r ? a.i - b.i : a.r > b.r ? -1 : 1));
  for (const { i, r } of rem) {
    if (left <= 0n) break;
    if (r === 0n) continue;
    parts[i] += 1n;
    left -= 1n;
  }
  return parts.map(Number);
}

// ---------------------------------------------------------------------------------------------
// The totals rule
// ---------------------------------------------------------------------------------------------

export type DiscountKind = "AMOUNT" | "PERCENT";
export type TaxMode = "CGST_SGST" | "IGST" | "NONE";

export interface CoreLine {
  qty: number;
  unitPrice: number;
  /** Percent, up to 3 decimals. 0 is a valid rate. */
  taxPercent: number;
  /** Line discount: an amount, or a percent of the line subtotal when discountType is PERCENT. */
  discount: number;
  discountType: DiscountKind;
  /** Older records stored only a line amount: when set it replaces qty x unitPrice. */
  subtotalOverride?: number | null;
}

export interface CoreInput {
  lines: CoreLine[];
  /** Invoice-level discount: an amount, or a percent of the sum of the lines' values. */
  invoiceDiscount: number;
  invoiceDiscountType: DiscountKind;
  taxMode: TaxMode;
  /**
   * true: a discount larger than what it comes off throws MoneyError (the server).
   * false: it is clamped to what it comes off (live previews while typing).
   */
  strict?: boolean;
}

export interface CoreLineResult {
  qty: number;
  unitPrice: number;
  taxPercent: number;
  discount: number;
  discountType: DiscountKind;
  lineSubtotal: number;
  lineDiscount: number;
  /** lineSubtotal - lineDiscount: the amount printed in the Amount column. */
  beforeInvoiceDiscount: number;
  /** This line's pro-rata part of the invoice-level discount. */
  invoiceDiscountShare: number;
  /** What tax is charged on: beforeInvoiceDiscount - invoiceDiscountShare. */
  taxable: number;
  taxAmount: number;
  cgst: number;
  sgst: number;
  igst: number;
  /** taxable + taxAmount */
  lineTotal: number;
}

export interface CoreResult {
  lines: CoreLineResult[];
  subtotal: number;
  lineDiscountTotal: number;
  invoiceDiscount: number;
  /** lineDiscountTotal + invoiceDiscount */
  discountAmount: number;
  taxable: number;
  taxAmount: number;
  cgst: number;
  sgst: number;
  igst: number;
  /** taxable + taxAmount */
  total: number;
}

const PCT_DEN = 100000n; // milli-percent -> a fraction: x * rateMilli / 100000

/** The one totals calculation, on already-parsed numbers. */
export function computeCore(input: CoreInput): CoreResult {
  const strict = !!input.strict;
  const taxMode = input.taxMode;
  const rows = input.lines.map((l, i) => {
    const qtyMilli = toScaledInt(Math.max(0, l.qty), 3);
    const pricePaise = toScaledInt(Math.max(0, l.unitPrice), 2);
    const rateMilli = toScaledInt(Math.max(0, l.taxPercent), 3);
    const hasOverride = l.subtotalOverride !== null && l.subtotalOverride !== undefined;
    const subtotal = hasOverride ? toScaledInt(Math.max(0, l.subtotalOverride as number), 2) : divRound(qtyMilli * pricePaise, 1000n);
    let lineDiscount: bigint;
    let shownDiscount: number;
    if (l.discountType === "PERCENT") {
      let pct = toScaledInt(Math.max(0, l.discount), 3);
      if (pct > 100000n) {
        if (strict) throw new MoneyError(`Line ${i + 1}: discount cannot be above 100%`, "discount");
        pct = 100000n;
      }
      lineDiscount = divRound(subtotal * pct, PCT_DEN);
      shownDiscount = roundTo(l.discount, 3);
    } else {
      lineDiscount = toScaledInt(Math.max(0, l.discount), 2);
      if (lineDiscount > subtotal) {
        if (strict) throw new MoneyError(`Line ${i + 1}: discount is larger than the line amount`, "discount");
        lineDiscount = subtotal;
      }
      shownDiscount = roundTo(l.discount, 2);
    }
    return {
      qtyMilli, pricePaise, rateMilli, subtotal, lineDiscount, shownDiscount,
      base: subtotal - lineDiscount,
    };
  });

  const sumSubtotal = rows.reduce((a, r) => a + r.subtotal, 0n);
  const sumLineDiscount = rows.reduce((a, r) => a + r.lineDiscount, 0n);
  const sumBase = rows.reduce((a, r) => a + r.base, 0n);

  let invoiceDiscount: bigint;
  if (input.invoiceDiscountType === "PERCENT") {
    let pct = toScaledInt(Math.max(0, input.invoiceDiscount), 3);
    if (pct > 100000n) {
      if (strict) throw new MoneyError("Discount cannot be above 100%", "discount");
      pct = 100000n;
    }
    invoiceDiscount = divRound(sumBase * pct, PCT_DEN);
  } else {
    invoiceDiscount = toScaledInt(Math.max(0, input.invoiceDiscount), 2);
    if (invoiceDiscount > sumBase) {
      if (strict) throw new MoneyError("Discount is larger than the amount being discounted", "discount");
      invoiceDiscount = sumBase;
    }
  }

  const shares = allocatePaise(Number(invoiceDiscount), rows.map((r) => Number(r.base)));

  let sTaxable = 0n;
  let sTax = 0n;
  let sCgst = 0n;
  let sSgst = 0n;
  let sIgst = 0n;
  const lines: CoreLineResult[] = rows.map((r, i) => {
    const share = BigInt(shares[i]);
    const taxable = r.base - share;
    const tax = taxMode === "NONE" ? 0n : divRound(taxable * r.rateMilli, PCT_DEN);
    let cgst = 0n;
    let sgst = 0n;
    let igst = 0n;
    if (taxMode === "IGST") igst = tax;
    else if (taxMode === "CGST_SGST") {
      cgst = (tax + 1n) / 2n; // half, rounded up to the paisa
      sgst = tax - cgst;
    }
    sTaxable += taxable;
    sTax += tax;
    sCgst += cgst;
    sSgst += sgst;
    sIgst += igst;
    return {
      qty: Number(r.qtyMilli) / 1000,
      unitPrice: fromPaise(r.pricePaise),
      taxPercent: Number(r.rateMilli) / 1000,
      discount: r.shownDiscount,
      discountType: input.lines[i].discountType === "PERCENT" ? "PERCENT" : "AMOUNT",
      lineSubtotal: fromPaise(r.subtotal),
      lineDiscount: fromPaise(r.lineDiscount),
      beforeInvoiceDiscount: fromPaise(r.base),
      invoiceDiscountShare: fromPaise(share),
      taxable: fromPaise(taxable),
      taxAmount: fromPaise(tax),
      cgst: fromPaise(cgst),
      sgst: fromPaise(sgst),
      igst: fromPaise(igst),
      lineTotal: fromPaise(taxable + tax),
    };
  });

  return {
    lines,
    subtotal: fromPaise(sumSubtotal),
    lineDiscountTotal: fromPaise(sumLineDiscount),
    invoiceDiscount: fromPaise(invoiceDiscount),
    discountAmount: fromPaise(sumLineDiscount + invoiceDiscount),
    taxable: fromPaise(sTaxable),
    taxAmount: fromPaise(sTax),
    cgst: fromPaise(sCgst),
    sgst: fromPaise(sSgst),
    igst: fromPaise(sIgst),
    total: fromPaise(sTaxable + sTax),
  };
}
