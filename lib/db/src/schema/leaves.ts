import { pgTable, text, timestamp, pgEnum, index, integer, check } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { usersTable } from "./users";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const leaveTypeEnum = pgEnum("leave_type", [
  "CASUAL",
  "SICK",
  "EARNED",
  "UNPAID",
]);

export const leaveStatusEnum = pgEnum("leave_status", [
  "PENDING",
  "APPROVED",
  "REJECTED",
  "CANCELLED",
]);

export const leaveRequestsTable = pgTable("leave_requests", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: text("user_id")
    .notNull()
    .references(() => usersTable.id, { onDelete: "cascade" }),
  type: leaveTypeEnum("type").notNull(),
  startDate: text("start_date").notNull(),
  endDate: text("end_date").notNull(),
  reason: text("reason"),
  status: leaveStatusEnum("status").notNull().default("PENDING"),
  reviewedBy: text("reviewed_by").references(() => usersTable.id, {
    onDelete: "set null",
  }),
  rejectReason: text("reject_reason"),
  reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
  /** Leave days that still count (null until approved): goes down when days are cancelled, cut off or worked. */
  daysCharged: integer("days_charged"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
}, (table) => [
  index("leave_requests_user_id_idx").on(table.userId),
  index("leave_requests_status_idx").on(table.status),
  index("leave_requests_reviewed_by_idx").on(table.reviewedBy),
  index("leave_requests_start_date_idx").on(table.startDate),
  // D-22: dates stay text (raw SQL elsewhere compares them as strings) but must look like YYYY-MM-DD.
  check("leave_requests_dates_format", sql`${table.startDate} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND ${table.endDate} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'`),
]);

export const insertLeaveRequestSchema = createInsertSchema(leaveRequestsTable).omit({ id: true, createdAt: true });
export type InsertLeaveRequest = z.infer<typeof insertLeaveRequestSchema>;
export type LeaveRequest = typeof leaveRequestsTable.$inferSelect;
