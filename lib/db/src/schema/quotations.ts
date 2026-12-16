import { pgTable, text, json, timestamp, index, uniqueIndex, check } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { clientsTable } from "./clients";
import { invoicesTable } from "./invoices";
import { money, rate, qty } from "./_money";

export const quotationsTable = pgTable("quotations", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  number: text("number"),
  isProforma: text("is_proforma").default("false"),
  proformaNumber: text("proforma_number"),
  /** Set when the quotation was converted to an invoice / proforma: a second conversion is refused. */
  // Finance rows are never orphaned: the converted invoice cannot be hard-deleted while this points at it.
  convertedInvoiceId: text("converted_invoice_id").references(() => invoicesTable.id, { onDelete: "restrict" }),
  clientId: text("client_id").references(() => clientsTable.id, { onDelete: "restrict" }),
  status: text("status").default("DRAFT"),
  quotationDate: text("quotation_date"),
  /** Indian financial year of quotation_date (Apr-Mar). Numbers are unique per financial year. */
  financialYear: text("financial_year"),
  validUntil: text("valid_until"),
  dueDate: text("due_date"),
  currency: text("currency").default("INR"),
  companyName: text("company_name"),
  companyPhone: text("company_phone"),
  companyGstin: text("company_gstin"),
  companyAddress: text("company_address"),
  companyCity: text("company_city"),
  companyPostal: text("company_postal"),
  companyState: text("company_state"),
  companyEmail: text("company_email"),
  companyPan: text("company_pan"),
  logoUrl: text("logo_url"),
  clientName: text("client_name"),
  clientPhone: text("client_phone"),
  clientGstin: text("client_gstin"),
  clientAddress: text("client_address"),
  clientCity: text("client_city"),
  clientPostal: text("client_postal"),
  clientState: text("client_state"),
  clientEmail: text("client_email"),
  clientPan: text("client_pan"),
  billingAddress: text("billing_address"),
  shippingAddress: text("shipping_address"),
  // See invoices.ts for the meaning of each money column.
  subtotal: money("subtotal").default(0),
  taxAmount: money("tax_amount").default(0),
  cgstAmount: money("cgst_amount").default(0),
  sgstAmount: money("sgst_amount").default(0),
  igstAmount: money("igst_amount").default(0),
  gstType: text("gst_type").default("CGST_SGST"),
  discount: money("discount").default(0),
  discountType: text("discount_type").default("AMOUNT"),
  discountAmount: money("discount_amount").default(0),
  total: money("total").default(0),
  notes: text("notes"),
  termsAndConditions: text("terms_and_conditions"),
  signatureText: text("signature_text"),
  bankDetails: json("bank_details").$type<{ accountNumber?: string; ifsc?: string; bankName?: string; accountName?: string }>(),
  
  // Legacy line items JSON for compatibility
  lineItems: json("line_items").$type<Array<{
    itemName?: string;
    description?: string;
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
  index("quotations_client_id_idx").on(table.clientId),
  index("quotations_status_idx").on(table.status),
  index("quotations_number_idx").on(table.number),
  index("quotations_converted_invoice_id_idx").on(table.convertedInvoiceId),
  uniqueIndex("quotations_fy_number_unique").on(table.financialYear, table.number).where(sql`${table.number} IS NOT NULL`),
  // D-16: the stored total always equals subtotal - discounts + tax, and money is never negative.
  check("quotations_total_matches_parts", sql`${table.total} = ${table.subtotal} - ${table.discountAmount} + ${table.taxAmount}`),
  check("quotations_is_proforma_bool", sql`${table.isProforma} IS NULL OR ${table.isProforma} IN ('true', 'false')`),
  check("quotations_money_non_negative", sql`${table.subtotal} >= 0 AND ${table.taxAmount} >= 0 AND ${table.cgstAmount} >= 0 AND ${table.sgstAmount} >= 0 AND ${table.igstAmount} >= 0 AND ${table.discount} >= 0 AND ${table.discountAmount} >= 0 AND ${table.total} >= 0`),
]);

export const quotationItemsTable = pgTable("quotation_items", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  quotationId: text("quotation_id").notNull().references(() => quotationsTable.id, { onDelete: "cascade" }),
  itemName: text("item_name"),
  description: text("description"),
  hsnSac: text("hsn_sac"),
  qty: qty("qty").notNull(),
  unitPrice: money("unit_price").notNull(),
  taxPercent: rate("tax_percent").default(18),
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
  index("quotation_items_quotation_id_idx").on(table.quotationId),
  check("quotation_items_non_negative", sql`${table.qty} >= 0 AND ${table.unitPrice} >= 0 AND (${table.taxPercent} IS NULL OR (${table.taxPercent} >= 0 AND ${table.taxPercent} <= 100)) AND (${table.discount} IS NULL OR ${table.discount} >= 0)`),
]);

export const insertQuotationSchema = createInsertSchema(quotationsTable).omit({ id: true, createdAt: true, updatedAt: true });
export const insertQuotationItemSchema = createInsertSchema(quotationItemsTable).omit({ id: true, createdAt: true, updatedAt: true });

export type InsertQuotation = z.infer<typeof insertQuotationSchema>;
export type Quotation = typeof quotationsTable.$inferSelect;
export type InsertQuotationItem = z.infer<typeof insertQuotationItemSchema>;
export type QuotationItem = typeof quotationItemsTable.$inferSelect;
