import { pgTable, text, timestamp, index, check } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { invoicesTable } from "./invoices";
import { money } from "./_money";

export const paymentsTable = pgTable("payments", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  invoiceId: text("invoice_id").notNull().references(() => invoicesTable.id, { onDelete: "restrict" }),
  amount: money("amount").notNull(),
  tdsAmount: money("tds_amount").default(0),
  paymentDate: timestamp("payment_date", { withTimezone: true }).defaultNow().notNull(),
  paymentMethod: text("payment_method"), // e.g. "BANK_TRANSFER", "UPI", "CASH", "CARD"
  referenceNumber: text("reference_number"), // txn ID or check number
  status: text("status").notNull().default("SUCCESS"), // SUCCESS, PENDING, FAILED, REFUNDED
  notes: text("notes"),
  
  // Audit fields
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  createdBy: text("created_by"),
  updatedBy: text("updated_by"),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
  deletedBy: text("deleted_by"),
}, (table) => [
  index("payments_invoice_id_idx").on(table.invoiceId),
  index("payments_payment_date_idx").on(table.paymentDate),
  check("payments_amounts_non_negative", sql`${table.amount} >= 0 AND (${table.tdsAmount} IS NULL OR ${table.tdsAmount} >= 0)`),
]);

export const insertPaymentSchema = createInsertSchema(paymentsTable).omit({ id: true, createdAt: true, updatedAt: true });
export type InsertPayment = z.infer<typeof insertPaymentSchema>;
export type Payment = typeof paymentsTable.$inferSelect;
