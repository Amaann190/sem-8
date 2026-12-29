import { pgTable, text, timestamp, jsonb, index, uniqueIndex, check } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { usersTable } from "./users";

/** The parts of an attendance day a correction can change, as they were before and after it. */
export interface AttendanceDayValues {
  status: string;
  checkInAt: string | null;
  checkOutAt: string | null;
  isLate: boolean;
  overtimeMin: number;
  overtimeStatus: string | null;
}

/**
 * Every correction of an attendance day: asked for by the employee and decided by someone with attendance.manage, or
 * made directly by such a manager (then stored as APPROVED, requested and decided by the same person). A pending request
 * its owner takes back becomes WITHDRAWN: `decidedAt` is then the time of that, and `decidedBy` stays empty.
 */
export const attendanceCorrectionsTable = pgTable("attendance_corrections", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  /** Whose day it is. */
  userId: text("user_id")
    .notNull()
    .references(() => usersTable.id, { onDelete: "cascade" }),
  date: text("date").notNull(),
  // What is asked for. An empty field means "leave as it is" (the status then follows from the check-in time).
  requestedCheckInAt: timestamp("requested_check_in_at", { withTimezone: true }),
  requestedCheckOutAt: timestamp("requested_check_out_at", { withTimezone: true }),
  requestedStatus: text("requested_status"),
  reason: text("reason").notNull(),
  requestedBy: text("requested_by").references(() => usersTable.id, { onDelete: "set null" }),
  status: text("status").notNull().default("PENDING"),
  decidedBy: text("decided_by").references(() => usersTable.id, { onDelete: "set null" }),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  decisionNote: text("decision_note"),
  /** Set when the correction is applied. `before` stays null when the day had no attendance row. */
  before: jsonb("before").$type<AttendanceDayValues>(),
  after: jsonb("after").$type<AttendanceDayValues>(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  index("attendance_corrections_user_id_date_idx").on(table.userId, table.date),
  index("attendance_corrections_status_idx").on(table.status),
  index("attendance_corrections_requested_by_idx").on(table.requestedBy),
  index("attendance_corrections_decided_by_idx").on(table.decidedBy),
  // One open request per day.
  uniqueIndex("attendance_corrections_one_pending_idx").on(table.userId, table.date).where(sql`${table.status} = 'PENDING'`),
  check("attendance_corrections_date_format", sql`${table.date} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'`),
  check("attendance_corrections_status_check", sql`${table.status} IN ('PENDING', 'APPROVED', 'REJECTED', 'WITHDRAWN')`),
  check("attendance_corrections_requested_status_check", sql`${table.requestedStatus} IS NULL OR ${table.requestedStatus} IN ('PRESENT', 'HALF_DAY', 'ABSENT')`),
]);

export type AttendanceCorrection = typeof attendanceCorrectionsTable.$inferSelect;
