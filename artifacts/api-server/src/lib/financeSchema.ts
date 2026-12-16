import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { logger } from "./logger";
import { financialYearOf } from "./money";

/**
 * Idempotent in-place migration for the finance area (Phase 4). Called from bootstrapDatabase() on every boot.
 * A failing step is logged and skipped (the same policy as the rest of bootstrap), never fatal.
 *
 * Migration notes
 *  - real/double precision -> numeric. The cast goes through the column's shortest decimal text (col::text::numeric),
 *    i.e. exactly the number users saw (1234567.9 stays 1234567.90). A direct real::numeric cast keeps only
 *    6 significant digits (1234567.5 would become 1234570) and going through double precision would expose the
 *    float4 noise (1234567.875); the text hop does neither. The value is then rounded to 2 decimals (rates to 3).
 *  - financial_year is backfilled from the document date (Apr-Mar). Duplicate numbers inside one financial year
 *    (possible before the unique index existed) are renamed "<number>-D<n>" (n >= 2, oldest keeps its number)
 *    so the unique index can be created. Each rename is logged as a warning.
 *  - Legacy invoices stored the discount AMOUNT in `discount` (even with type PERCENT). They are normalised to
 *    discount_amount = discount and discount_type = FIXED, so a reload shows the amount that was charged.
 *  - paid_at is backfilled for PAID invoices from the latest payment (else updated_at).
 *  - Finance foreign keys become ON DELETE RESTRICT (clients and invoices are soft-deleted, never hard-deleted).
 *  - purchase_orders.itc_eligible now defaults to 'false'. Existing rows keep whatever value they have.
 */

async function dataTypeOf(table: string, column: string): Promise<string | null> {
  const res = await db.execute(
    sql`SELECT data_type FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = ${table} AND column_name = ${column}`,
  );
  const row = (res.rows ?? [])[0] as { data_type?: string } | undefined;
  return row?.data_type ?? null;
}

const IDENT = /^[a-z_][a-z0-9_]*$/;

/**
 * Converts a float column to numeric(precision, scale) in place when it is not numeric yet.
 * Returns true when it altered the column. Table and column names are developer constants.
 */
export async function convertFloatColumnToNumeric(
  table: string,
  column: string,
  precision = 14,
  scale = 2,
): Promise<boolean> {
  if (!IDENT.test(table) || !IDENT.test(column)) throw new Error("convertFloatColumnToNumeric: invalid identifier");
  const current = await dataTypeOf(table, column);
  if (current === null || current === "numeric") return false;
  await db.execute(
    sql.raw(
      `ALTER TABLE "${table}" ALTER COLUMN "${column}" TYPE numeric(${precision},${scale}) ` +
        `USING round("${column}"::text::numeric, ${scale})`,
    ),
  );
  return true;
}

async function run(stmt: string): Promise<void> {
  try {
    await db.execute(sql.raw(stmt));
  } catch (err) {
    logger.warn({ err, stmt: stmt.slice(0, 200) }, "Finance bootstrap statement warning");
  }
}

async function tableExists(table: string): Promise<boolean> {
  const res = await db.execute(sql`SELECT to_regclass(${`public.${table}`}) AS t`);
  return Boolean((res.rows?.[0] as any)?.t);
}

async function indexExists(name: string): Promise<boolean> {
  const res = await db.execute(sql`SELECT 1 FROM pg_indexes WHERE schemaname = current_schema() AND indexname = ${name}`);
  return (res.rows ?? []).length > 0;
}

/**
 * Makes sure the foreign key on table.column -> refTable(id) has the wanted ON DELETE action
 * (r = RESTRICT, n = SET NULL, c = CASCADE). Replaces the constraint under its existing name when it differs.
 */
export async function ensureForeignKeyAction(
  table: string,
  column: string,
  refTable: string,
  action: "RESTRICT" | "SET NULL" | "CASCADE",
): Promise<boolean> {
  if (![table, column, refTable].every((s) => IDENT.test(s))) throw new Error("ensureForeignKeyAction: invalid identifier");
  if (!(await tableExists(table)) || !(await tableExists(refTable))) return false;
  const want = action === "RESTRICT" ? "r" : action === "SET NULL" ? "n" : "c";
  const res = await db.execute(sql`
    SELECT c.conname, c.confdeltype
    FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
    WHERE c.contype = 'f'
      AND c.conrelid = to_regclass(${`public.${table}`})
      AND c.confrelid = to_regclass(${`public.${refTable}`})
      AND a.attname = ${column}`);
  const rows = (res.rows ?? []) as Array<{ conname: string; confdeltype: string }>;
  if (rows.length === 0) {
    await db.execute(sql.raw(`ALTER TABLE "${table}" ADD CONSTRAINT "${table}_${column}_fk" FOREIGN KEY ("${column}") REFERENCES "${refTable}"("id") ON DELETE ${action}`));
    return true;
  }
  let changed = false;
  for (const row of rows) {
    if (row.confdeltype === want) continue;
    // One statement: Postgres applies DROP + ADD atomically, so a failing ADD can never leave the table without its FK.
    await db.execute(sql.raw(
      `ALTER TABLE "${table}" DROP CONSTRAINT "${row.conname}", ` +
      `ADD CONSTRAINT "${row.conname}" FOREIGN KEY ("${column}") REFERENCES "${refTable}"("id") ON DELETE ${action}`,
    ));
    changed = true;
  }
  return changed;
}

/** Sets financial_year from the document date for rows that have none. */
async function backfillFinancialYear(table: "invoices" | "quotations" | "purchase_orders", dateColumn: string): Promise<number> {
  const res = await db.execute(
    sql.raw(`SELECT id, ${dateColumn} AS doc_date, created_at FROM ${table} WHERE financial_year IS NULL LIMIT 20000`),
  );
  const rows = (res.rows ?? []) as Array<{ id: string; doc_date: string | null; created_at: Date | string | null }>;
  if (rows.length === 0) return 0;
  for (let i = 0; i < rows.length; i += 500) {
    const chunk = rows.slice(i, i + 500);
    const values = chunk.map((r) => {
      const fy = financialYearOf(r.doc_date ? String(r.doc_date) : r.created_at ? new Date(r.created_at as any) : undefined);
      return sql`(${r.id}, ${fy})`;
    });
    await db.execute(
      sql`UPDATE ${sql.raw(table)} AS t SET financial_year = v.fy FROM (VALUES ${sql.join(values, sql`, `)}) AS v(id, fy) WHERE t.id = v.id`,
    );
  }
  return rows.length;
}

/** Renames later duplicates of (financial_year, number) so the unique index can be created. */
async function dedupeNumbers(table: "invoices" | "quotations" | "purchase_orders"): Promise<number> {
  const res = await db.execute(
    sql.raw(`
      WITH ranked AS (
        SELECT id, financial_year, number,
               row_number() OVER (PARTITION BY financial_year, number ORDER BY created_at, id) AS rn
        FROM ${table} WHERE number IS NOT NULL
      )
      UPDATE ${table} t SET number = t.number || '-D' || r.rn
      FROM ranked r WHERE t.id = r.id AND r.rn > 1
      RETURNING t.id, t.number`),
  );
  const renamed = res.rows ?? [];
  if (renamed.length > 0) {
    logger.warn({ table, count: renamed.length }, "Finance bootstrap: renamed duplicate document numbers (suffix -D<n>) before adding the unique index");
  }
  return renamed.length;
}

const MONEY_COLUMNS: Array<[string, string, number, number]> = [
  ["invoices", "subtotal", 14, 2],
  ["invoices", "tax_amount", 14, 2],
  ["invoices", "cgst_amount", 14, 2],
  ["invoices", "sgst_amount", 14, 2],
  ["invoices", "igst_amount", 14, 2],
  ["invoices", "discount", 14, 2],
  ["invoices", "total", 14, 2],
  ["invoice_items", "qty", 14, 3],
  ["invoice_items", "unit_price", 14, 2],
  ["invoice_items", "tax_percent", 6, 3],
  ["payments", "amount", 14, 2],
  ["payments", "tds_amount", 14, 2],
  ["quotations", "subtotal", 14, 2],
  ["quotations", "tax_amount", 14, 2],
  ["quotations", "discount", 14, 2],
  ["quotations", "total", 14, 2],
  ["quotation_items", "qty", 14, 3],
  ["quotation_items", "unit_price", 14, 2],
  ["quotation_items", "tax_percent", 6, 3],
  ["purchase_orders", "subtotal", 14, 2],
  ["purchase_orders", "tax_amount", 14, 2],
  ["purchase_orders", "cgst_amount", 14, 2],
  ["purchase_orders", "sgst_amount", 14, 2],
  ["purchase_orders", "igst_amount", 14, 2],
  ["purchase_orders", "total", 14, 2],
  ["purchase_order_items", "qty", 14, 3],
  ["purchase_order_items", "unit_price", 14, 2],
  ["purchase_order_items", "tax_percent", 6, 3],
  ["proposals", "value", 14, 2],
  ["proposal_items", "qty", 14, 3],
  ["proposal_items", "unit_price", 14, 2],
  ["proposal_items", "total_price", 14, 2],
  ["clients", "monthly_retainer", 14, 2],
  ["vendors", "commercial_rate_per_reel", 14, 2],
  ["agency_settings", "tax_percent", 6, 3],
];

export async function ensureFinanceSchema(): Promise<void> {
  // 1. real -> numeric
  for (const [table, column, precision, scale] of MONEY_COLUMNS) {
    try {
      if (await convertFloatColumnToNumeric(table, column, precision, scale)) {
        logger.info({ table, column }, "Finance bootstrap: converted column to numeric");
      }
    } catch (err) {
      logger.warn({ err, table, column }, "Finance bootstrap: numeric conversion failed (column left unchanged)");
    }
  }

  // 2. New columns (tables created by older runtime DDL or older pushes do not have them yet)
  const statements = [
    `ALTER TABLE leads ADD COLUMN IF NOT EXISTS converted_client_id TEXT`,
    // invoices
    `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS financial_year TEXT`,
    `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS retainer_period TEXT`,
    `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS place_of_supply TEXT`,
    `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS discount_amount NUMERIC(14,2) DEFAULT 0`,
    `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS paid_at TIMESTAMP`,
    `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMP`,
    `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS cancel_reason TEXT`,
    `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS cancelled_by TEXT`,
    `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS deleted_by TEXT`,
    `ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS discount NUMERIC(14,2) DEFAULT 0`,
    `ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS discount_type TEXT DEFAULT 'AMOUNT'`,
    `ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS taxable_amount NUMERIC(14,2) DEFAULT 0`,
    `ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS tax_amount NUMERIC(14,2) DEFAULT 0`,
    // payments
    `ALTER TABLE payments ADD COLUMN IF NOT EXISTS deleted_by TEXT`,
    // quotations
    `ALTER TABLE quotations ADD COLUMN IF NOT EXISTS financial_year TEXT`,
    `ALTER TABLE quotations ADD COLUMN IF NOT EXISTS converted_invoice_id TEXT`,
    `ALTER TABLE quotations ADD COLUMN IF NOT EXISTS cgst_amount NUMERIC(14,2) DEFAULT 0`,
    `ALTER TABLE quotations ADD COLUMN IF NOT EXISTS sgst_amount NUMERIC(14,2) DEFAULT 0`,
    `ALTER TABLE quotations ADD COLUMN IF NOT EXISTS igst_amount NUMERIC(14,2) DEFAULT 0`,
    `ALTER TABLE quotations ADD COLUMN IF NOT EXISTS gst_type TEXT DEFAULT 'CGST_SGST'`,
    `ALTER TABLE quotations ADD COLUMN IF NOT EXISTS discount_amount NUMERIC(14,2) DEFAULT 0`,
    `ALTER TABLE quotations ADD COLUMN IF NOT EXISTS deleted_by TEXT`,
    `ALTER TABLE quotation_items ADD COLUMN IF NOT EXISTS discount NUMERIC(14,2) DEFAULT 0`,
    `ALTER TABLE quotation_items ADD COLUMN IF NOT EXISTS discount_type TEXT DEFAULT 'AMOUNT'`,
    `ALTER TABLE quotation_items ADD COLUMN IF NOT EXISTS taxable_amount NUMERIC(14,2) DEFAULT 0`,
    `ALTER TABLE quotation_items ADD COLUMN IF NOT EXISTS tax_amount NUMERIC(14,2) DEFAULT 0`,
    // purchase orders
    `ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS financial_year TEXT`,
    `ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS currency TEXT DEFAULT 'INR'`,
    `ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS gst_type TEXT DEFAULT 'CGST_SGST'`,
    `ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS discount NUMERIC(14,2) DEFAULT 0`,
    `ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS discount_type TEXT DEFAULT 'AMOUNT'`,
    `ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS discount_amount NUMERIC(14,2) DEFAULT 0`,
    `ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS deleted_by TEXT`,
    `ALTER TABLE purchase_order_items ADD COLUMN IF NOT EXISTS discount NUMERIC(14,2) DEFAULT 0`,
    `ALTER TABLE purchase_order_items ADD COLUMN IF NOT EXISTS discount_type TEXT DEFAULT 'AMOUNT'`,
    `ALTER TABLE purchase_order_items ADD COLUMN IF NOT EXISTS taxable_amount NUMERIC(14,2) DEFAULT 0`,
    `ALTER TABLE purchase_order_items ADD COLUMN IF NOT EXISTS tax_amount NUMERIC(14,2) DEFAULT 0`,
    `ALTER TABLE purchase_orders ALTER COLUMN itc_eligible SET DEFAULT 'false'`,
    // clients, expenses
    `ALTER TABLE clients ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMP`,
    `ALTER TABLE clients ADD COLUMN IF NOT EXISTS deleted_by TEXT`,
    `ALTER TABLE employee_expenses ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMP`,
    `ALTER TABLE employee_expenses ADD COLUMN IF NOT EXISTS deleted_by TEXT`,
    // company settings (the existing agency_settings row)
    `ALTER TABLE agency_settings ADD COLUMN IF NOT EXISTS legal_name TEXT`,
    `ALTER TABLE agency_settings ADD COLUMN IF NOT EXISTS company_city TEXT`,
    `ALTER TABLE agency_settings ADD COLUMN IF NOT EXISTS company_state TEXT`,
    `ALTER TABLE agency_settings ADD COLUMN IF NOT EXISTS company_state_code TEXT`,
    `ALTER TABLE agency_settings ADD COLUMN IF NOT EXISTS company_pincode TEXT`,
    `ALTER TABLE agency_settings ADD COLUMN IF NOT EXISTS bank_name TEXT`,
    `ALTER TABLE agency_settings ADD COLUMN IF NOT EXISTS bank_account_name TEXT`,
    `ALTER TABLE agency_settings ADD COLUMN IF NOT EXISTS bank_account_number TEXT`,
    `ALTER TABLE agency_settings ADD COLUMN IF NOT EXISTS bank_ifsc TEXT`,
    `ALTER TABLE agency_settings ADD COLUMN IF NOT EXISTS upi_id TEXT`,
  ];
  for (const stmt of statements) await run(stmt);

  // 3. Backfills
  try {
    for (const [table, dateColumn] of [["invoices", "invoice_date"], ["quotations", "quotation_date"], ["purchase_orders", "order_date"]] as const) {
      const n = await backfillFinancialYear(table, dateColumn);
      if (n > 0) logger.info({ table, rows: n }, "Finance bootstrap: backfilled financial_year");
    }
  } catch (err) {
    logger.warn({ err }, "Finance bootstrap: financial_year backfill failed");
  }
  // Invoices made by the old retainer generator have item rows but no JSON line_items: copy them over.
  await run(`UPDATE invoices i SET line_items = (
      SELECT json_agg(json_build_object('description', it.description, 'hsnSac', it.hsn_sac, 'qty', it.qty, 'unitPrice', it.unit_price, 'taxPercent', it.tax_percent) ORDER BY it.created_at, it.id)
      FROM invoice_items it WHERE it.invoice_id = i.id AND it.deleted_at IS NULL)
    WHERE i.line_items IS NULL AND EXISTS (SELECT 1 FROM invoice_items it WHERE it.invoice_id = i.id AND it.deleted_at IS NULL)`);
  await run(`UPDATE invoices SET discount_amount = discount, discount_type = 'FIXED' WHERE COALESCE(discount_amount, 0) = 0 AND COALESCE(discount, 0) > 0`);
  await run(`UPDATE quotations SET discount_amount = CASE WHEN discount_type = 'PERCENT' THEN round((COALESCE(subtotal,0) * discount / 100)::numeric, 2) ELSE discount END WHERE COALESCE(discount_amount, 0) = 0 AND COALESCE(discount, 0) > 0`);
  await run(`UPDATE invoices i SET paid_at = COALESCE((SELECT max(p.payment_date) FROM payments p WHERE p.invoice_id = i.id AND p.deleted_at IS NULL), i.updated_at) WHERE i.status = 'PAID' AND i.paid_at IS NULL`);

  // 4. Document numbers: unique per financial year
  const uniques: Array<[string, "invoices" | "quotations" | "purchase_orders", string]> = [
    ["invoices_fy_number_unique", "invoices", "invoices"],
    ["quotations_fy_number_unique", "quotations", "quotations"],
    ["purchase_orders_fy_number_unique", "purchase_orders", "purchase_orders"],
  ];
  for (const [index, table] of uniques) {
    try {
      if (await indexExists(index)) continue;
      await dedupeNumbers(table);
      await db.execute(sql.raw(`CREATE UNIQUE INDEX IF NOT EXISTS ${index} ON ${table} (financial_year, number) WHERE number IS NOT NULL`));
    } catch (err) {
      logger.warn({ err, index }, "Finance bootstrap: could not create the unique number index (duplicates remain?)");
    }
  }
  await run(`CREATE UNIQUE INDEX IF NOT EXISTS invoices_client_retainer_period_unique ON invoices (client_id, retainer_period) WHERE retainer_period IS NOT NULL AND deleted_at IS NULL`);
  await run(`CREATE INDEX IF NOT EXISTS invoices_due_date_idx ON invoices (due_date)`);

  // 5. Foreign keys: finance rows and their parents are never removed by a cascade
  const fks: Array<[string, string, string, "RESTRICT" | "SET NULL" | "CASCADE"]> = [
    ["payments", "invoice_id", "invoices", "RESTRICT"],
    ["invoices", "client_id", "clients", "RESTRICT"],
    ["quotations", "client_id", "clients", "RESTRICT"],
    ["purchase_orders", "client_id", "clients", "RESTRICT"],
    ["purchase_orders", "vendor_id", "vendors", "RESTRICT"],
    ["client_lifecycle_events", "client_id", "clients", "RESTRICT"],
    ["employee_expenses", "user_id", "users", "RESTRICT"],
  ];
  for (const [table, column, ref, action] of fks) {
    try {
      if (await ensureForeignKeyAction(table, column, ref, action)) {
        logger.info({ table, column, action }, "Finance bootstrap: foreign key action updated");
      }
    } catch (err) {
      logger.warn({ err, table, column }, "Finance bootstrap: could not update a foreign key");
    }
  }

  logger.info("Bootstrap: finance schema verified (numeric money, document numbers, soft delete, foreign keys).");
}
