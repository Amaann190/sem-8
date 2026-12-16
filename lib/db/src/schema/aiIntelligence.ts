import {
  pgTable,
  text,
  timestamp,
  integer,
  boolean,
  real,
  jsonb,
  index,
} from "drizzle-orm/pg-core";
import { usersTable } from "./users";
import { clientsTable } from "./clients";
import { projectsTable } from "./projects";
import { shootsTable } from "./shoots";

export const aiSettingsTable = pgTable("ai_settings", {
  id: text("id").primaryKey().default("default"),
  killSwitchEnabled: boolean("kill_switch_enabled").notNull().default(false),
  shadowModeEnabled: boolean("shadow_mode_enabled").notNull().default(false),
  provider: text("provider").notNull().default("ollama"),
  activeModel: text("active_model").notNull().default("qwen3.5:9b"),
  fastModel: text("fast_model").notNull().default("qwen3.5:4b"),
  maxConcurrentRequests: integer("max_concurrent_requests").notNull().default(1),
  defaultContextTokens: integer("default_context_tokens").notNull().default(8192),
  paidFallbackEnabled: boolean("paid_fallback_enabled").notNull().default(false),
  weightStyle: integer("weight_style").notNull().default(30),
  weightWorkload: integer("weight_workload").notNull().default(25),
  weightQuality: integer("weight_quality").notNull().default(20),
  weightReliability: integer("weight_reliability").notNull().default(15),
  weightFamiliarity: integer("weight_familiarity").notNull().default(10),
  updatedBy: text("updated_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

export const aiConversationsTable = pgTable(
  "ai_conversations",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    channel: text("channel").notNull().default("DASHBOARD"), // DASHBOARD | TELEGRAM | WHATSAPP
    externalChatId: text("external_chat_id"),
    userId: text("user_id").references(() => usersTable.id, { onDelete: "set null" }),
    activeClientId: text("active_client_id").references(() => clientsTable.id, { onDelete: "set null" }),
    activeProjectId: text("active_project_id").references(() => projectsTable.id, { onDelete: "set null" }),
    activeShootId: text("active_shoot_id").references(() => shootsTable.id, { onDelete: "set null" }),
    contextSummary: text("context_summary"),
    lastMessageAt: timestamp("last_message_at", { withTimezone: true }).defaultNow().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("ai_conversations_channel_chat_idx").on(table.channel, table.externalChatId),
    index("ai_conversations_user_idx").on(table.userId),
    index("ai_conversations_active_client_idx").on(table.activeClientId),
    index("ai_conversations_active_project_idx").on(table.activeProjectId),
    index("ai_conversations_active_shoot_idx").on(table.activeShootId),
  ]
);

export const aiMessagesTable = pgTable(
  "ai_messages",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    conversationId: text("conversation_id")
      .notNull()
      .references(() => aiConversationsTable.id, { onDelete: "cascade" }),
    role: text("role").notNull(), // user | assistant | system
    content: text("content").notNull(),
    intent: text("intent"),
    extractedPayload: jsonb("extracted_payload").$type<Record<string, any>>().default({}),
    modelUsed: text("model_used"),
    providerUsed: text("provider_used"),
    latencyMs: integer("latency_ms"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index("ai_messages_conv_idx").on(table.conversationId, table.createdAt)]
);

export const aiEmployeeProfilesTable = pgTable(
  "ai_employee_profiles",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    userId: text("user_id")
      .notNull()
      .unique()
      .references(() => usersTable.id, { onDelete: "cascade" }),
    specializations: jsonb("specializations").$type<string[]>().default([]),
    styleTags: jsonb("style_tags").$type<string[]>().default([]),
    preferredSoftware: jsonb("preferred_software").$type<string[]>().default([]),
    avgTurnaroundHours: real("avg_turnaround_hours").default(0),
    revisionRatePct: real("revision_rate_pct").default(0),
    qualityScore: real("quality_score").default(0),
    deadlineReliabilityPct: real("deadline_reliability_pct").default(0),
    approvedSamplesCount: integer("approved_samples_count").notNull().default(0),
    evidenceSummary: jsonb("evidence_summary").$type<Record<string, any>>().default({}),
    lastComputedAt: timestamp("last_computed_at", { withTimezone: true }).defaultNow().notNull(),
  },
  // user_id is UNIQUE (that index serves lookups); no second index.
);

export const aiActionBatchesTable = pgTable(
  "ai_action_batches",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    batchCode: text("batch_code").notNull(),
    conversationId: text("conversation_id").references(() => aiConversationsTable.id, { onDelete: "set null" }),
    clientId: text("client_id").references(() => clientsTable.id, { onDelete: "set null" }),
    projectId: text("project_id").references(() => projectsTable.id, { onDelete: "set null" }),
    shootId: text("shoot_id").references(() => shootsTable.id, { onDelete: "set null" }),
    title: text("title").notNull(),
    summary: text("summary"),
    status: text("status").notNull().default("PENDING_APPROVAL"), // PENDING_APPROVAL | SHADOW_LOGGED | APPROVED | EXECUTED | PARTIAL_FAILED | REJECTED | ROLLED_BACK
    proposedByUserId: text("proposed_by_user_id").references(() => usersTable.id, { onDelete: "set null" }),
    approvedByUserId: text("approved_by_user_id").references(() => usersTable.id, { onDelete: "set null" }),
    rejectedReason: text("rejected_reason"),
    shadowMode: boolean("shadow_mode").notNull().default(false),
    version: integer("version").notNull().default(1),
    idempotencyKey: text("idempotency_key").unique(),
    executionSummary: jsonb("execution_summary").$type<Record<string, any>>().default({}),
    executedAt: timestamp("executed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("ai_action_batches_status_idx").on(table.status),
    index("ai_action_batches_client_idx").on(table.clientId),
    index("ai_action_batches_conversation_idx").on(table.conversationId),
    index("ai_action_batches_project_idx").on(table.projectId),
    index("ai_action_batches_shoot_idx").on(table.shootId),
    index("ai_action_batches_proposed_by_idx").on(table.proposedByUserId),
    index("ai_action_batches_approved_by_idx").on(table.approvedByUserId),
  ]
);

export const aiActionBatchItemsTable = pgTable(
  "ai_action_batch_items",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    batchId: text("batch_id")
      .notNull()
      .references(() => aiActionBatchesTable.id, { onDelete: "cascade" }),
    itemType: text("item_type").notNull().default("CREATE_TASK"), // CREATE_TASK | UPDATE_SHOOT | REASSIGN_TASK
    title: text("title").notNull(),
    description: text("description"),
    deliverableType: text("deliverable_type"), // REEL | PHOTO | CAROUSEL | DESIGN
    recommendedAssigneeId: text("recommended_assignee_id").references(() => usersTable.id, { onDelete: "set null" }),
    approvedAssigneeId: text("approved_assignee_id").references(() => usersTable.id, { onDelete: "set null" }),
    matchScore: real("match_score").default(0),
    matchReasons: jsonb("match_reasons").$type<Record<string, any>>().default({}),
    dueDate: text("due_date"),
    status: text("status").notNull().default("PENDING"), // PENDING | APPROVED | REJECTED | EXECUTED | FAILED | ROLLED_BACK
    createdTaskId: text("created_task_id"),
    errorMessage: text("error_message"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("ai_action_batch_items_batch_idx").on(table.batchId),
    index("ai_action_batch_items_recommended_assignee_idx").on(table.recommendedAssigneeId),
    index("ai_action_batch_items_approved_assignee_idx").on(table.approvedAssigneeId),
    index("ai_action_batch_items_created_task_idx").on(table.createdTaskId),
  ]
);

export const aiExecutionsTable = pgTable(
  "ai_executions",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    batchId: text("batch_id")
      .notNull()
      .references(() => aiActionBatchesTable.id, { onDelete: "cascade" }),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    status: text("status").notNull().default("RUNNING"), // RUNNING | COMPLETED | FAILED | ROLLED_BACK
    attempts: integer("attempts").notNull().default(1),
    actorId: text("actor_id"),
    createdTaskIds: jsonb("created_task_ids").$type<string[]>().default([]),
    errorMessage: text("error_message"),
    startedAt: timestamp("started_at", { withTimezone: true }).defaultNow().notNull(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (table) => [index("ai_executions_batch_idx").on(table.batchId)]
);

export const aiMemoryTable = pgTable(
  "ai_memory",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    sourceType: text("source_type").notNull(), // DECISION | SHOOT | BRIEF | APPROVAL | CONVERSATION
    sourceId: text("source_id"),
    clientId: text("client_id").references(() => clientsTable.id, { onDelete: "set null" }),
    title: text("title").notNull(),
    content: text("content").notNull(),
    tags: jsonb("tags").$type<string[]>().default([]),
    createdBy: text("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("ai_memory_client_idx").on(table.clientId),
    index("ai_memory_source_idx").on(table.sourceType),
  ]
);

export const aiWorkflowRulesTable = pgTable("ai_workflow_rules", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID()),
  name: text("name").notNull(),
  triggerEvent: text("trigger_event").notNull(), // SHOOT_COMPLETED | DEADLINE_RISK_48H | BATCH_EXECUTED | DAILY_CUTOFF
  conditionText: text("condition_text").notNull(),
  actionText: text("action_text").notNull(),
  isActive: boolean("is_active").notNull().default(true),
  createdBy: text("created_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export type AiSettings = typeof aiSettingsTable.$inferSelect;
export type AiConversation = typeof aiConversationsTable.$inferSelect;
export type AiMessage = typeof aiMessagesTable.$inferSelect;
export type AiEmployeeProfile = typeof aiEmployeeProfilesTable.$inferSelect;
export type AiActionBatch = typeof aiActionBatchesTable.$inferSelect;
export type AiActionBatchItem = typeof aiActionBatchItemsTable.$inferSelect;
export type AiExecution = typeof aiExecutionsTable.$inferSelect;
export type AiMemory = typeof aiMemoryTable.$inferSelect;
export type AiWorkflowRule = typeof aiWorkflowRulesTable.$inferSelect;
