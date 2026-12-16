import { pgTable, text, timestamp, index } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { invoicesTable } from "./invoices";
import { money } from "./_money";

export const paymentsTable = pgTable("payments", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  invoiceId: text("invoice_id").notNull().references(() => invoicesTable.id, { onDelete: "restrict" }),
  amount: money("amount").notNull(),
  tdsAmount: money("tds_amount").default(0),
  paymentDate: timestamp("payment_date").defaultNow().notNull(),
  paymentMethod: text("payment_method"), // e.g. "BANK_TRANSFER", "UPI", "CASH", "CARD"
  referenceNumber: text("reference_number"), // txn ID or check number
  status: text("status").notNull().default("SUCCESS"), // SUCCESS, PENDING, FAILED, REFUNDED
  notes: text("notes"),
  
  // Audit fields
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
  createdBy: text("created_by"),
  updatedBy: text("updated_by"),
  deletedAt: timestamp("deleted_at"),
  deletedBy: text("deleted_by"),
}, (table) => [
  index("payments_invoice_id_idx").on(table.invoiceId),
]);

export const insertPaymentSchema = createInsertSchema(paymentsTable).omit({ id: true, createdAt: true, updatedAt: true });
export type InsertPayment = z.infer<typeof insertPaymentSchema>;
export type Payment = typeof paymentsTable.$inferSelect;
