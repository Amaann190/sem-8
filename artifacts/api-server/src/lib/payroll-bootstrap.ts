import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { logger } from "./logger";

/**
 * Idempotent in-place migrations for the payroll / attendance / leave area (Phase 4).
 * Called from bootstrapDatabase(). Every statement is safe to run on every boot; a failing
 * statement is logged and skipped (same policy as the rest of bootstrap).
 *
 * Migration notes
 *  - real -> numeric(14,2): the cast goes through the column's shortest decimal text (col::text::numeric), the number
 *    users saw. A direct real::numeric cast keeps only 6 significant digits (1234567.5 would become 1234570) and a
 *    double precision hop would expose float4 noise (1234567.9 -> 1234567.875).
 *  - Salary single source: users.monthly_salary. employees.salary was never written by the app; where an
 *    employee has a salary but the user has none, it is copied once into users.monthly_salary.
 *    employees.salary stays in the table (deprecated, not dropped).
 *  - Legacy overtime (overtime_min > 0, no status, recorded before this migration) is marked APPROVED with the
 *    note "approved by migration" and no approver, so past months keep their overtime pay (owner decision
 *    2026-12-16). The migration time is stored in `app_migrations`, so it is deterministic and idempotent.
 *    Databases where the first version of this migration already ran (those rows are PENDING with no approver)
 *    are corrected the same way, once. Only overtime recorded after the marker needs a manager's approval.
 */

async function dataTypeOf(table: string, column: string): Promise<string | null> {
  const res = await db.execute(
    sql`SELECT data_type FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = ${table} AND column_name = ${column}`,
  );
  const row = (res.rows ?? [])[0] as { data_type?: string } | undefined;
  return row?.data_type ?? null;
}

/**
 * Converts a float column to numeric(precision, scale) in place when it is not numeric yet.
 * Returns true when it altered the column. Table and column names are developer constants.
 */
export async function convertColumnToNumeric(
  table: string,
  column: string,
  opts: { precision?: number; scale?: number; defaultValue?: number | null } = {},
): Promise<boolean> {
  const precision = opts.precision ?? 14;
  const scale = opts.scale ?? 2;
  if (!/^[a-z_][a-z0-9_]*$/.test(table) || !/^[a-z_][a-z0-9_]*$/.test(column)) {
    throw new Error("convertColumnToNumeric: invalid identifier");
  }
  const current = await dataTypeOf(table, column);
  if (current === null || current === "numeric") return false;
  await db.execute(
    sql.raw(
      `ALTER TABLE "${table}" ALTER COLUMN "${column}" TYPE numeric(${precision},${scale}) ` +
        `USING round("${column}"::text::numeric, ${scale})`,
    ),
  );
  if (opts.defaultValue !== undefined && opts.defaultValue !== null) {
    await db.execute(sql.raw(`ALTER TABLE "${table}" ALTER COLUMN "${column}" SET DEFAULT ${Number(opts.defaultValue)}`));
  }
  return true;
}

async function run(stmt: string): Promise<void> {
  try {
    await db.execute(sql.raw(stmt));
  } catch (err) {
    logger.warn({ err, stmt: stmt.slice(0, 160) }, "Payroll bootstrap statement warning");
  }
}

export async function ensurePayrollSchema(): Promise<void> {
  // 1. Money columns -> numeric(14,2)
  const conversions: Array<[string, string, number]> = [
    ["users", "monthly_salary", 0],
    ["users", "hourly_cost_rate", 500],
    ["employees", "salary", NaN],
  ];
  for (const [table, column, def] of conversions) {
    try {
      const changed = await convertColumnToNumeric(table, column, { defaultValue: Number.isNaN(def) ? null : def });
      if (changed) logger.info({ table, column }, "Payroll bootstrap: converted column to numeric(14,2)");
    } catch (err) {
      logger.warn({ err, table, column }, "Payroll bootstrap: numeric conversion failed (column left unchanged)");
    }
  }

  // 2. New columns on existing tables
  const statements = [
    `ALTER TABLE attendance ADD COLUMN IF NOT EXISTS overtime_status TEXT`,
    `ALTER TABLE attendance ADD COLUMN IF NOT EXISTS overtime_approved_min INTEGER`,
    `ALTER TABLE attendance ADD COLUMN IF NOT EXISTS overtime_approved_by TEXT REFERENCES users(id) ON DELETE SET NULL`,
    `ALTER TABLE attendance ADD COLUMN IF NOT EXISTS overtime_approved_at TIMESTAMP`,
    `ALTER TABLE attendance ADD COLUMN IF NOT EXISTS overtime_review_note TEXT`,
    `ALTER TABLE leave_requests ADD COLUMN IF NOT EXISTS reject_reason TEXT`,
    `ALTER TABLE leave_requests ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMP`,
    `ALTER TABLE leave_requests ADD COLUMN IF NOT EXISTS days_charged INTEGER`,

    // 3. Payroll runs and payslip snapshots
    `CREATE TABLE IF NOT EXISTS payroll_runs (
      id TEXT PRIMARY KEY,
      month TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'DRAFT',
      working_days INTEGER,
      employee_count INTEGER NOT NULL DEFAULT 0,
      total_gross NUMERIC(14,2) NOT NULL DEFAULT 0,
      total_net NUMERIC(14,2) NOT NULL DEFAULT 0,
      finalized_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      finalized_at TIMESTAMP,
      reopened_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      reopened_at TIMESTAMP,
      reopen_reason TEXT,
      created_at TIMESTAMP NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMP NOT NULL DEFAULT NOW()
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS payroll_runs_month_unique_idx ON payroll_runs(month)`,
    `CREATE TABLE IF NOT EXISTS payslips (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL REFERENCES payroll_runs(id) ON DELETE CASCADE,
      month TEXT NOT NULL,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      employee_name TEXT NOT NULL,
      employee_email TEXT,
      designation TEXT,
      monthly_salary NUMERIC(14,2) NOT NULL DEFAULT 0,
      working_days INTEGER NOT NULL DEFAULT 0,
      total_days_in_month INTEGER NOT NULL DEFAULT 0,
      present_days NUMERIC(6,2) NOT NULL DEFAULT 0,
      half_days NUMERIC(6,2) NOT NULL DEFAULT 0,
      paid_leave_days NUMERIC(6,2) NOT NULL DEFAULT 0,
      unpaid_leave_days NUMERIC(6,2) NOT NULL DEFAULT 0,
      absent_days NUMERIC(6,2) NOT NULL DEFAULT 0,
      lop_days NUMERIC(6,2) NOT NULL DEFAULT 0,
      per_day_rate NUMERIC(14,2) NOT NULL DEFAULT 0,
      hourly_rate NUMERIC(14,2) NOT NULL DEFAULT 0,
      lop_amount NUMERIC(14,2) NOT NULL DEFAULT 0,
      overtime_hours NUMERIC(8,2) NOT NULL DEFAULT 0,
      overtime_pay NUMERIC(14,2) NOT NULL DEFAULT 0,
      gross NUMERIC(14,2) NOT NULL DEFAULT 0,
      net NUMERIC(14,2) NOT NULL DEFAULT 0,
      detail JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMP NOT NULL DEFAULT NOW()
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS payslips_run_user_unique_idx ON payslips(run_id, user_id)`,
    `CREATE INDEX IF NOT EXISTS payslips_user_month_idx ON payslips(user_id, month)`,

    // 4. Indexes
    `CREATE INDEX IF NOT EXISTS attendance_date_idx ON attendance(date)`,
    `CREATE INDEX IF NOT EXISTS attendance_overtime_status_idx ON attendance(overtime_status)`,
    `CREATE UNIQUE INDEX IF NOT EXISTS holidays_date_unique_idx ON holidays(date)`,
    `CREATE UNIQUE INDEX IF NOT EXISTS employees_user_id_unique_idx ON employees(user_id)`,
    `CREATE UNIQUE INDEX IF NOT EXISTS time_entries_one_active_per_user_idx ON time_entries(user_id) WHERE ended_at IS NULL AND deleted_at IS NULL`,

    // 5. Data: one salary source. (Legacy overtime is handled by migrateLegacyOvertime below.)
    `UPDATE users u SET monthly_salary = e.salary
       FROM employees e
      WHERE e.user_id = u.id AND COALESCE(u.monthly_salary, 0) = 0 AND COALESCE(e.salary, 0) > 0`,
  ];
  for (const stmt of statements) await run(stmt);
  try {
    const out = await migrateLegacyOvertime();
    if (out.approvedByMigration > 0 || out.markedPending > 0) {
      logger.info(out, "Payroll bootstrap: legacy overtime migrated");
    }
  } catch (err) {
    logger.warn({ err }, "Payroll bootstrap: legacy overtime migration failed (will retry on next boot)");
  }
  logger.info("Bootstrap: payroll / attendance / leave schema verified.");
}

export const LEGACY_OVERTIME_MIGRATION = "phase4_legacy_overtime_approved";
export const MIGRATION_APPROVAL_NOTE = "approved by migration";

/** The moment an overtime row was recorded, as a SQL expression (falls back to the row's date). */
const OVERTIME_RECORDED_AT = sql.raw(
  `COALESCE(overtime_check_out_at, overtime_check_in_at, check_out_at, check_in_at, ` +
    `CASE WHEN date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN date::timestamp END)`,
);

/**
 * Legacy overtime (owner decision 2026-12-16): overtime recorded before the Phase 4 migration is APPROVED
 * "by migration" (no approver, note "approved by migration"), so past months keep their overtime pay. Only
 * overtime recorded after the migration needs a manager's approval.
 *
 * The migration time is stored once in `app_migrations`; everything is decided against that marker, in one
 * transaction, so running it again changes nothing.
 *  - rows with overtime and no status, recorded before the marker      -> APPROVED by migration
 *  - first run only: rows an earlier version of this migration made PENDING (no approver, never reviewed,
 *    recorded before the marker)                                       -> APPROVED by migration
 *  - rows with overtime and no status, recorded after the marker       -> PENDING (needs a manager)
 */
export async function migrateLegacyOvertime(
  opts: { now?: Date } = {},
): Promise<{ marker: string; firstRun: boolean; approvedByMigration: number; markedPending: number }> {
  const now = opts.now ?? new Date();
  return db.transaction(async (tx) => {
    await tx.execute(sql`CREATE TABLE IF NOT EXISTS app_migrations (
      name TEXT PRIMARY KEY,
      applied_at TIMESTAMP NOT NULL DEFAULT NOW()
    )`);
    // Serialize concurrent boots on the marker row.
    const inserted = await tx.execute(
      // ISO text with Z read as a plain timestamp = UTC wall time, the same way Drizzle writes the other timestamps.
      sql`INSERT INTO app_migrations (name, applied_at) VALUES (${LEGACY_OVERTIME_MIGRATION}, ${now.toISOString()}::timestamp)
          ON CONFLICT (name) DO NOTHING RETURNING applied_at`,
    );
    const firstRun = (inserted.rows ?? []).length > 0;
    // Compared inside SQL (no round trip through a JS Date, so no time zone conversion).
    const marker = sql`(SELECT applied_at FROM app_migrations WHERE name = ${LEGACY_OVERTIME_MIGRATION})`;
    const markerText = await tx.execute(sql`SELECT applied_at::text AS t FROM app_migrations WHERE name = ${LEGACY_OVERTIME_MIGRATION}`);

    const approve = async (extraWhere: ReturnType<typeof sql>) => {
      const res = await tx.execute(sql`
        UPDATE attendance
           SET overtime_status = 'APPROVED',
               overtime_approved_min = overtime_min,
               overtime_approved_by = NULL,
               overtime_approved_at = ${marker},
               overtime_review_note = ${MIGRATION_APPROVAL_NOTE}
         WHERE overtime_min > 0 AND ${extraWhere} AND ${OVERTIME_RECORDED_AT} < ${marker}
         RETURNING id`);
      return (res.rows ?? []).length;
    };

    let approvedByMigration = await approve(sql`overtime_status IS NULL`);
    if (firstRun) {
      approvedByMigration += await approve(
        sql`overtime_status = 'PENDING' AND overtime_approved_by IS NULL AND overtime_approved_at IS NULL`,
      );
    }
    const pending = await tx.execute(
      sql`UPDATE attendance SET overtime_status = 'PENDING' WHERE overtime_min > 0 AND overtime_status IS NULL RETURNING id`,
    );
    return { marker: String((markerText.rows[0] as { t: string }).t), firstRun, approvedByMigration, markedPending: (pending.rows ?? []).length };
  });
}
