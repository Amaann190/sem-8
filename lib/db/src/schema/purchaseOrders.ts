import { pgTable, text, json, timestamp, index, uniqueIndex, check } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { clientsTable } from "./clients";
import { vendorsTable } from "./vendors";
import { money, rate, qty } from "./_money";

export const purchaseOrdersTable = pgTable("purchase_orders", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  number: text("number"),
  clientId: text("client_id").references(() => clientsTable.id, { onDelete: "restrict" }),
  vendorId: text("vendor_id").references(() => vendorsTable.id, { onDelete: "restrict" }),
  status: text("status").default("DRAFT"),
  orderDate: text("order_date"),
  /** Indian financial year of order_date (Apr-Mar). Numbers are unique per financial year. */
  financialYear: text("financial_year"),
  currency: text("currency").default("INR"),
  gstType: text("gst_type").default("CGST_SGST"),
  deliveryDate: text("delivery_date"),
  companyGstin: text("company_gstin"),
  vendorGstin: text("vendor_gstin"),
  billingAddress: text("billing_address"),
  shippingAddress: text("shipping_address"),
  // See invoices.ts for the meaning of each money column.
  subtotal: money("subtotal").default(0),
  taxAmount: money("tax_amount").default(0),
  cgstAmount: money("cgst_amount").default(0),
  sgstAmount: money("sgst_amount").default(0),
  igstAmount: money("igst_amount").default(0),
  discount: money("discount").default(0),
  discountType: text("discount_type").default("AMOUNT"),
  discountAmount: money("discount_amount").default(0),
  total: money("total").default(0),
  receiptNumber: text("receipt_number"),
  receiptUrl: text("receipt_url"),
  receiptDate: text("receipt_date"),
  // ITC is claimed only when the PO is RECEIVED and explicitly marked eligible; the default is NOT eligible.
  itcEligible: text("itc_eligible").default("false"),
  paymentMode: text("payment_mode"),
  vendorNameSnapshot: text("vendor_name_snapshot"),
  notes: text("notes"),
  termsAndConditions: text("terms_and_conditions"),
  
  // Legacy line items JSON for compatibility
  lineItems: json("line_items").$type<Array<{ description: string; hsnSac?: string; qty: number; unitPrice: number; taxPercent: number }>>(),

  // Audit fields
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  createdBy: text("created_by"),
  updatedBy: text("updated_by"),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
  deletedBy: text("deleted_by"),
}, (table) => [
  index("purchase_orders_client_id_idx").on(table.clientId),
  index("purchase_orders_vendor_id_idx").on(table.vendorId),
  index("purchase_orders_status_idx").on(table.status),
  uniqueIndex("purchase_orders_fy_number_unique").on(table.financialYear, table.number).where(sql`${table.number} IS NOT NULL`),
  // D-16: the stored total always equals subtotal - discounts + tax, and money is never negative.
  check("purchase_orders_total_matches_parts", sql`${table.total} = ${table.subtotal} - ${table.discountAmount} + ${table.taxAmount}`),
  check("purchase_orders_itc_eligible_bool", sql`${table.itcEligible} IS NULL OR ${table.itcEligible} IN ('true', 'false')`),
  check("purchase_orders_money_non_negative", sql`${table.subtotal} >= 0 AND ${table.taxAmount} >= 0 AND ${table.cgstAmount} >= 0 AND ${table.sgstAmount} >= 0 AND ${table.igstAmount} >= 0 AND ${table.discount} >= 0 AND ${table.discountAmount} >= 0 AND ${table.total} >= 0`),
]);

export const purchaseOrderItemsTable = pgTable("purchase_order_items", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  purchaseOrderId: text("purchase_order_id").notNull().references(() => purchaseOrdersTable.id, { onDelete: "cascade" }),
  description: text("description").notNull(),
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
  index("purchase_order_items_po_id_idx").on(table.purchaseOrderId),
  check("purchase_order_items_non_negative", sql`${table.qty} >= 0 AND ${table.unitPrice} >= 0 AND (${table.taxPercent} IS NULL OR (${table.taxPercent} >= 0 AND ${table.taxPercent} <= 100)) AND (${table.discount} IS NULL OR ${table.discount} >= 0)`),
]);

export const insertPurchaseOrderSchema = createInsertSchema(purchaseOrdersTable).omit({ id: true, createdAt: true, updatedAt: true });
export const insertPurchaseOrderItemSchema = createInsertSchema(purchaseOrderItemsTable).omit({ id: true, createdAt: true, updatedAt: true });

export type InsertPurchaseOrder = z.infer<typeof insertPurchaseOrderSchema>;
export type PurchaseOrder = typeof purchaseOrdersTable.$inferSelect;
export type InsertPurchaseOrderItem = z.infer<typeof insertPurchaseOrderItemSchema>;
export type PurchaseOrderItem = typeof purchaseOrderItemsTable.$inferSelect;
