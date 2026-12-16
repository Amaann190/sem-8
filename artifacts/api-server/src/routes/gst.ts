import { Router } from "express";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { asyncHandler } from "../lib/asyncHandler";
import { createError } from "../middleware/errorHandler";
import { requirePermission } from "../middleware/auth";
import { round2, sumMoney, todayIST, toMoney } from "../lib/money";

const router = Router();

interface Period {
  period: string;
  from: string;
  to: string;
}

function lastDayOfMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/**
 * `YYYY-MM` is one calendar month; `YYYY-Qn` is an Indian financial-year quarter (YYYY = FY start year; Q1 = Apr-Jun ... Q4 = Jan-Mar YYYY+1).
 * With no period the current month (India time) is used.
 */
export function parseGstPeriod(raw: unknown): Period {
  const value = typeof raw === "string" && raw.trim() ? raw.trim().toUpperCase() : todayIST().slice(0, 7);
  const month = value.match(/^(\d{4})-(0[1-9]|1[0-2])$/);
  if (month) {
    const y = Number(month[1]);
    const m = Number(month[2]);
    return {
      period: value,
      from: `${month[1]}-${month[2]}-01`,
      to: `${month[1]}-${month[2]}-${String(lastDayOfMonth(y, m)).padStart(2, "0")}`,
    };
  }
  const quarter = value.match(/^(\d{4})-Q([1-4])$/);
  if (quarter) {
    // Indian financial year: YYYY is the FY start year. Q1 = Apr-Jun YYYY ... Q4 = Jan-Mar YYYY+1.
    const fy = Number(quarter[1]);
    const q = Number(quarter[2]);
    const startIdx = 3 + (q - 1) * 3; // months since Jan of FY start year, 0-based (Apr = 3)
    const sy = fy + Math.floor(startIdx / 12);
    const sm = (startIdx % 12) + 1;
    const ey = fy + Math.floor((startIdx + 2) / 12);
    const em = ((startIdx + 2) % 12) + 1;
    return {
      period: value,
      from: `${sy}-${String(sm).padStart(2, "0")}-01`,
      to: `${ey}-${String(em).padStart(2, "0")}-${String(lastDayOfMonth(ey, em)).padStart(2, "0")}`,
    };
  }
  throw createError("period must be YYYY-MM or YYYY-Qn (for example 2026-04 or 2026-Q2)", 400, "INVALID_PERIOD", "period");
}

interface Head {
  cgst: number;
  sgst: number;
  igst: number;
  total: number;
  taxable: number;
  count: number;
}

function toHead(row: any): Head {
  const cgst = toMoney(row?.cgst);
  const sgst = toMoney(row?.sgst);
  const igst = toMoney(row?.igst);
  return {
    cgst,
    sgst,
    igst,
    total: round2(cgst + sgst + igst),
    taxable: toMoney(row?.taxable),
    count: Number(row?.count ?? 0),
  };
}

/** Output GST: issued (not draft, not cancelled), non-deleted tax invoices dated inside the period. */
async function outputGst(from: string, to: string): Promise<Head> {
  const r = await db.execute(sql`
    SELECT COALESCE(SUM(cgst_amount), 0) AS cgst, COALESCE(SUM(sgst_amount), 0) AS sgst, COALESCE(SUM(igst_amount), 0) AS igst,
           COALESCE(SUM(subtotal - COALESCE(discount_amount, 0)), 0) AS taxable, COUNT(*) AS count
    FROM invoices
    WHERE deleted_at IS NULL
      AND COALESCE(invoice_type, 'TAX_INVOICE') <> 'PROFORMA'
      AND status NOT IN ('DRAFT', 'CANCELLED')
      AND left(invoice_date, 10) >= ${from} AND left(invoice_date, 10) <= ${to}`);
  return toHead(r.rows?.[0]);
}

/** Input tax credit: only RECEIVED, ITC-eligible, non-deleted purchase orders received inside the period. */
async function itcGst(from: string, to: string): Promise<Head> {
  const r = await db.execute(sql`
    SELECT COALESCE(SUM(cgst_amount), 0) AS cgst, COALESCE(SUM(sgst_amount), 0) AS sgst, COALESCE(SUM(igst_amount), 0) AS igst,
           COALESCE(SUM(subtotal - COALESCE(discount_amount, 0)), 0) AS taxable, COUNT(*) AS count
    FROM purchase_orders
    WHERE deleted_at IS NULL
      AND status = 'RECEIVED'
      AND itc_eligible = 'true'
      AND left(COALESCE(NULLIF(receipt_date, ''), order_date), 10) >= ${from}
      AND left(COALESCE(NULLIF(receipt_date, ''), order_date), 10) <= ${to}`);
  return toHead(r.rows?.[0]);
}

// GET /api/gst/summary?period=YYYY-MM | YYYY-Qn
router.get("/summary", requirePermission("invoices.view"), asyncHandler(async (req, res) => {
  const p = parseGstPeriod(req.query.period);
  const [output, itc] = await Promise.all([outputGst(p.from, p.to), itcGst(p.from, p.to)]);
  const cgst = round2(output.cgst - itc.cgst);
  const sgst = round2(output.sgst - itc.sgst);
  const igst = round2(output.igst - itc.igst);
  return res.json({
    period: p.period,
    from: p.from,
    to: p.to,
    output,
    itc,
    net: { cgst, sgst, igst, total: round2(cgst + sgst + igst) },
  });
}));

// Older ledger view (all time unless ?period= is given), now built on the same rules as /summary.
router.get("/ledger-summary", requirePermission("invoices.view"), asyncHandler(async (req, res) => {
  const range = req.query.period ? parseGstPeriod(req.query.period) : { period: "ALL", from: "0000-01-01", to: "9999-12-31" };
  const [output, itc] = await Promise.all([outputGst(range.from, range.to), itcGst(range.from, range.to)]);

  const revenue = await db.execute(sql`
    SELECT COALESCE(SUM(total), 0) AS billed FROM invoices
    WHERE deleted_at IS NULL AND COALESCE(invoice_type, 'TAX_INVOICE') <> 'PROFORMA' AND status NOT IN ('DRAFT', 'CANCELLED')
      AND left(invoice_date, 10) >= ${range.from} AND left(invoice_date, 10) <= ${range.to}`);

  const po = await db.execute(sql`
    SELECT COALESCE(SUM(subtotal - COALESCE(discount_amount, 0)), 0) AS taxable, COALESCE(SUM(tax_amount), 0) AS tax
    FROM purchase_orders
    WHERE deleted_at IS NULL AND status = 'RECEIVED'
      AND left(COALESCE(NULLIF(receipt_date, ''), order_date), 10) >= ${range.from} AND left(COALESCE(NULLIF(receipt_date, ''), order_date), 10) <= ${range.to}`);

  // Delayed payments: issued invoices with an outstanding balance that are flagged delayed or overdue.
  const delayed = await db.execute(sql`
    SELECT i.client_id, COALESCE(c.company_name, 'Unnamed Client') AS client_name, i.total, COALESCE(i.delayed_days, 0) AS delayed_days,
           COALESCE((SELECT SUM(p.amount + COALESCE(p.tds_amount, 0)) FROM payments p WHERE p.invoice_id = i.id AND p.deleted_at IS NULL AND p.status = 'SUCCESS'), 0) AS paid
    FROM invoices i LEFT JOIN clients c ON c.id = i.client_id
    WHERE i.deleted_at IS NULL AND COALESCE(i.invoice_type, 'TAX_INVOICE') <> 'PROFORMA' AND i.status NOT IN ('DRAFT', 'CANCELLED', 'PAID')
      AND (i.payment_status = 'DELAYED_PAYMENT' OR i.status = 'OVERDUE' OR COALESCE(i.delayed_days, 0) > 0)`);

  let delayedCount = 0;
  let delayedAmount = 0;
  let totalDays = 0;
  const clients: Record<string, { clientName: string; count: number; totalAmount: number; maxDelay: number }> = {};
  for (const r of (delayed.rows ?? []) as any[]) {
    const balance = Math.max(0, round2(toMoney(r.total) - toMoney(r.paid)));
    const days = Number(r.delayed_days) || 0;
    delayedCount += 1;
    delayedAmount += balance;
    totalDays += days;
    const key = r.client_id || "unknown";
    clients[key] ??= { clientName: r.client_name, count: 0, totalAmount: 0, maxDelay: 0 };
    clients[key].count += 1;
    clients[key].totalAmount = round2(clients[key].totalAmount + balance);
    clients[key].maxDelay = Math.max(clients[key].maxDelay, days);
  }

  const outputTax = output.total;
  const credit = itc.total;
  return res.json({
    period: range.period,
    outputGst: {
      totalRevenue: toMoney((revenue.rows?.[0] as any)?.billed),
      taxableAmount: output.taxable,
      cgst: output.cgst,
      sgst: output.sgst,
      igst: output.igst,
      totalOutputTax: outputTax,
    },
    inputGst: {
      fromPurchaseOrders: {
        taxable: toMoney((po.rows?.[0] as any)?.taxable),
        taxPaid: toMoney((po.rows?.[0] as any)?.tax),
        itcEligible: credit,
      },
      // Expenses no longer carry self-declared credit: only received, ITC-eligible purchase orders count.
      fromEmployeeExpenses: { taxable: 0, taxPaid: 0, itcEligible: 0 },
      totalItcClaimable: credit,
    },
    netGstLiability: {
      outputGstCollected: outputTax,
      eligibleInputTaxCredit: credit,
      netPayableToGovernment: round2(Math.max(0, outputTax - credit)),
      excessCreditCarryForward: round2(Math.max(0, credit - outputTax)),
    },
    delayedPayments: {
      delayedCount,
      delayedAmount: sumMoney([delayedAmount]),
      averageDelayDays: delayedCount > 0 ? Math.round(totalDays / delayedCount) : 0,
      delayedClients: Object.values(clients),
    },
  });
}));

export default router;
