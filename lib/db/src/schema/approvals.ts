import { pgTable, text, timestamp, integer, jsonb, index } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { usersTable } from "./users";

export const approvalRequestsTable = pgTable("approval_requests", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  entityType: text("entity_type").notNull(), // IDEATION | CREATIVE | CLIENT_CONTENT | LEAVE | ATTENDANCE | EXPENSE | PURCHASE_ORDER | DOCUMENT | TASK
  entityId: text("entity_id").notNull(),
  title: text("title").notNull(),
  requesterId: text("requester_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  approverId: text("approver_id").references(() => usersTable.id, { onDelete: "set null" }),
  delegatedToId: text("delegated_to_id").references(() => usersTable.id, { onDelete: "set null" }),
  status: text("status").notNull().default("PENDING"), // PENDING | APPROVED | REJECTED | CHANGES_REQUESTED | CANCELLED
  decisionComment: text("decision_comment"),
  decidedBy: text("decided_by").references(() => usersTable.id, { onDelete: "set null" }),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  dueDate: text("due_date"),
  version: integer("version").notNull().default(1),
  idempotencyKey: text("idempotency_key").unique(),
  metadata: jsonb("metadata").$type<Record<string, unknown>>().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  index("approval_requests_entity_idx").on(table.entityType, table.entityId),
  index("approval_requests_status_idx").on(table.status),
  index("approval_requests_approver_idx").on(table.approverId),
  index("approval_requests_requester_idx").on(table.requesterId),
  index("approval_requests_decided_by_idx").on(table.decidedBy),
  index("approval_requests_delegated_to_idx").on(table.delegatedToId),
]);

export const workflowOutboxTable = pgTable("workflow_outbox", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  eventType: text("event_type").notNull(),
  entityType: text("entity_type").notNull(),
  entityId: text("entity_id").notNull(),
  payload: jsonb("payload").$type<Record<string, unknown>>().default({}),
  status: text("status").notNull().default("PENDING"), // PENDING | PROCESSED | FAILED
  attempts: integer("attempts").notNull().default(0),
  lastError: text("last_error"),
  idempotencyKey: text("idempotency_key").unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  processedAt: timestamp("processed_at", { withTimezone: true }),
}, (table) => [
  index("workflow_outbox_status_idx").on(table.status),
  index("workflow_outbox_entity_idx").on(table.entityType, table.entityId),
]);

export const insertApprovalRequestSchema = createInsertSchema(approvalRequestsTable).omit({ id: true, createdAt: true, updatedAt: true });
export const insertWorkflowOutboxSchema = createInsertSchema(workflowOutboxTable).omit({ id: true, createdAt: true });

export type ApprovalRequest = typeof approvalRequestsTable.$inferSelect;
export type WorkflowOutboxEvent = typeof workflowOutboxTable.$inferSelect;
