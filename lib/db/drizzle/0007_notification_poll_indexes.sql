DROP INDEX "notifications_user_id_idx";--> statement-breakpoint
DROP INDEX "notifications_is_read_idx";--> statement-breakpoint
CREATE INDEX "notifications_user_id_created_at_idx" ON "notifications" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "notifications_user_id_unread_idx" ON "notifications" USING btree ("user_id") WHERE "notifications"."is_read" = false AND "notifications"."read_at" IS NULL;