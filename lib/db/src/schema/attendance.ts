import { pgTable, text, boolean, integer, timestamp, uniqueIndex, index, check } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { usersTable } from "./users";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const attendanceTable = pgTable("attendance", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: text("user_id")
    .notNull()
    .references(() => usersTable.id, { onDelete: "cascade" }),
  checkInAt: timestamp("check_in_at", { withTimezone: true }),
  checkOutAt: timestamp("check_out_at", { withTimezone: true }),
  breakStartAt: timestamp("break_start_at", { withTimezone: true }),
  breakEndAt: timestamp("break_end_at", { withTimezone: true }),
  breakDurationMin: integer("break_duration_min").notNull().default(0),
  breakStatus: text("break_status").notNull().default("IDLE"),
  isLate: boolean("is_late").notNull().default(false),
  overtimeMin: integer("overtime_min").notNull().default(0),
  overtimeCheckInAt: timestamp("overtime_check_in_at", { withTimezone: true }),
  overtimeCheckOutAt: timestamp("overtime_check_out_at", { withTimezone: true }),
  // Overtime approval (Phase 4). overtimeMin is the claimed/derived amount; only APPROVED overtime is paid.
  // NULL = no overtime to review. PENDING | APPROVED | REJECTED.
  overtimeStatus: text("overtime_status"),
  overtimeApprovedMin: integer("overtime_approved_min"),
  overtimeApprovedBy: text("overtime_approved_by").references(() => usersTable.id, { onDelete: "set null" }),
  overtimeApprovedAt: timestamp("overtime_approved_at", { withTimezone: true }),
  overtimeReviewNote: text("overtime_review_note"),
  status: text("status").notNull().default("PRESENT"),
  workMode: text("work_mode").default("WFO"), // WFO | WFH | CLIENT_SHOOT
  locationNote: text("location_note"),
  date: text("date").notNull(),
}, (table) => [
  uniqueIndex("attendance_user_id_date_idx").on(table.userId, table.date),
  index("attendance_date_idx").on(table.date),
  index("attendance_overtime_status_idx").on(table.overtimeStatus),
  index("attendance_overtime_approved_by_idx").on(table.overtimeApprovedBy),
  check("attendance_date_format", sql`${table.date} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'`),
  check("attendance_overtime_status_check", sql`${table.overtimeStatus} IS NULL OR ${table.overtimeStatus} IN ('PENDING', 'APPROVED', 'REJECTED')`),
]);

export const insertAttendanceSchema = createInsertSchema(attendanceTable).omit({ id: true });
export type InsertAttendance = z.infer<typeof insertAttendanceSchema>;
export type Attendance = typeof attendanceTable.$inferSelect;
