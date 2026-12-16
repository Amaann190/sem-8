-- D-07: tasks are soft-deleted (deleted_at was already there; deleted_by records who). Idempotent.
ALTER TABLE "tasks" ADD COLUMN IF NOT EXISTS "deleted_by" text;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tasks_live_idx" ON "tasks" USING btree ("due_date") WHERE "tasks"."deleted_at" IS NULL;
