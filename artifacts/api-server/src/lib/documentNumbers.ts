import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { financialYearOf } from "./money";
import { createError } from "../middleware/errorHandler";

/**
 * Document numbers (invoices, proforma invoices, quotations, purchase orders), Phase 4.
 *
 * - One counter per kind and Indian financial year (Apr-Mar) in the `finance_sequences` table.
 * - Allocation must run inside the same transaction that inserts the document. The counter row is locked
 *   (INSERT .. ON CONFLICT DO UPDATE) until commit, so concurrent creates serialize and never get the same
 *   number; a rolled-back insert also rolls the counter back, so a failed create leaves no gap.
 * - A unique index (financial_year, number) on every documents table is the last line of defence.
 * - Formats are the ones the app already used: invoice 0001, proforma PI-0001, quotation QT-00001, PO PO-1001.
 * - A number typed by the user must be in the standard format of its series, must be free in that financial year
 *   (400 / 409 otherwise), and never moves the counter unless it is exactly the next number: typing 9999 cannot
 *   make the next invoice 10000. The allocator simply skips a typed number when it reaches it.
 */

export type DocKind = "INVOICE" | "PROFORMA" | "QUOTATION" | "PURCHASE_ORDER";

interface KindSpec {
  table: "invoices" | "quotations" | "purchase_orders";
  /** Regex (Postgres flavour) with ONE group capturing the numeric part of numbers in this series. */
  pattern: string;
  /** Extra filter so tax invoices and proformas do not mix. */
  extraWhere: string;
  /** The first number of a series is offset + 1. */
  offset: number;
  format: (n: number) => string;
}

const SPECS: Record<DocKind, KindSpec> = {
  INVOICE: { table: "invoices", pattern: "^([0-9]{1,9})$", extraWhere: "COALESCE(invoice_type, 'TAX_INVOICE') <> 'PROFORMA'", offset: 0, format: (n) => String(n).padStart(4, "0") },
  PROFORMA: { table: "invoices", pattern: "^PI-([0-9]{1,9})$", extraWhere: "invoice_type = 'PROFORMA'", offset: 0, format: (n) => `PI-${String(n).padStart(4, "0")}` },
  QUOTATION: { table: "quotations", pattern: "^QT-([0-9]{1,9})$", extraWhere: "TRUE", offset: 0, format: (n) => `QT-${String(n).padStart(5, "0")}` },
  PURCHASE_ORDER: { table: "purchase_orders", pattern: "^PO-([0-9]{1,9})$", extraWhere: "TRUE", offset: 1000, format: (n) => `PO-${n + 1000}` },
};

/** Anything with an `execute` (the db or a transaction). */
type Executor = { execute: (query: any) => Promise<{ rows?: any[] }> };

const NUMBER_LABEL: Record<DocKind, string> = {
  INVOICE: "Invoice number",
  PROFORMA: "Proforma invoice number",
  QUOTATION: "Quotation number",
  PURCHASE_ORDER: "Purchase order number",
};

const sequenceKey = (kind: DocKind, fy: string) => `${kind}:${fy}`;

function parseSeries(kind: DocKind, number: string): number | null {
  const spec = SPECS[kind];
  const m = number.match(new RegExp(spec.pattern));
  if (!m) return null;
  const n = Number(m[1]) - spec.offset;
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Highest number already used in this series and financial year (soft-deleted rows included). */
async function seedFromExisting(ex: Executor, kind: DocKind, fy: string): Promise<number> {
  const spec = SPECS[kind];
  const res = await ex.execute(
    sql`SELECT max(substring(number from ${spec.pattern}::text)::bigint) AS max_n
        FROM ${sql.raw(spec.table)}
        WHERE financial_year = ${fy} AND number ~ ${spec.pattern}::text AND ${sql.raw(spec.extraWhere)}`,
  );
  const max = Number((res.rows?.[0] as any)?.max_n ?? 0);
  return Math.max(0, (Number.isFinite(max) ? max : 0) - spec.offset);
}

async function isTaken(ex: Executor, kind: DocKind, fy: string, number: string): Promise<boolean> {
  const spec = SPECS[kind];
  const res = await ex.execute(
    sql`SELECT 1 FROM ${sql.raw(spec.table)} WHERE financial_year = ${fy} AND number = ${number} LIMIT 1`,
  );
  return (res.rows ?? []).length > 0;
}

export interface AllocatedNumber {
  number: string;
  financialYear: string;
  /** Always false now: a requested number that cannot be used is rejected instead of silently replaced. */
  requestedWasTaken: boolean;
}

/**
 * Allocates the next number. Call it inside the transaction that inserts the document.
 * `requested` (a number the user typed) is validated: standard format of the series (400 INVALID_NUMBER) and free
 * in that financial year (409 NUMBER_TAKEN). The counter advances only when it is exactly the next number.
 */
export async function allocateDocumentNumber(
  tx: Executor,
  opts: { kind: DocKind; date?: string | Date | null; requested?: string | null },
): Promise<AllocatedNumber> {
  const fy = financialYearOf(opts.date ?? undefined);
  const key = sequenceKey(opts.kind, fy);
  const seed = await seedFromExisting(tx, opts.kind, fy);

  // Lock the counter row for this series (created on first use from the highest existing number).
  const locked = await tx.execute(
    sql`INSERT INTO finance_sequences (id, last_value, updated_at) VALUES (${key}, ${seed}, now())
        ON CONFLICT (id) DO UPDATE SET updated_at = now()
        RETURNING last_value`,
  );
  // The counter row is the truth. The seed (highest existing number) only initialises it the first time the series
  // is used, so a number typed far ahead later on cannot drag the counter along with it.
  let last = Number((locked.rows?.[0] as any)?.last_value ?? seed);

  const requested = (opts.requested ?? "").toString().trim().slice(0, 40);
  if (requested) {
    const n = parseSeries(opts.kind, requested);
    // Canonical form only ("0005", not "5"), so the same number cannot exist in two spellings.
    if (n === null || SPECS[opts.kind].format(n) !== requested) {
      throw createError(
        `${NUMBER_LABEL[opts.kind]} "${requested}" is not in this series' format (like ${SPECS[opts.kind].format(1)})`,
        400,
        "INVALID_NUMBER",
        "number",
      );
    }
    if (await isTaken(tx, opts.kind, fy, requested)) {
      throw createError(`${NUMBER_LABEL[opts.kind]} "${requested}" is already used in financial year ${fy}`, 409, "NUMBER_TAKEN", "number");
    }
    // Only the very next number moves the counter; anything further ahead leaves the sequence where it was.
    if (n === last + 1) {
      await tx.execute(sql`UPDATE finance_sequences SET last_value = ${n}, updated_at = now() WHERE id = ${key}`);
    }
    return { number: requested, financialYear: fy, requestedWasTaken: false };
  }

  for (let attempt = 0; attempt < 1000; attempt++) {
    last += 1;
    const candidate = SPECS[opts.kind].format(last);
    if (!(await isTaken(tx, opts.kind, fy, candidate))) {
      await tx.execute(sql`UPDATE finance_sequences SET last_value = ${last}, updated_at = now() WHERE id = ${key}`);
      return { number: candidate, financialYear: fy, requestedWasTaken: false };
    }
  }
  throw new Error("Could not allocate a document number");
}

/** The number the next create would get, without reserving it (for the "next number" hint in forms). */
export async function peekNextDocumentNumber(kind: DocKind, date?: string | Date | null): Promise<{ number: string; financialYear: string }> {
  const fy = financialYearOf(date ?? undefined);
  const seed = await seedFromExisting(db, kind, fy);
  const res = await db.execute(sql`SELECT last_value FROM finance_sequences WHERE id = ${sequenceKey(kind, fy)}`);
  let last = res.rows?.[0] ? Number((res.rows[0] as any).last_value) : seed;
  for (let attempt = 0; attempt < 1000; attempt++) {
    last += 1;
    const candidate = SPECS[kind].format(last);
    if (!(await isTaken(db, kind, fy, candidate))) return { number: candidate, financialYear: fy };
  }
  return { number: SPECS[kind].format(last), financialYear: fy };
}

/** True for a Postgres unique-violation (23505), however the driver wrapped it. */
export function isUniqueViolation(err: unknown): boolean {
  const e = err as any;
  return e?.code === "23505" || e?.cause?.code === "23505";
}
