-- Attendance corrections (one row per request or direct fix: the audit trail of changed days) and the leave status
-- CANCELLED (a request withdrawn by its owner, or approved leave cancelled before any of it was taken).
-- Postgres cannot use a new enum value in the transaction that adds it, and all migrations run in one transaction: no
-- statement here, or in a later migration, may write or compare 'CANCELLED'.
ALTER TYPE "public"."leave_status" ADD VALUE IF NOT EXISTS 'CANCELLED';--> statement-breakpoint
CREATE TABLE "attendance_corrections" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"date" text NOT NULL,
	"requested_check_in_at" timestamp with time zone,
	"requested_check_out_at" timestamp with time zone,
	"requested_status" text,
	"reason" text NOT NULL,
	"requested_by" text,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"decided_by" text,
	"decided_at" timestamp with time zone,
	"decision_note" text,
	"before" jsonb,
	"after" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attendance_corrections_date_format" CHECK ("attendance_corrections"."date" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
	CONSTRAINT "attendance_corrections_status_check" CHECK ("attendance_corrections"."status" IN ('PENDING', 'APPROVED', 'REJECTED', 'WITHDRAWN')),
	CONSTRAINT "attendance_corrections_requested_status_check" CHECK ("attendance_corrections"."requested_status" IS NULL OR "attendance_corrections"."requested_status" IN ('PRESENT', 'HALF_DAY', 'ABSENT'))
);
--> statement-breakpoint
ALTER TABLE "attendance_corrections" ADD CONSTRAINT "attendance_corrections_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_corrections" ADD CONSTRAINT "attendance_corrections_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_corrections" ADD CONSTRAINT "attendance_corrections_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "attendance_corrections_user_id_date_idx" ON "attendance_corrections" USING btree ("user_id","date");--> statement-breakpoint
CREATE INDEX "attendance_corrections_status_idx" ON "attendance_corrections" USING btree ("status");--> statement-breakpoint
CREATE INDEX "attendance_corrections_requested_by_idx" ON "attendance_corrections" USING btree ("requested_by");--> statement-breakpoint
CREATE INDEX "attendance_corrections_decided_by_idx" ON "attendance_corrections" USING btree ("decided_by");--> statement-breakpoint
CREATE UNIQUE INDEX "attendance_corrections_one_pending_idx" ON "attendance_corrections" USING btree ("user_id","date") WHERE "attendance_corrections"."status" = 'PENDING';