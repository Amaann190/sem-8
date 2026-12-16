import { pgTable, text, integer, timestamp, index } from "drizzle-orm/pg-core";
import { clientsTable } from "./clients";
import { money } from "./_money";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const leadsTable = pgTable("leads", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  title: text("title").notNull(),
  stage: text("stage").notNull().default("LEAD"),
  companyName: text("company_name"),
  contactName: text("contact_name"),
  email: text("email"),
  phone: text("phone"),
  value: money("value"),
  probability: integer("probability").default(0),
  expectedCloseDate: timestamp("expected_close_date", { withTimezone: true }),
  source: text("source"),
  description: text("description"),
  notes: text("notes"),
  nextCallDate: timestamp("next_call_date", { withTimezone: true }),
  stageChangedAt: timestamp("stage_changed_at", { withTimezone: true }).defaultNow(),
  convertedClientId: text("converted_client_id").references(() => clientsTable.id, { onDelete: "set null" }),
  
  // Audit fields
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  createdBy: text("created_by"),
  updatedBy: text("updated_by"),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
}, (table) => [
  index("leads_stage_idx").on(table.stage),
  index("leads_email_idx").on(table.email),
  index("leads_converted_client_id_idx").on(table.convertedClientId),
]);

export const insertLeadSchema = createInsertSchema(leadsTable).omit({ id: true, createdAt: true, updatedAt: true, stageChangedAt: true });
export type InsertLead = z.infer<typeof insertLeadSchema>;
export type Lead = typeof leadsTable.$inferSelect;
