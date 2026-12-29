import { pgTable, text, timestamp, boolean, jsonb, index } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { usersTable } from "./users";

export const notificationsTable = pgTable("notifications", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: text("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  senderId: text("sender_id").references(() => usersTable.id, { onDelete: "set null" }),
  type: text("type").notNull().default("SYSTEM"), // e.g., "TASK", "PROJECT", "MEETING", "LEAVE", "ANNOUNCEMENT", "SYSTEM"
  priority: text("priority").notNull().default("LOW"), // e.g., "URGENT", "HIGH", "MEDIUM", "LOW"
  title: text("title").notNull(),
  message: text("message").notNull(),
  action: text("action"),
  actionUrl: text("action_url"),
  referenceId: text("reference_id"),
  referenceType: text("reference_type"), // e.g., "TASK", "PROJECT", "MEETING", "LEAVE", "ANNOUNCEMENT"
  metadata: jsonb("metadata"),
  isRead: boolean("is_read").notNull().default(false),
  readAt: timestamp("read_at", { withTimezone: true }),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  
  // Audit fields
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  createdBy: text("created_by"),
  updatedBy: text("updated_by"),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
}, (table) => [
  // One user's list, newest first. Plain ascending: Postgres reads it backwards for ORDER BY created_at DESC.
  index("notifications_user_id_created_at_idx").on(table.userId, table.createdAt),
  // The unread count that every poll asks for.
  index("notifications_user_id_unread_idx").on(table.userId).where(sql`${table.isRead} = false AND ${table.readAt} IS NULL`),
  index("notifications_sender_idx").on(table.senderId),
  index("notifications_created_at_idx").on(table.createdAt),
  index("notifications_reference_idx").on(table.referenceId, table.referenceType),
]);

export const insertNotificationSchema = createInsertSchema(notificationsTable).omit({ id: true, createdAt: true, updatedAt: true });
export type InsertNotification = z.infer<typeof insertNotificationSchema>;
export type Notification = typeof notificationsTable.$inferSelect;
