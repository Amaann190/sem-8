import { pgTable, text, timestamp, jsonb, index, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { clientsTable } from "./clients";
import { money, qty } from "./_money";

export const proposalsTable = pgTable("proposals", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  title: text("title"),
  clientId: text("client_id").references(() => clientsTable.id, { onDelete: "set null" }),
  status: text("status").default("DRAFT"),
  template: text("template"),
  value: money("value"),
  validUntil: text("valid_until"),
  scope: text("scope"),
  deliverables: text("deliverables"),
  timeline: text("timeline"),
  notes: text("notes"),
  shareToken: text("share_token"),
  pricingTiers: jsonb("pricing_tiers").$type<{ id: string; name: string; price: number; description: string; features: string[]; isPopular?: boolean }[]>().default([]),
  optionalAddOns: jsonb("optional_add_ons").$type<{ id: string; name: string; price: number; description: string }[]>().default([]),
  selectedTierId: text("selected_tier_id"),
  selectedAddOnIds: jsonb("selected_add_on_ids").$type<string[]>().default([]),
  signatureName: text("signature_name"),
  signedAt: timestamp("signed_at", { withTimezone: true }),

  // Audit fields
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  createdBy: text("created_by"),
  updatedBy: text("updated_by"),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
}, (table) => [
  index("proposals_client_id_idx").on(table.clientId),
  index("proposals_status_idx").on(table.status),
  // Public proposal links are looked up by this token alone.
  uniqueIndex("proposals_share_token_unique").on(table.shareToken).where(sql`${table.shareToken} IS NOT NULL`),
]);

export const proposalItemsTable = pgTable("proposal_items", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  proposalId: text("proposal_id").notNull().references(() => proposalsTable.id, { onDelete: "cascade" }),
  description: text("description").notNull(),
  qty: qty("qty").notNull(),
  unitPrice: money("unit_price").notNull(),
  totalPrice: money("total_price").notNull(),
  
  // Audit fields
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  createdBy: text("created_by"),
  updatedBy: text("updated_by"),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
}, (table) => [
  index("proposal_items_proposal_id_idx").on(table.proposalId),
]);

export const insertProposalSchema = createInsertSchema(proposalsTable).omit({ id: true, createdAt: true, updatedAt: true });
export const insertProposalItemSchema = createInsertSchema(proposalItemsTable).omit({ id: true, createdAt: true, updatedAt: true });

export type InsertProposal = z.infer<typeof insertProposalSchema>;
export type Proposal = typeof proposalsTable.$inferSelect;
export type InsertProposalItem = z.infer<typeof insertProposalItemSchema>;
export type ProposalItem = typeof proposalItemsTable.$inferSelect;
