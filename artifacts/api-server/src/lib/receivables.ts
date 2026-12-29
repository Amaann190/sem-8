import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { istDate } from "./ist";
import { round2, sumMoney, todayIST, toMoney } from "./money";
import { isValidDateString } from "./payroll-calc";

// Due dates are calendar days, so they are compared as IST days: work due today is never overdue.

/** Whole days from `today` (YYYY-MM-DD) to the IST day of a due date; negative once it has passed. */
export function daysUntilDue(due: Date | string, today: string): number {
  return Math.round((Date.parse(istDate(due)) - Date.parse(today)) / 86_400_000);
}

/** Issued tax invoice with money still unpaid and its due day behind us (or marked Overdue by hand). */
export function isInvoiceOverdue(
  invoice: { status: string | null; invoiceType?: string | null; dueDate: string | null; total?: unknown },
  paid: number,
  today: string = todayIST(),
): boolean {
  if (invoice.invoiceType === "PROFORMA" || ["DRAFT", "PAID", "CANCELLED"].includes(invoice.status ?? "")) return false;
  if (toMoney(invoice.total) - paid <= 0) return false;
  return invoice.status === "OVERDUE" || (!!invoice.dueDate && String(invoice.dueDate).slice(0, 10) < today);
}

/** An issued, non-cancelled tax invoice with the money received for it (payments + TDS). */
export interface IssuedInvoice {
  clientId: string | null;
  clientName: string | null;
  status: string | null;
  /** YYYY-MM-DD; null when missing or not a real date. */
  dueDate: string | null;
  /** A due date was entered, but it is not a real date. */
  dueDateUnreadable: boolean;
  currency: string | null;
  total: number;
  paid: number;
  /** Unpaid part, never below zero. */
  balance: number;
}

/** The column is free text, so old or imported rows can hold anything: only a real calendar date counts as a due date. */
export function readDueDate(value: unknown): string | null {
  const day = String(value ?? "").trim().slice(0, 10);
  return isValidDateString(day) ? day : null;
}

/** The invoices behind both the finance summary and the ageing view, so their totals cannot drift apart. */
export async function loadIssuedTaxInvoices(): Promise<IssuedInvoice[]> {
  const result = await db.execute(sql`
    WITH collected AS (
      SELECT invoice_id, SUM(amount + COALESCE(tds_amount, 0)) AS paid
      FROM payments WHERE deleted_at IS NULL AND status = 'SUCCESS' GROUP BY invoice_id
    )
    SELECT i.client_id, cl.company_name, i.status, i.due_date, i.currency, i.total, COALESCE(c.paid, 0) AS paid
    FROM invoices i
    LEFT JOIN collected c ON c.invoice_id = i.id
    LEFT JOIN clients cl ON cl.id = i.client_id
    WHERE i.deleted_at IS NULL AND COALESCE(i.invoice_type, 'TAX_INVOICE') <> 'PROFORMA'`);
  return ((result.rows ?? []) as Array<Record<string, any>>)
    .filter((r) => r.status !== "CANCELLED" && r.status !== "DRAFT")
    .map((r) => {
      const total = toMoney(r.total);
      const paid = toMoney(r.paid);
      return {
        clientId: r.client_id ?? null,
        clientName: r.company_name ?? null,
        status: r.status ?? null,
        dueDate: readDueDate(r.due_date),
        dueDateUnreadable: String(r.due_date ?? "").trim() !== "" && readDueDate(r.due_date) === null,
        currency: r.currency ?? null,
        total,
        paid,
        balance: round2(Math.max(0, total - paid)),
      };
    });
}

/**
 * Is this unpaid balance past due? The shared overdue rule, except that an invoice labelled Paid whose recorded
 * payments do not cover it (old data) is judged by its due date, because the summary counts its balance as owed.
 */
export function isReceivableOverdue(inv: Pick<IssuedInvoice, "status" | "dueDate" | "total" | "paid">, today: string = todayIST()): boolean {
  return isInvoiceOverdue({ ...inv, status: inv.status === "PAID" ? "SENT" : inv.status }, inv.paid, today);
}

const BUCKETS = ["notDue", "days1to30", "days31to60", "days61to90", "over90"] as const;
export type AgeingBucket = (typeof BUCKETS)[number];

/** The ageing column of an unpaid invoice. One marked Overdue by hand before its due date counts as 1-30 days. */
export function ageingBucket(inv: Pick<IssuedInvoice, "status" | "dueDate" | "total" | "paid">, today: string = todayIST()): AgeingBucket {
  if (!isReceivableOverdue(inv, today)) return "notDue";
  const days = inv.dueDate ? -daysUntilDue(inv.dueDate, today) : 0;
  if (days <= 30) return "days1to30";
  if (days <= 60) return "days31to60";
  if (days <= 90) return "days61to90";
  return "over90";
}

export type AgeingAmounts = Record<AgeingBucket, number> & {
  /** Sum of the four past-due buckets. */
  overdue: number;
  /** Everything owed: overdue plus not yet due. */
  outstanding: number;
};

function amountsOf(invoices: IssuedInvoice[], today: string): AgeingAmounts {
  const parts: Record<AgeingBucket, number[]> = { notDue: [], days1to30: [], days31to60: [], days61to90: [], over90: [] };
  for (const inv of invoices) parts[ageingBucket(inv, today)].push(inv.balance);
  const sums = Object.fromEntries(BUCKETS.map((b) => [b, sumMoney(parts[b])])) as Record<AgeingBucket, number>;
  const overdue = sumMoney([sums.days1to30, sums.days31to60, sums.days61to90, sums.over90]);
  return { ...sums, overdue, outstanding: sumMoney([overdue, sums.notDue]) };
}

/** Who owes how much for how long: one row per client with an unpaid balance, the largest overdue amount first. */
export function buildAgeing(invoices: IssuedInvoice[], today: string = todayIST()) {
  const open = invoices.filter((i) => i.balance > 0);
  const unreadable = open.filter((i) => i.dueDateUnreadable && ageingBucket(i, today) === "notDue");
  const byClient = new Map<string | null, IssuedInvoice[]>();
  for (const inv of open) {
    const list = byClient.get(inv.clientId);
    if (list) list.push(inv);
    else byClient.set(inv.clientId, [inv]);
  }
  const clients = [...byClient.entries()]
    .map(([clientId, list]) => ({ clientId, clientName: list[0].clientName, invoiceCount: list.length, ...amountsOf(list, today) }))
    .sort((a, b) => b.overdue - a.overdue || b.outstanding - a.outstanding || (a.clientName ?? "").localeCompare(b.clientName ?? ""));
  return {
    asOf: today,
    clients,
    totals: { invoiceCount: open.length, ...amountsOf(open, today) },
    // Balances are added at face value without conversion, as in the summary; the screen says so when this is not empty.
    otherCurrencies: [...new Set(open.map((i) => (i.currency || "INR").toUpperCase()))].filter((c) => c !== "INR").sort(),
    // Counted under notDue only because their due date is not a real date; the screen names them so they can be corrected.
    unreadableDueDates: { invoiceCount: unreadable.length, amount: sumMoney(unreadable.map((i) => i.balance)) },
  };
}
