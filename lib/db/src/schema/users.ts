import { pgTable, text, boolean, timestamp, jsonb, real, integer, numeric, index, uniqueIndex, type AnyPgColumn } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export interface RefreshSessionRecord {
  /** Session (token family) id: constant across rotations. */
  sid: string;
  /** The current refresh token id. */
  jti: string;
  /** The previous refresh token id, accepted for a short grace window after rotation. */
  prevJti?: string | null;
  /** When the current jti was issued (ms since epoch). */
  rotatedAt: number;
  /** Absolute expiry of the session (seconds since epoch). */
  exp: number;
}

export const usersTable = pgTable("users", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  password: text("password_hash"),
  role: text("role").notNull().default("MANAGER"),
  systemRole: text("system_role").notNull().default("ACCOUNT_MANAGER"),
  department: text("department"),
  isActive: boolean("is_active").default(true),
  allowedModules: jsonb("allowed_modules").$type<string[]>().default([]),
  isDelegatedAdmin: boolean("is_delegated_admin").default(false),
  portalMode: text("portal_mode").default("MODE_1"),
  viewAllClients: boolean("view_all_clients").default(false),
  // --- Payroll block (Phase 4). Money is numeric(14,2); `mode: "number"` keeps the TS type a JS number. ---
  hourlyCostRate: numeric("hourly_cost_rate", { precision: 14, scale: 2, mode: "number" }).default(500),
  /** THE salary source for payroll (employees.salary is deprecated and unused). */
  monthlySalary: numeric("monthly_salary", { precision: 14, scale: 2, mode: "number" }).default(0),
  // --- end payroll block ---
  bankAccountNo: text("bank_account_no"),
  bankIfsc: text("bank_ifsc"),
  panNumber: text("pan_number"),
  designation: text("designation"),
  tokenVersion: integer("token_version").notNull().default(1),
  // Active refresh-token sessions: [{ sid, jti, prevJti, rotatedAt, exp }]. Used for rotation and reuse detection.
  refreshSessions: jsonb("refresh_sessions").$type<RefreshSessionRecord[]>().default([]),
  // Set at startup when the account still uses a well-known default password.
  mustChangePassword: boolean("must_change_password").notNull().default(false),
  managerId: text("manager_id").references((): AnyPgColumn => usersTable.id, { onDelete: "set null" }),
  capacityHoursPerWeek: real("capacity_hours_per_week").default(40),
  
  // Audit fields
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  createdBy: text("created_by"),
  updatedBy: text("updated_by"),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
}, (table) => [
  // Login looks users up by lower(email); two accounts differing only by case would make that ambiguous.
  uniqueIndex("users_email_lower_unique").on(sql`lower(${table.email})`),
  index("users_manager_id_idx").on(table.managerId),
  index("users_role_idx").on(table.role),
  index("users_is_active_idx").on(table.isActive),
]);

export const insertUserSchema = createInsertSchema(usersTable).omit({ id: true, createdAt: true, updatedAt: true });
export type InsertUser = z.infer<typeof insertUserSchema>;
export type User = typeof usersTable.$inferSelect;
