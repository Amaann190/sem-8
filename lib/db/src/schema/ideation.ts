import { pgTable, text, timestamp, integer, jsonb, index, uniqueIndex, type AnyPgColumn } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { clientsTable } from "./clients";
import { usersTable } from "./users";
import { tasksTable } from "./tasks";
import { contentPostsTable } from "./content";

export interface MonthlyContentTargets {
  REEL?: number;
  STATIC_POST?: number;
  CAROUSEL?: number;
  STORY?: number;
  AD?: number;
  OTHER?: number;
  [key: string]: number | undefined;
}

export const monthlyContentPlansTable = pgTable("monthly_content_plans", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  clientId: text("client_id").notNull().references(() => clientsTable.id, { onDelete: "cascade" }),
  month: text("month").notNull(), // YYYY-MM e.g. "2027-01"
  targets: jsonb("targets").$type<MonthlyContentTargets>().notNull().default({}),
  status: text("status").notNull().default("ACTIVE"), // ACTIVE | LOCKED | ARCHIVED
  notes: text("notes"),
  createdBy: text("created_by").references(() => usersTable.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  // One plan per client and month.
  uniqueIndex("monthly_plans_client_month_unique").on(table.clientId, table.month),
  index("monthly_plans_created_by_idx").on(table.createdBy),
]);

export const contentIdeasTable = pgTable("content_ideas", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  clientId: text("client_id").notNull().references(() => clientsTable.id, { onDelete: "cascade" }),
  planId: text("plan_id").references(() => monthlyContentPlansTable.id, { onDelete: "set null" }),
  campaignName: text("campaign_name"),
  month: text("month").notNull(), // YYYY-MM
  proposedDate: text("proposed_date"), // YYYY-MM-DD
  contentType: text("content_type").notNull().default("REEL"), // REEL | STATIC_POST | CAROUSEL | STORY | AD | OTHER
  contentPillar: text("content_pillar"),
  title: text("title").notNull(),
  mainConcept: text("main_concept"),
  creativeDirection: text("creative_direction"),
  objective: text("objective"),
  targetAudience: text("target_audience"),
  hook: text("hook"),
  outline: text("outline"),
  captionDirection: text("caption_direction"),
  cta: text("cta"),
  requiredAssets: text("required_assets"),
  complexity: text("complexity").notNull().default("MEDIUM"), // LOW | MEDIUM | HIGH
  assignedIdeatorId: text("assigned_ideator_id").references(() => usersTable.id, { onDelete: "set null" }),
  reviewerId: text("reviewer_id").references(() => usersTable.id, { onDelete: "set null" }),
  status: text("status").notNull().default("DRAFT"), // DRAFT | SUBMITTED_FOR_REVIEW | UNDER_REVIEW | CHANGES_REQUESTED | RESUBMITTED | APPROVED | REJECTED | READY_FOR_PRODUCTION
  submissionDate: timestamp("submission_date", { withTimezone: true }),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  approvedBy: text("approved_by").references(() => usersTable.id, { onDelete: "set null" }),
  rejectionReason: text("rejection_reason"),
  reviewerComments: text("reviewer_comments"),
  reopenReason: text("reopen_reason"),
  revisionCount: integer("revision_count").notNull().default(0),
  linkedContentPostId: text("linked_content_post_id").references((): AnyPgColumn => contentPostsTable.id, { onDelete: "set null" }),
  linkedTaskId: text("linked_task_id").references(() => tasksTable.id, { onDelete: "set null" }),
  version: integer("version").notNull().default(1),
  createdBy: text("created_by").references(() => usersTable.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  index("content_ideas_client_month_idx").on(table.clientId, table.month),
  index("content_ideas_status_idx").on(table.status),
  index("content_ideas_ideator_idx").on(table.assignedIdeatorId),
  index("content_ideas_plan_id_idx").on(table.planId),
  index("content_ideas_reviewer_id_idx").on(table.reviewerId),
  index("content_ideas_approved_by_idx").on(table.approvedBy),
  index("content_ideas_created_by_idx").on(table.createdBy),
  index("content_ideas_linked_content_post_id_idx").on(table.linkedContentPostId),
  index("content_ideas_linked_task_id_idx").on(table.linkedTaskId),
]);

export const ideaReferencesTable = pgTable("idea_references", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  ideaId: text("idea_id").notNull().references(() => contentIdeasTable.id, { onDelete: "cascade" }),
  type: text("type").notNull().default("URL"), // URL | IMAGE | VIDEO | PINTEREST | INSTAGRAM | YOUTUBE | COMPETITOR | BRAND_GUIDELINE | INTERNAL_NOTE
  title: text("title"),
  url: text("url"),
  fileUrl: text("file_url"),
  notes: text("notes"),
  addedBy: text("added_by").references(() => usersTable.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  index("idea_references_idea_id_idx").on(table.ideaId),
  index("idea_references_added_by_idx").on(table.addedBy),
]);

export const insertMonthlyContentPlanSchema = createInsertSchema(monthlyContentPlansTable).omit({ id: true, createdAt: true, updatedAt: true });
export const insertContentIdeaSchema = createInsertSchema(contentIdeasTable).omit({ id: true, createdAt: true, updatedAt: true });
export const insertIdeaReferenceSchema = createInsertSchema(ideaReferencesTable).omit({ id: true, createdAt: true });

export type MonthlyContentPlan = typeof monthlyContentPlansTable.$inferSelect;
export type ContentIdea = typeof contentIdeasTable.$inferSelect;
export type IdeaReference = typeof ideaReferencesTable.$inferSelect;
