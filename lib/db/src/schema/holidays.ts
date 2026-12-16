import { pgTable, text, boolean, timestamp, index, uniqueIndex, date } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const holidaysTable = pgTable("holidays", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  name: text("name").notNull(),
  date: date("date", { mode: "string" }).notNull(), // YYYY-MM-DD (D-22: a real date column)
  type: text("type").notNull().default("NATIONAL"), // NATIONAL | FESTIVAL | COMPANY
  isPaid: boolean("is_paid").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  uniqueIndex("holidays_date_unique_idx").on(table.date),
]);

export const insertHolidaySchema = createInsertSchema(holidaysTable).omit({ id: true, createdAt: true });
export type InsertHoliday = z.infer<typeof insertHolidaySchema>;
export type Holiday = typeof holidaysTable.$inferSelect;

