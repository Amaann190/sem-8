import { pgTable, text, timestamp, integer, index } from "drizzle-orm/pg-core";

export const storedFilesTable = pgTable("stored_files", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  filename: text("filename").notNull().unique(),
  originalName: text("original_name"),
  mimeType: text("mime_type").notNull(),
  size: integer("size").notNull(),
  data: text("data").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export type StoredFile = typeof storedFilesTable.$inferSelect;
export type InsertStoredFile = typeof storedFilesTable.$inferInsert;
