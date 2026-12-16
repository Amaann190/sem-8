import { pgTable, text, timestamp, numeric, index, uniqueIndex } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { usersTable } from "./users";

export const employeesTable = pgTable("employees", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: text("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  employeeCode: text("employee_code").unique(),
  designation: text("designation"),
  joiningDate: timestamp("joining_date", { withTimezone: true }),
  /** @deprecated Never written by the app. Payroll reads users.monthly_salary; the API serves this field from there. */
  salary: numeric("salary", { precision: 14, scale: 2, mode: "number" }),
  managerId: text("manager_id").references(() => usersTable.id, { onDelete: "set null" }),
  emergencyContact: text("emergency_contact"),
  
  // Audit fields
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  createdBy: text("created_by"),
  updatedBy: text("updated_by"),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
}, (table) => [
  uniqueIndex("employees_user_id_unique_idx").on(table.userId),
  index("employees_manager_id_idx").on(table.managerId),
]);

export const insertEmployeeSchema = createInsertSchema(employeesTable).omit({ id: true, createdAt: true, updatedAt: true });
export type InsertEmployee = z.infer<typeof insertEmployeeSchema>;
export type Employee = typeof employeesTable.$inferSelect;
