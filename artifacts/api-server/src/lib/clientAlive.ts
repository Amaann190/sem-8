import { sql } from "drizzle-orm";
import { projectsTable, tasksTable } from "@workspace/db/schema";

/**
 * Soft-delete visibility helpers. A soft-deleted client hides its projects and their tasks from
 * lists, dashboards and reports (admin trash/restore views in routes/clients.ts do not use these).
 * taskClientAlive also hides soft-deleted tasks themselves (D-07).
 */
export const projectClientAlive = sql`(${projectsTable.clientId} IS NULL OR ${projectsTable.clientId} IN (SELECT id FROM clients WHERE deleted_at IS NULL))`;

export const taskClientAlive = sql`(${tasksTable.deletedAt} IS NULL AND (${tasksTable.projectId} IS NULL OR ${tasksTable.projectId} IN (SELECT id FROM projects WHERE client_id IS NULL OR client_id IN (SELECT id FROM clients WHERE deleted_at IS NULL))))`;
