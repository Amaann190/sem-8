-- D-23: files stored as base64 in Postgres move to the upload disk (`npm run files:migrate`). stored_files.data may be
-- NULL once moved; url/sha256/migrated_at record where the file went and its hash. B-57: the Telegram polling offset
-- is kept on the settings row. Idempotent.
ALTER TABLE "stored_files" ALTER COLUMN "data" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "stored_files" ADD COLUMN IF NOT EXISTS "url" text;--> statement-breakpoint
ALTER TABLE "stored_files" ADD COLUMN IF NOT EXISTS "sha256" text;--> statement-breakpoint
ALTER TABLE "stored_files" ADD COLUMN IF NOT EXISTS "migrated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "agency_settings" ADD COLUMN IF NOT EXISTS "telegram_update_offset" bigint;
