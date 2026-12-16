import { pgTable, text, timestamp, integer } from "drizzle-orm/pg-core";

export const storedFilesTable = pgTable("stored_files", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  filename: text("filename").notNull().unique(),
  originalName: text("original_name"),
  mimeType: text("mime_type").notNull(),
  size: integer("size").notNull(),
  // Legacy base64 copy of the file. NULL once the file lives on the upload disk (`npm run files:migrate`); the
  // download handler still serves rows that have it, so old and new rows both work during the transition.
  data: text("data"),
  // Where the file lives now (/api/uploads/<filename>) and its sha256, set when it was moved off the database.
  url: text("url"),
  sha256: text("sha256"),
  migratedAt: timestamp("migrated_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export type StoredFile = typeof storedFilesTable.$inferSelect;
export type InsertStoredFile = typeof storedFilesTable.$inferInsert;
