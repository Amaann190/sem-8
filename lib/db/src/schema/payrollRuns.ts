import { pgTable, text, integer, numeric, jsonb, timestamp, uniqueIndex, index } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { check } from "drizzle-orm/pg-core";
import { usersTable } from "./users";

/**
 * Monthly payroll runs. One row per month (unique). A FINALIZED run owns a set of payslip snapshot
 * rows that never change when salaries, holidays, attendance or leave change later; only a root
 * "reopen" turns it back into DRAFT so it can be finalized again.
 */
export const payrollRunsTable = pgTable("payroll_runs", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  /** YYYY-MM */
  month: text("month").notNull(),
  /** DRAFT | FINALIZED */
  status: text("status").notNull().default("DRAFT"),
  workingDays: integer("working_days"),
  employeeCount: integer("employee_count").notNull().default(0),
  totalGross: numeric("total_gross", { precision: 14, scale: 2, mode: "number" }).notNull().default(0),
  totalNet: numeric("total_net", { precision: 14, scale: 2, mode: "number" }).notNull().default(0),
  finalizedBy: text("finalized_by").references(() => usersTable.id, { onDelete: "set null" }),
  finalizedAt: timestamp("finalized_at", { withTimezone: true }),
  reopenedBy: text("reopened_by").references(() => usersTable.id, { onDelete: "set null" }),
  reopenedAt: timestamp("reopened_at", { withTimezone: true }),
  reopenReason: text("reopen_reason"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  uniqueIndex("payroll_runs_month_unique_idx").on(table.month),
  check("payroll_runs_status_check", sql`${table.status} IN ('DRAFT', 'FINALIZED')`),
  index("payroll_runs_finalized_by_idx").on(table.finalizedBy),
  index("payroll_runs_reopened_by_idx").on(table.reopenedBy),
]);

/** Snapshot of every computed payroll field for one employee in one run. */
export const payslipsTable = pgTable("payslips", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  runId: text("run_id").notNull().references(() => payrollRunsTable.id, { onDelete: "cascade" }),
  month: text("month").notNull(),
  // RESTRICT: a financial record must not vanish with its user (users are soft-deleted anyway).
  userId: text("user_id").notNull().references(() => usersTable.id, { onDelete: "restrict" }),
  employeeName: text("employee_name").notNull(),
  employeeEmail: text("employee_email"),
  designation: text("designation"),

  monthlySalary: numeric("monthly_salary", { precision: 14, scale: 2, mode: "number" }).notNull().default(0),
  workingDays: integer("working_days").notNull().default(0),
  totalDaysInMonth: integer("total_days_in_month").notNull().default(0),
  presentDays: numeric("present_days", { precision: 6, scale: 2, mode: "number" }).notNull().default(0),
  halfDays: numeric("half_days", { precision: 6, scale: 2, mode: "number" }).notNull().default(0),
  paidLeaveDays: numeric("paid_leave_days", { precision: 6, scale: 2, mode: "number" }).notNull().default(0),
  unpaidLeaveDays: numeric("unpaid_leave_days", { precision: 6, scale: 2, mode: "number" }).notNull().default(0),
  absentDays: numeric("absent_days", { precision: 6, scale: 2, mode: "number" }).notNull().default(0),
  lopDays: numeric("lop_days", { precision: 6, scale: 2, mode: "number" }).notNull().default(0),
  perDayRate: numeric("per_day_rate", { precision: 14, scale: 2, mode: "number" }).notNull().default(0),
  hourlyRate: numeric("hourly_rate", { precision: 14, scale: 2, mode: "number" }).notNull().default(0),
  lopAmount: numeric("lop_amount", { precision: 14, scale: 2, mode: "number" }).notNull().default(0),
  overtimeHours: numeric("overtime_hours", { precision: 8, scale: 2, mode: "number" }).notNull().default(0),
  overtimePay: numeric("overtime_pay", { precision: 14, scale: 2, mode: "number" }).notNull().default(0),
  gross: numeric("gross", { precision: 14, scale: 2, mode: "number" }).notNull().default(0),
  net: numeric("net", { precision: 14, scale: 2, mode: "number" }).notNull().default(0),

  /** Date lists, rules applied (weekly working days, holidays, caps) and per-day overtime. */
  detail: jsonb("detail").$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  uniqueIndex("payslips_run_user_unique_idx").on(table.runId, table.userId),
  index("payslips_user_month_idx").on(table.userId, table.month),
]);

export type PayrollRun = typeof payrollRunsTable.$inferSelect;
export type Payslip = typeof payslipsTable.$inferSelect;
