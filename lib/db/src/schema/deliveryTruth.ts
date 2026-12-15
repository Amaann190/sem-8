import { pgTable, text, timestamp, jsonb, index } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { clientsTable } from "./clients";
import { usersTable } from "./users";

export const monthlyDeliverySnapshotsTable = pgTable("monthly_delivery_snapshots", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  clientId: text("client_id").references(() => clientsTable.id, { onDelete: "cascade" }),
  month: text("month").notNull(), // YYYY-MM
  snapshotJson: jsonb("snapshot_json").$type<Record<string, unknown>>().notNull(),
  generatedBy: text("generated_by").references(() => usersTable.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  index("monthly_snapshots_month_idx").on(table.month),
  index("monthly_snapshots_client_month_idx").on(table.clientId, table.month),
]);

export const insertMonthlyDeliverySnapshotSchema = createInsertSchema(monthlyDeliverySnapshotsTable).omit({ id: true, createdAt: true });
export type MonthlyDeliverySnapshot = typeof monthlyDeliverySnapshotsTable.$inferSelect;
