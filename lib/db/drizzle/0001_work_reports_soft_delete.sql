ALTER TABLE "work_reports" ADD COLUMN IF NOT EXISTS "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "work_reports" ADD COLUMN IF NOT EXISTS "deleted_by" text;