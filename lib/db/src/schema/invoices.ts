import { pgTable, text, real, json, timestamp, index, uniqueIndex, check } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { clientsTable } from "./clients";
import { money, rate, qty } from "./_money";

export const invoicesTable = pgTable("invoices", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  number: text("number"),
  invoiceType: text("invoice_type").default("TAX_INVOICE"),
  originalProformaNumber: text("original_proforma_number"),
  proformaConvertedAt: timestamp("proforma_converted_at", { withTimezone: true }),
  // Finance rows are never orphaned by a client delete (clients are soft-deleted; hard delete is blocked).
  clientId: text("client_id").references(() => clientsTable.id, { onDelete: "restrict" }),
  status: text("status").default("DRAFT"),
  paymentStatus: text("payment_status").default("PENDING"),
  delayedDays: real("delayed_days").default(0),
  paymentNotes: text("payment_notes"),
  invoiceDate: text("invoice_date"),
  dueDate: text("due_date"),
  /** Indian financial year of invoice_date (Apr-Mar), e.g. "2026-27". Numbers are unique per financial year. */
  financialYear: text("financial_year"),
  /** "YYYY-MM" for invoices made by generate-retainers: one per client and period. */
  retainerPeriod: text("retainer_period"),
  /** Place of supply (state) used for the CGST/SGST vs IGST decision. */
  placeOfSupply: text("place_of_supply"),

  // Business details
  logoUrl: text("logo_url"),
  businessName: text("business_name"),
  businessPhone: text("business_phone"),
  businessEmail: text("business_email"),
  businessPan: text("business_pan"),
  companyGstin: text("company_gstin"),
  businessAddress: text("business_address"),
  businessCity: text("business_city"),
  businessPostalCode: text("business_postal_code"),
  businessState: text("business_state"),

  // Client details
  clientGstin: text("client_gstin"),
  clientPhone: text("client_phone"),
  clientEmail: text("client_email"),
  clientPan: text("client_pan"),
  billingAddress: text("billing_address"),
  clientCity: text("client_city"),
  clientPostalCode: text("client_postal_code"),
  clientState: text("client_state"),
  shippingAddress: text("shipping_address"),

  // Tax & currency
  currency: text("currency").default("INR"),
  gstType: text("gst_type").default("CGST_SGST"),

  // Financials
  // subtotal = sum of qty*rate; discount/discountType = the invoice-level discount as entered (raw value + type);
  // discountAmount = every discount in currency (line discounts + invoice discount); total = subtotal - discountAmount + tax.
  subtotal: money("subtotal").default(0),
  taxAmount: money("tax_amount").default(0),
  cgstAmount: money("cgst_amount").default(0),
  sgstAmount: money("sgst_amount").default(0),
  igstAmount: money("igst_amount").default(0),
  discount: money("discount").default(0),
  discountType: text("discount_type").default("FIXED"),
  discountAmount: money("discount_amount").default(0),
  total: money("total").default(0),
  paidAt: timestamp("paid_at", { withTimezone: true }),

  // Cancellation (issued invoices are cancelled, never deleted)
  cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
  cancelReason: text("cancel_reason"),
  cancelledBy: text("cancelled_by"),

  // Footer
  notes: text("notes"),
  termsAndConditions: text("terms_and_conditions"),
  signatureUrl: text("signature_url"),
  bankDetails: json("bank_details").$type<{ accountNumber?: string; ifsc?: string; bankName?: string; accountName?: string }>(),

  // Legacy line items JSON for compatibility
  lineItems: json("line_items").$type<Array<{
    description: string;
    hsnSac?: string;
    qty: number;
    unitPrice: number;
    taxPercent: number;
  }>>(),

  // Audit fields
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  createdBy: text("created_by"),
  updatedBy: text("updated_by"),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
  deletedBy: text("deleted_by"),
}, (table) => [
  index("invoices_client_id_idx").on(table.clientId),
  index("invoices_status_idx").on(table.status),
  index("invoices_number_idx").on(table.number),
  index("invoices_due_date_idx").on(table.dueDate),
  index("invoices_invoice_date_idx").on(table.invoiceDate),
  index("invoices_payment_status_idx").on(table.paymentStatus),
  // One number per financial year. Soft-deleted rows keep their number, so a number is never reused.
  uniqueIndex("invoices_fy_number_unique").on(table.financialYear, table.number).where(sql`${table.number} IS NOT NULL`),
  // Idempotent monthly retainer generation: one retainer invoice per client and period.
  uniqueIndex("invoices_client_retainer_period_unique")
    .on(table.clientId, table.retainerPeriod)
    .where(sql`${table.retainerPeriod} IS NOT NULL AND ${table.deletedAt} IS NULL`),
  // D-16: the stored total always equals subtotal - discounts + tax, and money is never negative.
  check("invoices_total_matches_parts", sql`${table.total} = ${table.subtotal} - ${table.discountAmount} + ${table.taxAmount}`),
  check("invoices_money_non_negative", sql`${table.subtotal} >= 0 AND ${table.taxAmount} >= 0 AND ${table.cgstAmount} >= 0 AND ${table.sgstAmount} >= 0 AND ${table.igstAmount} >= 0 AND ${table.discount} >= 0 AND ${table.discountAmount} >= 0 AND ${table.total} >= 0`),
]);

export const invoiceItemsTable = pgTable("invoice_items", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  invoiceId: text("invoice_id").notNull().references(() => invoicesTable.id, { onDelete: "cascade" }),
  description: text("description").notNull(),
  hsnSac: text("hsn_sac"),
  qty: qty("qty").notNull(),
  unitPrice: money("unit_price").notNull(),
  taxPercent: rate("tax_percent").default(18),
  // Server-computed per line (lib/money.ts): discount applied before tax.
  discount: money("discount").default(0),
  discountType: text("discount_type").default("AMOUNT"),
  taxableAmount: money("taxable_amount").default(0),
  taxAmount: money("tax_amount").default(0),
  
  // Audit fields
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  createdBy: text("created_by"),
  updatedBy: text("updated_by"),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
}, (table) => [
  index("invoice_items_invoice_id_idx").on(table.invoiceId),
  check("invoice_items_non_negative", sql`${table.qty} >= 0 AND ${table.unitPrice} >= 0 AND (${table.taxPercent} IS NULL OR (${table.taxPercent} >= 0 AND ${table.taxPercent} <= 100)) AND (${table.discount} IS NULL OR ${table.discount} >= 0)`),
]);

export const insertInvoiceSchema = createInsertSchema(invoicesTable).omit({ id: true, createdAt: true, updatedAt: true });
export const insertInvoiceItemSchema = createInsertSchema(invoiceItemsTable).omit({ id: true, createdAt: true, updatedAt: true });

export type InsertInvoice = z.infer<typeof insertInvoiceSchema>;
export type Invoice = typeof invoicesTable.$inferSelect;
export type InsertInvoiceItem = z.infer<typeof insertInvoiceItemSchema>;
export type InvoiceItem = typeof invoiceItemsTable.$inferSelect;
