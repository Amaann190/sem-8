import { pgTable, text, timestamp, index, uniqueIndex, check, jsonb, real, integer, boolean } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { projectsTable, subprojectsTable } from "./projects";
import { usersTable } from "./users";

export const tasksTable = pgTable("tasks", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  title: text("title").notNull(),
  status: text("status").default("TODO"),
  priority: text("priority").default("MEDIUM"),
  projectId: text("project_id").references(() => projectsTable.id, { onDelete: "set null" }),
  subprojectId: text("subproject_id").references(() => subprojectsTable.id, { onDelete: "set null" }),
  assigneeId: text("assignee_id").references(() => usersTable.id, { onDelete: "set null" }),
  startDate: timestamp("start_date", { withTimezone: true }),
  dueDate: timestamp("due_date", { withTimezone: true }),
  description: text("description"),
  objective: text("objective"),
  requirements: text("requirements"),
  deliverables: text("deliverables"),
  notes: text("notes"),
  parentId: text("parent_id").references((): any => tasksTable.id, { onDelete: "cascade" }),
  
  // Approval workflow fields
  approvalStatus: text("approval_status"),
  requestedBy: text("requested_by").references(() => usersTable.id, { onDelete: "set null" }),
  approvedBy: text("approved_by").references(() => usersTable.id, { onDelete: "set null" }),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  rejectionReason: text("rejection_reason"),
  requestedAt: timestamp("requested_at", { withTimezone: true }),
  
  // Extended workflow fields (added via bootstrap; must mirror DB columns)
  coAssignees: jsonb("co_assignees").default([]),
  assignmentNote: text("assignment_note"),
  managerApprovedBy: text("manager_approved_by").references(() => usersTable.id, { onDelete: "set null" }),
  managerApprovedAt: timestamp("manager_approved_at", { withTimezone: true }),

  // Phase 5: Workload, Reviewer & Recurrence
  reviewerId: text("reviewer_id").references(() => usersTable.id, { onDelete: "set null" }),
  estimatedHours: real("estimated_hours").default(0),
  actualHours: real("actual_hours").default(0),
  reassignmentReason: text("reassignment_reason"),
  isRecurring: text("is_recurring").default("false"),
  recurrenceRule: text("recurrence_rule"),

  // Audit fields
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  createdBy: text("created_by"),
  updatedBy: text("updated_by"),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
  deletedBy: text("deleted_by"),
}, (table) => [
  index("tasks_project_id_idx").on(table.projectId),
  index("tasks_subproject_id_idx").on(table.subprojectId),
  index("tasks_assignee_id_idx").on(table.assigneeId),
  index("tasks_status_idx").on(table.status),
  index("tasks_due_date_idx").on(table.dueDate),
  index("tasks_parent_id_idx").on(table.parentId),
  index("tasks_reviewer_id_idx").on(table.reviewerId),
  index("tasks_requested_by_idx").on(table.requestedBy),
  index("tasks_approved_by_idx").on(table.approvedBy),
  index("tasks_manager_approved_by_idx").on(table.managerApprovedBy),
  // Soft delete (D-07): the live-task filter `deleted_at IS NULL` is on almost every task query.
  index("tasks_live_idx").on(table.dueDate).where(sql`${table.deletedAt} IS NULL`),
  check("tasks_is_recurring_bool", sql`${table.isRecurring} IS NULL OR ${table.isRecurring} IN ('true', 'false')`),
]);

export const insertTaskSchema = createInsertSchema(tasksTable).omit({ id: true, createdAt: true, updatedAt: true });
export type InsertTask = z.infer<typeof insertTaskSchema>;
export type Task = typeof tasksTable.$inferSelect;

export const taskDependenciesTable = pgTable("task_dependencies", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  taskId: text("task_id").notNull().references(() => tasksTable.id, { onDelete: "cascade" }),
  dependsOnTaskId: text("depends_on_task_id").notNull().references(() => tasksTable.id, { onDelete: "cascade" }),
  overrideReason: text("override_reason"),
  overriddenBy: text("overridden_by").references(() => usersTable.id, { onDelete: "set null" }),
  overriddenAt: timestamp("overridden_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  index("task_deps_task_idx").on(table.taskId),
  index("task_deps_predecessor_idx").on(table.dependsOnTaskId),
  index("task_deps_overridden_by_idx").on(table.overriddenBy),
  uniqueIndex("task_deps_pair_unique").on(table.taskId, table.dependsOnTaskId),
  check("task_deps_no_self_dependency", sql`${table.taskId} <> ${table.dependsOnTaskId}`),
]);

export const taskChecklistsTable = pgTable("task_checklists", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  taskId: text("task_id").notNull().references(() => tasksTable.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  isCompleted: boolean("is_completed").notNull().default(false),
  completedBy: text("completed_by").references(() => usersTable.id, { onDelete: "set null" }),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  index("task_checklists_task_idx").on(table.taskId),
  index("task_checklists_completed_by_idx").on(table.completedBy),
]);

export type TaskDependency = typeof taskDependenciesTable.$inferSelect;
export type TaskChecklistItem = typeof taskChecklistsTable.$inferSelect;
