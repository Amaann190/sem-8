import {
  pgTable,
  text,
  timestamp,
  integer,
  boolean,
  jsonb,
  index,
  uniqueIndex,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { tasksTable } from "./tasks";
import { usersTable } from "./users";

export const taskEventsTable = pgTable(
  "task_events",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    taskId: text("task_id")
      .notNull()
      .references(() => tasksTable.id, { onDelete: "cascade" }),
    eventType: text("event_type").notNull(), // CREATED | STATUS_CHANGED | COMPLETED | REOPENED | ASSIGNED | REASSIGNED | APPROVAL_REQUESTED | APPROVED | REJECTED | BLOCKED
    actorId: text("actor_id").references(() => usersTable.id, { onDelete: "set null" }),
    actorName: text("actor_name"),
    fromStatus: text("from_status"),
    toStatus: text("to_status"),
    fromAssigneeId: text("from_assignee_id").references(() => usersTable.id, { onDelete: "set null" }),
    toAssigneeId: text("to_assignee_id").references(() => usersTable.id, { onDelete: "set null" }),
    completedBy: text("completed_by").references(() => usersTable.id, { onDelete: "set null" }),
    metadata: jsonb("metadata").$type<Record<string, any>>().default({}),
    idempotencyKey: text("idempotency_key"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("task_events_task_id_occurred_idx").on(table.taskId, table.occurredAt),
    index("task_events_occurred_at_idx").on(table.occurredAt),
    index("task_events_actor_id_idx").on(table.actorId),
    index("task_events_completed_by_idx").on(table.completedBy),
    index("task_events_event_type_idx").on(table.eventType),
    // A repeated event with the same key is rejected (NULL keys are not constrained).
    uniqueIndex("task_events_idempotency_unique").on(table.idempotencyKey).where(sql`${table.idempotencyKey} IS NOT NULL`),
    index("task_events_from_assignee_idx").on(table.fromAssigneeId),
    index("task_events_to_assignee_idx").on(table.toAssigneeId),
  ]
);

export const dailyOpsSettingsTable = pgTable("daily_ops_settings", {
  id: text("id").primaryKey().default("default"),
  timezone: text("timezone").notNull().default("Asia/Kolkata"),
  cutoffTime: text("cutoff_time").notNull().default("19:00"),
  schedulerEnabled: boolean("scheduler_enabled").notNull().default(true),
  whatsappEnabled: boolean("whatsapp_enabled").notNull().default(false),
  telegramEnabled: boolean("telegram_enabled").notNull().default(true),
  sendIndividualToEmployees: boolean("send_individual_to_employees").notNull().default(false),
  aiSummaryEnabled: boolean("ai_summary_enabled").notNull().default(false),
  whatsappTemplateName: text("whatsapp_template_name").default("daily_ops_report"),
  whatsappTemplateLang: text("whatsapp_template_lang").default("en"),
  updatedBy: text("updated_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

export const dailyOpsRecipientsTable = pgTable(
  "daily_ops_recipients",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    userId: text("user_id").references(() => usersTable.id, { onDelete: "set null" }),
    name: text("name").notNull(),
    roleLabel: text("role_label").notNull().default("MANAGER"),
    channel: text("channel").notNull().default("TELEGRAM"), // TELEGRAM | WHATSAPP | BOTH
    telegramChatId: text("telegram_chat_id"),
    whatsappPhone: text("whatsapp_phone"),
    receiveConsolidated: boolean("receive_consolidated").notNull().default(true),
    receiveEmployeeReports: boolean("receive_employee_reports").notNull().default(true),
    isActive: boolean("is_active").notNull().default(true),
    createdBy: text("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("daily_ops_recipients_active_idx").on(table.isActive),
    index("daily_ops_recipients_user_idx").on(table.userId),
  ]
);

export const dailyOpsReportsTable = pgTable(
  "daily_ops_reports",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    reportingDate: text("reporting_date").notNull(), // YYYY-MM-DD in reporting timezone
    version: integer("version").notNull().default(1),
    isLatest: boolean("is_latest").notNull().default(true),
    supersedesReportId: text("supersedes_report_id").references((): AnyPgColumn => dailyOpsReportsTable.id, { onDelete: "set null" }),
    correctionReason: text("correction_reason"),
    timezone: text("timezone").notNull().default("Asia/Kolkata"),
    cutoffTimestamp: timestamp("cutoff_timestamp", { withTimezone: true }).notNull(),
    triggerType: text("trigger_type").notNull().default("SCHEDULED"), // SCHEDULED | MANUAL | CORRECTION
    agencyMetrics: jsonb("agency_metrics").$type<Record<string, any>>().notNull(),
    employeeMetrics: jsonb("employee_metrics").$type<Array<Record<string, any>>>().notNull(),
    clientMetrics: jsonb("client_metrics").$type<Array<Record<string, any>>>().notNull(),
    consolidatedText: text("consolidated_text").notNull(),
    employeeReports: jsonb("employee_reports").$type<Array<Record<string, any>>>().notNull(),
    aiSummary: text("ai_summary"),
    sourceMetadata: jsonb("source_metadata").$type<Record<string, any>>().notNull(),
    deliveryStatus: text("delivery_status").notNull().default("PENDING"), // PENDING | SENT | PARTIAL | FAILED | SKIPPED
    generatedBy: text("generated_by"),
    generatedAt: timestamp("generated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("daily_ops_reports_date_ver_unique").on(table.reportingDate, table.version),
    index("daily_ops_reports_supersedes_idx").on(table.supersedesReportId),
    index("daily_ops_reports_latest_idx").on(table.isLatest),
    index("daily_ops_reports_delivery_idx").on(table.deliveryStatus),
  ]
);

export const dailyOpsDeliveryLogsTable = pgTable(
  "daily_ops_delivery_logs",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    reportId: text("report_id")
      .notNull()
      .references(() => dailyOpsReportsTable.id, { onDelete: "cascade" }),
    recipientId: text("recipient_id").references(() => dailyOpsRecipientsTable.id, { onDelete: "set null" }),
    recipientName: text("recipient_name").notNull(),
    channel: text("channel").notNull(), // TELEGRAM | WHATSAPP
    destination: text("destination").notNull(),
    messageType: text("message_type").notNull(), // CONSOLIDATED | EMPLOYEE_GROUPED | EMPLOYEE_INDIVIDUAL
    dedupeKey: text("dedupe_key").notNull(),
    status: text("status").notNull().default("PENDING"), // PENDING | SENT | FAILED | RETRYING
    attemptCount: integer("attempt_count").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(3),
    providerMessageId: text("provider_message_id"),
    errorMessage: text("error_message"),
    nextRetryAt: timestamp("next_retry_at", { withTimezone: true }),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("daily_ops_delivery_logs_report_idx").on(table.reportId),
    uniqueIndex("daily_ops_delivery_logs_dedupe_unique").on(table.dedupeKey),
    index("daily_ops_delivery_logs_recipient_idx").on(table.recipientId),
    index("daily_ops_delivery_logs_status_idx").on(table.status),
  ]
);

export const schedulerLocksTable = pgTable("scheduler_locks", {
  lockName: text("lock_name").primaryKey(),
  lockedBy: text("locked_by").notNull(),
  lockedAt: timestamp("locked_at", { withTimezone: true }).defaultNow().notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  lastRunKey: text("last_run_key"),
});

export type TaskEvent = typeof taskEventsTable.$inferSelect;
export type DailyOpsSettings = typeof dailyOpsSettingsTable.$inferSelect;
export type DailyOpsRecipient = typeof dailyOpsRecipientsTable.$inferSelect;
export type DailyOpsReport = typeof dailyOpsReportsTable.$inferSelect;
export type DailyOpsDeliveryLog = typeof dailyOpsDeliveryLogsTable.$inferSelect;
