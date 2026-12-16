-- Schema of a database created by the ORIGINAL upstream code (commit fbead47), as it ran in production:
--   part 1: `drizzle-kit push` of lib/db/src/schema at fbead47 (this is the SQL drizzle-kit generate emits for that
--           schema, which is what push executes);
--   part 2: the "self-healing" block at the bottom of lib/db/src/index.ts (fbead47);
--   part 3: the runtime DDL of artifacts/api-server/src/lib/bootstrap.ts ensureSubprojectsTable() (fbead47), one
--           statement per entry, in order. The old code ran each statement separately and only logged failures.
-- Used by tests/integration/migrations-converge.test.ts. Statements are separated by the drizzle breakpoint marker.
CREATE TYPE "public"."leave_status" AS ENUM('PENDING', 'APPROVED', 'REJECTED');--> statement-breakpoint
CREATE TYPE "public"."leave_type" AS ENUM('CASUAL', 'SICK', 'EARNED', 'UNPAID');--> statement-breakpoint
CREATE TABLE "activity_logs" (
	"id" text PRIMARY KEY NOT NULL,
	"client_id" text,
	"type" text NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"metadata" text,
	"created_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "ai_action_batch_items" (
	"id" text PRIMARY KEY NOT NULL,
	"batch_id" text NOT NULL,
	"item_type" text DEFAULT 'CREATE_TASK' NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"deliverable_type" text,
	"recommended_assignee_id" text,
	"approved_assignee_id" text,
	"match_score" real DEFAULT 0,
	"match_reasons" jsonb DEFAULT '{}'::jsonb,
	"due_date" text,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"created_task_id" text,
	"error_message" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ai_action_batches" (
	"id" text PRIMARY KEY NOT NULL,
	"batch_code" text NOT NULL,
	"conversation_id" text,
	"client_id" text,
	"project_id" text,
	"shoot_id" text,
	"title" text NOT NULL,
	"summary" text,
	"status" text DEFAULT 'PENDING_APPROVAL' NOT NULL,
	"proposed_by_user_id" text,
	"approved_by_user_id" text,
	"rejected_reason" text,
	"shadow_mode" boolean DEFAULT false NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"idempotency_key" text,
	"execution_summary" jsonb DEFAULT '{}'::jsonb,
	"executed_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "ai_action_batches_idempotency_key_unique" UNIQUE("idempotency_key")
);
--> statement-breakpoint
CREATE TABLE "ai_conversations" (
	"id" text PRIMARY KEY NOT NULL,
	"channel" text DEFAULT 'DASHBOARD' NOT NULL,
	"external_chat_id" text,
	"user_id" text,
	"active_client_id" text,
	"active_project_id" text,
	"active_shoot_id" text,
	"context_summary" text,
	"last_message_at" timestamp DEFAULT now() NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ai_employee_profiles" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"specializations" jsonb DEFAULT '[]'::jsonb,
	"style_tags" jsonb DEFAULT '[]'::jsonb,
	"preferred_software" jsonb DEFAULT '[]'::jsonb,
	"avg_turnaround_hours" real DEFAULT 0,
	"revision_rate_pct" real DEFAULT 0,
	"quality_score" real DEFAULT 0,
	"deadline_reliability_pct" real DEFAULT 0,
	"approved_samples_count" integer DEFAULT 0 NOT NULL,
	"evidence_summary" jsonb DEFAULT '{}'::jsonb,
	"last_computed_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "ai_employee_profiles_user_id_unique" UNIQUE("user_id")
);
--> statement-breakpoint
CREATE TABLE "ai_executions" (
	"id" text PRIMARY KEY NOT NULL,
	"batch_id" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"status" text DEFAULT 'RUNNING' NOT NULL,
	"attempts" integer DEFAULT 1 NOT NULL,
	"actor_id" text,
	"created_task_ids" jsonb DEFAULT '[]'::jsonb,
	"error_message" text,
	"started_at" timestamp DEFAULT now() NOT NULL,
	"completed_at" timestamp,
	CONSTRAINT "ai_executions_idempotency_key_unique" UNIQUE("idempotency_key")
);
--> statement-breakpoint
CREATE TABLE "ai_memory" (
	"id" text PRIMARY KEY NOT NULL,
	"source_type" text NOT NULL,
	"source_id" text,
	"client_id" text,
	"title" text NOT NULL,
	"content" text NOT NULL,
	"tags" jsonb DEFAULT '[]'::jsonb,
	"created_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ai_messages" (
	"id" text PRIMARY KEY NOT NULL,
	"conversation_id" text NOT NULL,
	"role" text NOT NULL,
	"content" text NOT NULL,
	"intent" text,
	"extracted_payload" jsonb DEFAULT '{}'::jsonb,
	"model_used" text,
	"provider_used" text,
	"latency_ms" integer,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ai_settings" (
	"id" text PRIMARY KEY DEFAULT 'default' NOT NULL,
	"kill_switch_enabled" boolean DEFAULT false NOT NULL,
	"shadow_mode_enabled" boolean DEFAULT false NOT NULL,
	"provider" text DEFAULT 'ollama' NOT NULL,
	"active_model" text DEFAULT 'qwen3.5:9b' NOT NULL,
	"fast_model" text DEFAULT 'qwen3.5:4b' NOT NULL,
	"max_concurrent_requests" integer DEFAULT 1 NOT NULL,
	"default_context_tokens" integer DEFAULT 8192 NOT NULL,
	"paid_fallback_enabled" boolean DEFAULT false NOT NULL,
	"weight_style" integer DEFAULT 30 NOT NULL,
	"weight_workload" integer DEFAULT 25 NOT NULL,
	"weight_quality" integer DEFAULT 20 NOT NULL,
	"weight_reliability" integer DEFAULT 15 NOT NULL,
	"weight_familiarity" integer DEFAULT 10 NOT NULL,
	"updated_by" text,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ai_workflow_rules" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"trigger_event" text NOT NULL,
	"condition_text" text NOT NULL,
	"action_text" text NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "approval_requests" (
	"id" text PRIMARY KEY NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" text NOT NULL,
	"title" text NOT NULL,
	"requester_id" text NOT NULL,
	"approver_id" text,
	"delegated_to_id" text,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"decision_comment" text,
	"decided_by" text,
	"decided_at" timestamp,
	"due_date" text,
	"version" integer DEFAULT 1 NOT NULL,
	"idempotency_key" text,
	"metadata" jsonb DEFAULT '{}'::jsonb,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "approval_requests_idempotency_key_unique" UNIQUE("idempotency_key")
);
--> statement-breakpoint
CREATE TABLE "workflow_outbox" (
	"id" text PRIMARY KEY NOT NULL,
	"event_type" text NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"idempotency_key" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"processed_at" timestamp,
	CONSTRAINT "workflow_outbox_idempotency_key_unique" UNIQUE("idempotency_key")
);
--> statement-breakpoint
CREATE TABLE "attendance" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"check_in_at" timestamp,
	"check_out_at" timestamp,
	"break_start_at" timestamp,
	"break_end_at" timestamp,
	"break_duration_min" integer DEFAULT 0 NOT NULL,
	"break_status" text DEFAULT 'IDLE' NOT NULL,
	"is_late" boolean DEFAULT false NOT NULL,
	"overtime_min" integer DEFAULT 0 NOT NULL,
	"overtime_check_in_at" timestamp,
	"overtime_check_out_at" timestamp,
	"status" text DEFAULT 'PRESENT' NOT NULL,
	"work_mode" text DEFAULT 'WFO',
	"location_note" text,
	"date" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "audit_logs" (
	"id" text PRIMARY KEY NOT NULL,
	"admin_user_id" text NOT NULL,
	"admin_user_name" text,
	"target_user_id" text NOT NULL,
	"target_user_name" text,
	"action" text NOT NULL,
	"permissions_added" jsonb DEFAULT '[]'::jsonb,
	"permissions_removed" jsonb DEFAULT '[]'::jsonb,
	"reason" text,
	"details" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "clients" (
	"id" text PRIMARY KEY NOT NULL,
	"company_name" text NOT NULL,
	"contact_person" text,
	"phone" text,
	"email" text,
	"category" text DEFAULT 'RETAINER',
	"health" text DEFAULT 'GREEN',
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"status_changed_at" timestamp DEFAULT now() NOT NULL,
	"closed_at" timestamp,
	"close_reason" text,
	"target_revival_date" text,
	"revived_at" timestamp,
	"contract_notes" text,
	"payment_behavior" text DEFAULT 'ON_TIME',
	"grace_period_days" text DEFAULT '7',
	"delay_count" text DEFAULT '0',
	"notes" text,
	"service_type" text,
	"service_details" text,
	"social_handles" text,
	"website_url" text,
	"content_frequency" text,
	"target_audience" text,
	"platforms" text,
	"social_goals" text,
	"content_types" text,
	"website_type" text,
	"website_features" text,
	"cms_preference" text,
	"budget_range" text,
	"logo_url" text,
	"onboarding_date" text,
	"assigned_to" text,
	"monthly_retainer" real DEFAULT 0,
	"deliverable_quotas" jsonb DEFAULT '[]'::jsonb,
	"brand_kit" jsonb DEFAULT '{}'::jsonb,
	"portal_token" text,
	"gstin" text,
	"state" text,
	"billing_address" text,
	"city" text,
	"postal_code" text,
	"pan_number" text,
	"shipping_address" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"created_by" text,
	"updated_by" text,
	"deleted_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "comments" (
	"id" text PRIMARY KEY NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" text NOT NULL,
	"user_id" text NOT NULL,
	"comment_text" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"created_by" text,
	"updated_by" text,
	"deleted_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "client_calendar_shares" (
	"id" text PRIMARY KEY NOT NULL,
	"client_id" text NOT NULL,
	"share_token" text NOT NULL,
	"label" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"expires_at" timestamp,
	"is_revoked" text DEFAULT 'false',
	CONSTRAINT "client_calendar_shares_share_token_unique" UNIQUE("share_token")
);
--> statement-breakpoint
CREATE TABLE "client_social_accounts" (
	"id" text PRIMARY KEY NOT NULL,
	"client_id" text NOT NULL,
	"platform" text NOT NULL,
	"handle" text,
	"page_id" text,
	"profile_url" text,
	"access_token" text,
	"is_active" text DEFAULT 'true',
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "content_posts" (
	"id" text PRIMARY KEY NOT NULL,
	"platform" text DEFAULT 'INSTAGRAM',
	"content_type" text DEFAULT 'POST',
	"status" text DEFAULT 'IDEA',
	"caption" text,
	"scheduled_at" text,
	"shoot_date" text,
	"task_due_date" text,
	"client_id" text,
	"reference_url" text,
	"assets_link" text,
	"description" text,
	"script" text,
	"ideation" text,
	"format" text,
	"needs_revision" text DEFAULT 'false',
	"reference_links" json DEFAULT '[]'::json,
	"custom_properties" json,
	"comments" json,
	"title" text,
	"approval_status" text DEFAULT 'PENDING',
	"approved_by" text,
	"approved_at" timestamp,
	"rejection_note" text,
	"media_urls" json,
	"assignee_id" text,
	"linked_task_id" text,
	"asset_versions" json DEFAULT '[]'::json,
	"ideation_assigned_to" text,
	"videographer_id" text,
	"editor_id" text,
	"approver_id" text,
	"current_owner_id" text,
	"concept_hook" text,
	"script_body" text,
	"script_scenes" json DEFAULT '[]'::json,
	"trending_audio_url" text,
	"shot_list" json DEFAULT '[]'::json,
	"shoot_location" text,
	"shoot_time_slot" text,
	"shoot_equipment_props" json DEFAULT '[]'::json,
	"raw_footage_url" text,
	"shoot_completed_at" timestamp,
	"videographer_notes" text,
	"media_files" json DEFAULT '[]'::json,
	"cover_image_url" text,
	"qc_checklist" json DEFAULT '{}'::json,
	"internal_approval_status" text DEFAULT 'PENDING',
	"internal_approved_by" text,
	"internal_approved_at" timestamp,
	"is_fast_track" text DEFAULT 'false',
	"idea_id" text,
	"copywriter_id" text,
	"designer_id" text,
	"publisher_id" text,
	"client_approval_status" text DEFAULT 'NOT_REQUIRED',
	"client_approved_by" text,
	"client_approved_at" timestamp,
	"final_upload_status" text DEFAULT 'PENDING',
	"final_file_name" text,
	"final_file_type" text,
	"final_file_version" text,
	"final_uploaded_by" text,
	"final_uploaded_at" timestamp,
	"final_storage_location" text,
	"publishing_status" text DEFAULT 'NOT_ASSIGNED',
	"published_platform" text,
	"published_account" text,
	"published_url" text,
	"platform_post_id" text,
	"publication_proof_url" text,
	"published_by" text,
	"published_at" timestamp,
	"verification_status" text DEFAULT 'UNVERIFIED',
	"verified_by" text,
	"verified_at" timestamp,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "creative_file_comments" (
	"id" text PRIMARY KEY NOT NULL,
	"version_id" text NOT NULL,
	"content_post_id" text NOT NULL,
	"user_id" text,
	"comment" text NOT NULL,
	"timestamp_sec" integer,
	"coord_x" integer,
	"coord_y" integer,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "creative_versions" (
	"id" text PRIMARY KEY NOT NULL,
	"content_post_id" text NOT NULL,
	"version_number" integer DEFAULT 1 NOT NULL,
	"stage" text DEFAULT 'DRAFT' NOT NULL,
	"file_url" text NOT NULL,
	"file_name" text,
	"file_type" text,
	"thumbnail_url" text,
	"source_file_url" text,
	"uploaded_by" text,
	"note" text,
	"approval_status" text DEFAULT 'PENDING' NOT NULL,
	"is_invalidated" boolean DEFAULT false NOT NULL,
	"invalidated_reason" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "daily_ops_delivery_logs" (
	"id" text PRIMARY KEY NOT NULL,
	"report_id" text NOT NULL,
	"recipient_id" text,
	"recipient_name" text NOT NULL,
	"channel" text NOT NULL,
	"destination" text NOT NULL,
	"message_type" text NOT NULL,
	"dedupe_key" text NOT NULL,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 3 NOT NULL,
	"provider_message_id" text,
	"error_message" text,
	"next_retry_at" timestamp,
	"sent_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "daily_ops_recipients" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text,
	"name" text NOT NULL,
	"role_label" text DEFAULT 'MANAGER' NOT NULL,
	"channel" text DEFAULT 'TELEGRAM' NOT NULL,
	"telegram_chat_id" text,
	"whatsapp_phone" text,
	"receive_consolidated" boolean DEFAULT true NOT NULL,
	"receive_employee_reports" boolean DEFAULT true NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "daily_ops_reports" (
	"id" text PRIMARY KEY NOT NULL,
	"reporting_date" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"is_latest" boolean DEFAULT true NOT NULL,
	"supersedes_report_id" text,
	"correction_reason" text,
	"timezone" text DEFAULT 'Asia/Kolkata' NOT NULL,
	"cutoff_timestamp" timestamp NOT NULL,
	"trigger_type" text DEFAULT 'SCHEDULED' NOT NULL,
	"agency_metrics" jsonb NOT NULL,
	"employee_metrics" jsonb NOT NULL,
	"client_metrics" jsonb NOT NULL,
	"consolidated_text" text NOT NULL,
	"employee_reports" jsonb NOT NULL,
	"ai_summary" text,
	"source_metadata" jsonb NOT NULL,
	"delivery_status" text DEFAULT 'PENDING' NOT NULL,
	"generated_by" text,
	"generated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "daily_ops_settings" (
	"id" text PRIMARY KEY DEFAULT 'default' NOT NULL,
	"timezone" text DEFAULT 'Asia/Kolkata' NOT NULL,
	"cutoff_time" text DEFAULT '19:00' NOT NULL,
	"scheduler_enabled" boolean DEFAULT true NOT NULL,
	"whatsapp_enabled" boolean DEFAULT false NOT NULL,
	"telegram_enabled" boolean DEFAULT true NOT NULL,
	"send_individual_to_employees" boolean DEFAULT false NOT NULL,
	"ai_summary_enabled" boolean DEFAULT false NOT NULL,
	"whatsapp_template_name" text DEFAULT 'daily_ops_report',
	"whatsapp_template_lang" text DEFAULT 'en',
	"updated_by" text,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scheduler_locks" (
	"lock_name" text PRIMARY KEY NOT NULL,
	"locked_by" text NOT NULL,
	"locked_at" timestamp DEFAULT now() NOT NULL,
	"expires_at" timestamp NOT NULL,
	"last_run_key" text
);
--> statement-breakpoint
CREATE TABLE "task_events" (
	"id" text PRIMARY KEY NOT NULL,
	"task_id" text NOT NULL,
	"event_type" text NOT NULL,
	"actor_id" text,
	"actor_name" text,
	"from_status" text,
	"to_status" text,
	"from_assignee_id" text,
	"to_assignee_id" text,
	"completed_by" text,
	"metadata" jsonb DEFAULT '{}'::jsonb,
	"idempotency_key" text,
	"occurred_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "monthly_delivery_snapshots" (
	"id" text PRIMARY KEY NOT NULL,
	"client_id" text,
	"month" text NOT NULL,
	"snapshot_json" jsonb NOT NULL,
	"generated_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "employees" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"employee_code" text,
	"designation" text,
	"joining_date" timestamp,
	"salary" real,
	"manager_id" text,
	"emergency_contact" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"created_by" text,
	"updated_by" text,
	"deleted_at" timestamp,
	CONSTRAINT "employees_employee_code_unique" UNIQUE("employee_code")
);
--> statement-breakpoint
CREATE TABLE "file_attachments" (
	"id" text PRIMARY KEY NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" text NOT NULL,
	"filename" text NOT NULL,
	"url" text NOT NULL,
	"uploaded_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"created_by" text,
	"updated_by" text,
	"deleted_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "client_lifecycle_events" (
	"id" text PRIMARY KEY NOT NULL,
	"client_id" text NOT NULL,
	"from_status" text,
	"to_status" text NOT NULL,
	"effective_date" text NOT NULL,
	"reason" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"created_by" text
);
--> statement-breakpoint
CREATE TABLE "employee_expenses" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"vendor_id" text,
	"client_id" text,
	"project_id" text,
	"category" text NOT NULL,
	"description" text NOT NULL,
	"spend_date" text NOT NULL,
	"vendor_name" text,
	"vendor_gstin" text,
	"amount" numeric(14, 2) NOT NULL,
	"taxable_amount" numeric(14, 2) DEFAULT '0' NOT NULL,
	"tax_percent" numeric(6, 3) DEFAULT '0' NOT NULL,
	"tax_amount" numeric(14, 2) DEFAULT '0' NOT NULL,
	"gst_type" text DEFAULT 'CGST_SGST' NOT NULL,
	"itc_eligible" boolean DEFAULT false NOT NULL,
	"reimbursable" boolean DEFAULT true NOT NULL,
	"receipt_reference" text,
	"status" text DEFAULT 'SUBMITTED' NOT NULL,
	"rejection_reason" text,
	"approved_by" text,
	"approved_at" timestamp,
	"reimbursed_at" timestamp,
	"notes" text,
	"submitted_at" timestamp DEFAULT now() NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "finance_sequences" (
	"id" text PRIMARY KEY NOT NULL,
	"last_value" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "proforma_invoices" (
	"id" text PRIMARY KEY NOT NULL,
	"number" text NOT NULL,
	"client_id" text,
	"client_name" text,
	"status" text DEFAULT 'DRAFT' NOT NULL,
	"invoice_date" text NOT NULL,
	"valid_until" text,
	"currency" text DEFAULT 'INR' NOT NULL,
	"company_gstin" text,
	"company_state" text,
	"client_gstin" text,
	"client_state" text,
	"place_of_supply_state" text,
	"gst_type" text DEFAULT 'CGST_SGST' NOT NULL,
	"subtotal" numeric(14, 2) DEFAULT '0' NOT NULL,
	"discount" numeric(14, 2) DEFAULT '0' NOT NULL,
	"tax_amount" numeric(14, 2) DEFAULT '0' NOT NULL,
	"cgst_amount" numeric(14, 2) DEFAULT '0' NOT NULL,
	"sgst_amount" numeric(14, 2) DEFAULT '0' NOT NULL,
	"igst_amount" numeric(14, 2) DEFAULT '0' NOT NULL,
	"total" numeric(14, 2) DEFAULT '0' NOT NULL,
	"line_items" json DEFAULT '[]'::json NOT NULL,
	"notes" text,
	"terms_and_conditions" text,
	"bank_details" json,
	"converted_invoice_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"created_by" text,
	"updated_by" text
);
--> statement-breakpoint
CREATE TABLE "supplier_bill_payments" (
	"id" text PRIMARY KEY NOT NULL,
	"supplier_bill_id" text NOT NULL,
	"amount" numeric(14, 2) NOT NULL,
	"payment_date" text NOT NULL,
	"payment_method" text,
	"reference_number" text,
	"status" text DEFAULT 'SUCCESS' NOT NULL,
	"notes" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"created_by" text
);
--> statement-breakpoint
CREATE TABLE "supplier_bills" (
	"id" text PRIMARY KEY NOT NULL,
	"number" text NOT NULL,
	"vendor_id" text NOT NULL,
	"purchase_order_id" text,
	"vendor_invoice_number" text NOT NULL,
	"bill_date" text NOT NULL,
	"received_date" text,
	"due_date" text,
	"status" text DEFAULT 'SUBMITTED' NOT NULL,
	"vendor_name_snapshot" text NOT NULL,
	"vendor_gstin" text,
	"company_gstin" text,
	"place_of_supply_state" text,
	"gst_type" text DEFAULT 'CGST_SGST' NOT NULL,
	"subtotal" numeric(14, 2) DEFAULT '0' NOT NULL,
	"discount" numeric(14, 2) DEFAULT '0' NOT NULL,
	"tax_amount" numeric(14, 2) DEFAULT '0' NOT NULL,
	"cgst_amount" numeric(14, 2) DEFAULT '0' NOT NULL,
	"sgst_amount" numeric(14, 2) DEFAULT '0' NOT NULL,
	"igst_amount" numeric(14, 2) DEFAULT '0' NOT NULL,
	"total" numeric(14, 2) DEFAULT '0' NOT NULL,
	"itc_eligible" boolean DEFAULT false NOT NULL,
	"line_items" json DEFAULT '[]'::json NOT NULL,
	"notes" text,
	"approved_by" text,
	"approved_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"created_by" text
);
--> statement-breakpoint
CREATE TABLE "holidays" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"date" text NOT NULL,
	"type" text DEFAULT 'NATIONAL' NOT NULL,
	"is_paid" boolean DEFAULT true NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "content_ideas" (
	"id" text PRIMARY KEY NOT NULL,
	"client_id" text NOT NULL,
	"plan_id" text,
	"campaign_name" text,
	"month" text NOT NULL,
	"proposed_date" text,
	"content_type" text DEFAULT 'REEL' NOT NULL,
	"content_pillar" text,
	"title" text NOT NULL,
	"main_concept" text,
	"creative_direction" text,
	"objective" text,
	"target_audience" text,
	"hook" text,
	"outline" text,
	"caption_direction" text,
	"cta" text,
	"required_assets" text,
	"complexity" text DEFAULT 'MEDIUM' NOT NULL,
	"assigned_ideator_id" text,
	"reviewer_id" text,
	"status" text DEFAULT 'DRAFT' NOT NULL,
	"submission_date" timestamp,
	"approved_at" timestamp,
	"approved_by" text,
	"rejection_reason" text,
	"reviewer_comments" text,
	"reopen_reason" text,
	"revision_count" integer DEFAULT 0 NOT NULL,
	"linked_content_post_id" text,
	"linked_task_id" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "idea_references" (
	"id" text PRIMARY KEY NOT NULL,
	"idea_id" text NOT NULL,
	"type" text DEFAULT 'URL' NOT NULL,
	"title" text,
	"url" text,
	"file_url" text,
	"notes" text,
	"added_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "monthly_content_plans" (
	"id" text PRIMARY KEY NOT NULL,
	"client_id" text NOT NULL,
	"month" text NOT NULL,
	"targets" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"notes" text,
	"created_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agency_settings" (
	"id" text PRIMARY KEY DEFAULT 'default' NOT NULL,
	"agency_name" text DEFAULT 'AGENCY OS' NOT NULL,
	"email" text,
	"phone" text,
	"address" text,
	"website" text,
	"primary_color" text DEFAULT '#6366f1' NOT NULL,
	"currency" text DEFAULT 'INR' NOT NULL,
	"tax_label" text DEFAULT 'GST' NOT NULL,
	"tax_percent" real DEFAULT 18 NOT NULL,
	"gst_registered" integer DEFAULT 1 NOT NULL,
	"gstin" text,
	"gst_registration_state" text DEFAULT 'Maharashtra' NOT NULL,
	"business_pan" text,
	"financial_year_start_month" integer DEFAULT 4 NOT NULL,
	"logo_url" text,
	"work_day_start" text DEFAULT '09:00' NOT NULL,
	"work_day_end" text DEFAULT '18:00' NOT NULL,
	"working_days" text DEFAULT '1,2,3,4,5' NOT NULL,
	"grace_period_min" integer DEFAULT 30 NOT NULL,
	"half_day_cutoff_time" text DEFAULT '12:00' NOT NULL,
	"absent_cutoff_time" text DEFAULT '11:00' NOT NULL,
	"updated_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "invoice_items" (
	"id" text PRIMARY KEY NOT NULL,
	"invoice_id" text NOT NULL,
	"description" text NOT NULL,
	"hsn_sac" text,
	"qty" real NOT NULL,
	"unit_price" real NOT NULL,
	"tax_percent" real DEFAULT 18,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"created_by" text,
	"updated_by" text,
	"deleted_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "invoices" (
	"id" text PRIMARY KEY NOT NULL,
	"number" text,
	"invoice_type" text DEFAULT 'TAX_INVOICE',
	"original_proforma_number" text,
	"proforma_converted_at" timestamp,
	"client_id" text,
	"status" text DEFAULT 'DRAFT',
	"payment_status" text DEFAULT 'PENDING',
	"delayed_days" real DEFAULT 0,
	"payment_notes" text,
	"invoice_date" text,
	"due_date" text,
	"logo_url" text,
	"business_name" text,
	"business_phone" text,
	"business_email" text,
	"business_pan" text,
	"company_gstin" text,
	"business_address" text,
	"business_city" text,
	"business_postal_code" text,
	"business_state" text,
	"client_gstin" text,
	"client_phone" text,
	"client_email" text,
	"client_pan" text,
	"billing_address" text,
	"client_city" text,
	"client_postal_code" text,
	"client_state" text,
	"shipping_address" text,
	"currency" text DEFAULT 'INR',
	"gst_type" text DEFAULT 'CGST_SGST',
	"subtotal" real DEFAULT 0,
	"tax_amount" real DEFAULT 0,
	"cgst_amount" real DEFAULT 0,
	"sgst_amount" real DEFAULT 0,
	"igst_amount" real DEFAULT 0,
	"discount" real DEFAULT 0,
	"discount_type" text DEFAULT 'FIXED',
	"total" real DEFAULT 0,
	"notes" text,
	"terms_and_conditions" text,
	"signature_url" text,
	"bank_details" json,
	"line_items" json,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"created_by" text,
	"updated_by" text,
	"deleted_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "leads" (
	"id" text PRIMARY KEY NOT NULL,
	"title" text NOT NULL,
	"stage" text DEFAULT 'LEAD' NOT NULL,
	"company_name" text,
	"contact_name" text,
	"email" text,
	"phone" text,
	"value" real,
	"probability" integer DEFAULT 0,
	"expected_close_date" timestamp,
	"source" text,
	"description" text,
	"notes" text,
	"next_call_date" timestamp,
	"stage_changed_at" timestamp DEFAULT now(),
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"created_by" text,
	"updated_by" text,
	"deleted_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "leave_balances" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"year" integer NOT NULL,
	"casual_total" integer DEFAULT 12,
	"casual_used" integer DEFAULT 0,
	"sick_total" integer DEFAULT 6,
	"sick_used" integer DEFAULT 0,
	"earned_total" integer DEFAULT 15,
	"earned_used" integer DEFAULT 0,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "leave_requests" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"type" "leave_type" NOT NULL,
	"start_date" text NOT NULL,
	"end_date" text NOT NULL,
	"reason" text,
	"status" "leave_status" DEFAULT 'PENDING' NOT NULL,
	"reviewed_by" text,
	"created_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "meeting_attendees" (
	"id" text PRIMARY KEY NOT NULL,
	"meeting_id" text NOT NULL,
	"user_id" text,
	"email" text,
	"name" text,
	"status" text DEFAULT 'ACCEPTED'
);
--> statement-breakpoint
CREATE TABLE "meetings" (
	"id" text PRIMARY KEY NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"meeting_link" text,
	"start_time" timestamp NOT NULL,
	"end_time" timestamp NOT NULL,
	"duration_minutes" integer DEFAULT 30,
	"location" text,
	"status" text DEFAULT 'SCHEDULED',
	"organizer_id" text,
	"client_id" text,
	"project_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"created_by" text,
	"updated_by" text,
	"deleted_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"sender_id" text,
	"type" text DEFAULT 'SYSTEM' NOT NULL,
	"priority" text DEFAULT 'LOW' NOT NULL,
	"title" text NOT NULL,
	"message" text NOT NULL,
	"action" text,
	"action_url" text,
	"reference_id" text,
	"reference_type" text,
	"metadata" jsonb,
	"is_read" boolean DEFAULT false NOT NULL,
	"read_at" timestamp,
	"expires_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"created_by" text,
	"updated_by" text,
	"deleted_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "payments" (
	"id" text PRIMARY KEY NOT NULL,
	"invoice_id" text NOT NULL,
	"amount" real NOT NULL,
	"tds_amount" real DEFAULT 0,
	"payment_date" timestamp DEFAULT now() NOT NULL,
	"payment_method" text,
	"reference_number" text,
	"status" text DEFAULT 'SUCCESS' NOT NULL,
	"notes" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"created_by" text,
	"updated_by" text,
	"deleted_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "permissions" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"code" text NOT NULL,
	"module" text DEFAULT 'general' NOT NULL,
	"action" text DEFAULT 'view' NOT NULL,
	"description" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"created_by" text,
	"updated_by" text,
	"deleted_at" timestamp,
	CONSTRAINT "permissions_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "project_requests" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"requested_by" text NOT NULL,
	"request_type" text NOT NULL,
	"title" text,
	"description" text NOT NULL,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"admin_notes" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "projects" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"status" text DEFAULT 'NOT_STARTED',
	"priority" text DEFAULT 'MEDIUM',
	"client_id" text,
	"start_date" timestamp,
	"due_date" timestamp,
	"description" text,
	"started_at" timestamp,
	"completed_at" timestamp,
	"completion_notes" text,
	"completion_percentage" integer DEFAULT 0,
	"activity_timeline" jsonb DEFAULT '[]'::jsonb,
	"assigned_to" text,
	"co_assignees" jsonb DEFAULT '[]'::jsonb,
	"assignment_status" text,
	"assignment_description" text,
	"rejection_reason" text,
	"assignment_action_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"created_by" text,
	"updated_by" text,
	"deleted_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "proposal_items" (
	"id" text PRIMARY KEY NOT NULL,
	"proposal_id" text NOT NULL,
	"description" text NOT NULL,
	"qty" real NOT NULL,
	"unit_price" real NOT NULL,
	"total_price" real NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"created_by" text,
	"updated_by" text,
	"deleted_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "proposals" (
	"id" text PRIMARY KEY NOT NULL,
	"title" text,
	"client_id" text,
	"status" text DEFAULT 'DRAFT',
	"template" text,
	"value" real,
	"valid_until" text,
	"scope" text,
	"deliverables" text,
	"timeline" text,
	"notes" text,
	"share_token" text,
	"pricing_tiers" jsonb DEFAULT '[]'::jsonb,
	"optional_add_ons" jsonb DEFAULT '[]'::jsonb,
	"selected_tier_id" text,
	"selected_add_on_ids" jsonb DEFAULT '[]'::jsonb,
	"signature_name" text,
	"signed_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"created_by" text,
	"updated_by" text,
	"deleted_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "purchase_order_items" (
	"id" text PRIMARY KEY NOT NULL,
	"purchase_order_id" text NOT NULL,
	"description" text NOT NULL,
	"hsn_sac" text,
	"qty" real NOT NULL,
	"unit_price" real NOT NULL,
	"tax_percent" real DEFAULT 18,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"created_by" text,
	"updated_by" text,
	"deleted_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "purchase_orders" (
	"id" text PRIMARY KEY NOT NULL,
	"number" text,
	"client_id" text,
	"vendor_id" text,
	"status" text DEFAULT 'DRAFT',
	"order_date" text,
	"delivery_date" text,
	"company_gstin" text,
	"vendor_gstin" text,
	"billing_address" text,
	"shipping_address" text,
	"subtotal" real DEFAULT 0,
	"tax_amount" real DEFAULT 0,
	"cgst_amount" real DEFAULT 0,
	"sgst_amount" real DEFAULT 0,
	"igst_amount" real DEFAULT 0,
	"total" real DEFAULT 0,
	"receipt_number" text,
	"receipt_url" text,
	"receipt_date" text,
	"itc_eligible" text DEFAULT 'true',
	"payment_mode" text,
	"vendor_name_snapshot" text,
	"notes" text,
	"terms_and_conditions" text,
	"line_items" json,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"created_by" text,
	"updated_by" text,
	"deleted_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "quotation_items" (
	"id" text PRIMARY KEY NOT NULL,
	"quotation_id" text NOT NULL,
	"item_name" text,
	"description" text,
	"hsn_sac" text,
	"qty" real NOT NULL,
	"unit_price" real NOT NULL,
	"tax_percent" real DEFAULT 18,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"created_by" text,
	"updated_by" text,
	"deleted_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "quotations" (
	"id" text PRIMARY KEY NOT NULL,
	"number" text,
	"is_proforma" text DEFAULT 'false',
	"proforma_number" text,
	"client_id" text,
	"status" text DEFAULT 'DRAFT',
	"quotation_date" text,
	"valid_until" text,
	"due_date" text,
	"currency" text DEFAULT 'INR',
	"company_name" text,
	"company_phone" text,
	"company_gstin" text,
	"company_address" text,
	"company_city" text,
	"company_postal" text,
	"company_state" text,
	"company_email" text,
	"company_pan" text,
	"logo_url" text,
	"client_name" text,
	"client_phone" text,
	"client_gstin" text,
	"client_address" text,
	"client_city" text,
	"client_postal" text,
	"client_state" text,
	"client_email" text,
	"client_pan" text,
	"billing_address" text,
	"shipping_address" text,
	"subtotal" real DEFAULT 0,
	"tax_amount" real DEFAULT 0,
	"discount" real DEFAULT 0,
	"discount_type" text DEFAULT 'AMOUNT',
	"total" real DEFAULT 0,
	"notes" text,
	"terms_and_conditions" text,
	"signature_text" text,
	"bank_details" json,
	"line_items" json,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"created_by" text,
	"updated_by" text,
	"deleted_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "role_permissions" (
	"role_id" text NOT NULL,
	"permission_id" text NOT NULL,
	"scope" text DEFAULT 'ORG' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"created_by" text,
	CONSTRAINT "role_permissions_role_id_permission_id_pk" PRIMARY KEY("role_id","permission_id")
);
--> statement-breakpoint
CREATE TABLE "roles" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"is_system" boolean DEFAULT false NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"created_by" text,
	"updated_by" text,
	"deleted_at" timestamp,
	CONSTRAINT "roles_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "shoots" (
	"id" text PRIMARY KEY NOT NULL,
	"title" text NOT NULL,
	"client_id" text,
	"project_id" text,
	"shoot_date" text NOT NULL,
	"start_time" text,
	"end_time" text,
	"location_name" text,
	"google_maps_url" text,
	"status" text DEFAULT 'PLANNED' NOT NULL,
	"crew_assignees" jsonb DEFAULT '[]'::jsonb,
	"equipment_list" jsonb DEFAULT '[]'::jsonb,
	"shot_list" jsonb DEFAULT '[]'::jsonb,
	"call_sheet_notes" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"created_by" text
);
--> statement-breakpoint
CREATE TABLE "subprojects" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"name" text NOT NULL,
	"status" text DEFAULT 'NOT_STARTED',
	"priority" text DEFAULT 'MEDIUM',
	"description" text,
	"objective" text,
	"requirements" text,
	"deliverables" text,
	"notes" text,
	"start_date" timestamp,
	"due_date" timestamp,
	"assigned_to" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"created_by" text,
	"updated_by" text
);
--> statement-breakpoint
CREATE TABLE "task_checklists" (
	"id" text PRIMARY KEY NOT NULL,
	"task_id" text NOT NULL,
	"title" text NOT NULL,
	"is_completed" boolean DEFAULT false NOT NULL,
	"completed_by" text,
	"completed_at" timestamp,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "task_dependencies" (
	"id" text PRIMARY KEY NOT NULL,
	"task_id" text NOT NULL,
	"depends_on_task_id" text NOT NULL,
	"override_reason" text,
	"overridden_by" text,
	"overridden_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tasks" (
	"id" text PRIMARY KEY NOT NULL,
	"title" text NOT NULL,
	"status" text DEFAULT 'TODO',
	"priority" text DEFAULT 'MEDIUM',
	"project_id" text,
	"subproject_id" text,
	"assignee_id" text,
	"start_date" timestamp,
	"due_date" timestamp,
	"description" text,
	"objective" text,
	"requirements" text,
	"deliverables" text,
	"notes" text,
	"parent_id" text,
	"approval_status" text,
	"requested_by" text,
	"approved_by" text,
	"approved_at" timestamp,
	"rejection_reason" text,
	"requested_at" timestamp,
	"co_assignees" jsonb DEFAULT '[]'::jsonb,
	"assignment_note" text,
	"manager_approved_by" text,
	"manager_approved_at" timestamp,
	"reviewer_id" text,
	"estimated_hours" real DEFAULT 0,
	"actual_hours" real DEFAULT 0,
	"reassignment_reason" text,
	"is_recurring" text DEFAULT 'false',
	"recurrence_rule" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"created_by" text,
	"updated_by" text,
	"deleted_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "time_entries" (
	"id" text PRIMARY KEY NOT NULL,
	"task_id" text,
	"project_id" text,
	"user_id" text,
	"started_at" timestamp DEFAULT now() NOT NULL,
	"ended_at" timestamp,
	"duration_min" integer,
	"note" text,
	"is_billable" boolean DEFAULT true,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"created_by" text,
	"updated_by" text,
	"deleted_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "user_hidden_items" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" text NOT NULL,
	"hidden_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user_permission_overrides" (
	"user_id" text NOT NULL,
	"permission_id" text NOT NULL,
	"scope" text DEFAULT 'ORG' NOT NULL,
	"effect" text DEFAULT 'ALLOW' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"created_by" text,
	CONSTRAINT "user_permission_overrides_user_id_permission_id_pk" PRIMARY KEY("user_id","permission_id")
);
--> statement-breakpoint
CREATE TABLE "user_roles" (
	"user_id" text NOT NULL,
	"role_id" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"created_by" text,
	CONSTRAINT "user_roles_user_id_role_id_pk" PRIMARY KEY("user_id","role_id")
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"password_hash" text,
	"role" text DEFAULT 'MANAGER' NOT NULL,
	"system_role" text DEFAULT 'ACCOUNT_MANAGER' NOT NULL,
	"department" text,
	"is_active" boolean DEFAULT true,
	"allowed_modules" jsonb DEFAULT '[]'::jsonb,
	"is_delegated_admin" boolean DEFAULT false,
	"portal_mode" text DEFAULT 'MODE_1',
	"view_all_clients" boolean DEFAULT false,
	"hourly_cost_rate" real DEFAULT 500,
	"monthly_salary" real DEFAULT 0,
	"bank_account_no" text,
	"bank_ifsc" text,
	"pan_number" text,
	"designation" text,
	"token_version" integer DEFAULT 1 NOT NULL,
	"manager_id" text,
	"capacity_hours_per_week" real DEFAULT 40,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"created_by" text,
	"updated_by" text,
	"deleted_at" timestamp,
	CONSTRAINT "users_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "vendors" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"contact_person" text,
	"email" text,
	"phone" text,
	"address" text,
	"city" text,
	"state" text,
	"postal_code" text,
	"gstin" text,
	"pan" text,
	"category" text,
	"vendor_type" text DEFAULT 'VENDOR',
	"instagram_handle" text,
	"youtube_handle" text,
	"niche" text,
	"follower_count" integer DEFAULT 0,
	"engagement_rate" text,
	"commercial_rate_per_reel" real DEFAULT 0,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"created_by" text,
	"updated_by" text,
	"deleted_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "work_report_audit_logs" (
	"id" text PRIMARY KEY NOT NULL,
	"report_id" text NOT NULL,
	"actor_id" text NOT NULL,
	"actor_name" text,
	"actor_role" text,
	"action" text NOT NULL,
	"fields_changed" jsonb DEFAULT '[]'::jsonb,
	"manager_comments" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "work_report_reopen_requests" (
	"id" text PRIMARY KEY NOT NULL,
	"report_id" text NOT NULL,
	"requested_by" text NOT NULL,
	"requested_by_name" text,
	"reason" text NOT NULL,
	"status" text DEFAULT 'Pending' NOT NULL,
	"reviewed_by" text,
	"reviewed_by_name" text,
	"review_comment" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "work_report_versions" (
	"id" text PRIMARY KEY NOT NULL,
	"report_id" text NOT NULL,
	"version_number" integer NOT NULL,
	"status_at_version" text NOT NULL,
	"snapshot" jsonb NOT NULL,
	"submitted_by" text NOT NULL,
	"submitted_by_name" text,
	"change_summary" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "work_reports" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"employee_name" text,
	"employee_designation" text,
	"title" text NOT NULL,
	"period" text DEFAULT 'Monthly' NOT NULL,
	"start_date" text,
	"end_date" text,
	"status" text DEFAULT 'Draft' NOT NULL,
	"client_handled" text,
	"projects" jsonb DEFAULT '[]'::jsonb,
	"self_assessment" text,
	"summary" text,
	"manager_feedback" text,
	"manager_comment_sections" jsonb DEFAULT '{}'::jsonb,
	"current_version" integer DEFAULT 1 NOT NULL,
	"pdf_url" text,
	"reopen_requested" boolean DEFAULT false NOT NULL,
	"reopen_reason" text,
	"reopen_status" text DEFAULT 'None' NOT NULL,
	"submitted_at" timestamp,
	"reviewed_at" timestamp,
	"approved_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"created_by" text,
	"updated_by" text
);
--> statement-breakpoint
CREATE TABLE "lead_contacts" (
	"id" text PRIMARY KEY NOT NULL,
	"lead_id" text NOT NULL,
	"type" text DEFAULT 'NOTE' NOT NULL,
	"subject" text NOT NULL,
	"body" text,
	"created_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "project_milestones" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"due_date" timestamp,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"completed_at" timestamp,
	"order_index" integer DEFAULT 0,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "stored_files" (
	"id" text PRIMARY KEY NOT NULL,
	"filename" text NOT NULL,
	"original_name" text,
	"mime_type" text NOT NULL,
	"size" integer NOT NULL,
	"data" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "stored_files_filename_unique" UNIQUE("filename")
);
--> statement-breakpoint
ALTER TABLE "activity_logs" ADD CONSTRAINT "activity_logs_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_action_batch_items" ADD CONSTRAINT "ai_action_batch_items_batch_id_ai_action_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."ai_action_batches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_action_batch_items" ADD CONSTRAINT "ai_action_batch_items_recommended_assignee_id_users_id_fk" FOREIGN KEY ("recommended_assignee_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_action_batch_items" ADD CONSTRAINT "ai_action_batch_items_approved_assignee_id_users_id_fk" FOREIGN KEY ("approved_assignee_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_action_batches" ADD CONSTRAINT "ai_action_batches_conversation_id_ai_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."ai_conversations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_action_batches" ADD CONSTRAINT "ai_action_batches_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_action_batches" ADD CONSTRAINT "ai_action_batches_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_action_batches" ADD CONSTRAINT "ai_action_batches_shoot_id_shoots_id_fk" FOREIGN KEY ("shoot_id") REFERENCES "public"."shoots"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_action_batches" ADD CONSTRAINT "ai_action_batches_proposed_by_user_id_users_id_fk" FOREIGN KEY ("proposed_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_action_batches" ADD CONSTRAINT "ai_action_batches_approved_by_user_id_users_id_fk" FOREIGN KEY ("approved_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_conversations" ADD CONSTRAINT "ai_conversations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_conversations" ADD CONSTRAINT "ai_conversations_active_client_id_clients_id_fk" FOREIGN KEY ("active_client_id") REFERENCES "public"."clients"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_conversations" ADD CONSTRAINT "ai_conversations_active_project_id_projects_id_fk" FOREIGN KEY ("active_project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_conversations" ADD CONSTRAINT "ai_conversations_active_shoot_id_shoots_id_fk" FOREIGN KEY ("active_shoot_id") REFERENCES "public"."shoots"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_employee_profiles" ADD CONSTRAINT "ai_employee_profiles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_executions" ADD CONSTRAINT "ai_executions_batch_id_ai_action_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."ai_action_batches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_memory" ADD CONSTRAINT "ai_memory_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_messages" ADD CONSTRAINT "ai_messages_conversation_id_ai_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."ai_conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_requester_id_users_id_fk" FOREIGN KEY ("requester_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_approver_id_users_id_fk" FOREIGN KEY ("approver_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_delegated_to_id_users_id_fk" FOREIGN KEY ("delegated_to_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance" ADD CONSTRAINT "attendance_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "clients" ADD CONSTRAINT "clients_assigned_to_users_id_fk" FOREIGN KEY ("assigned_to") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "client_calendar_shares" ADD CONSTRAINT "client_calendar_shares_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "client_social_accounts" ADD CONSTRAINT "client_social_accounts_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_posts" ADD CONSTRAINT "content_posts_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_posts" ADD CONSTRAINT "content_posts_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_posts" ADD CONSTRAINT "content_posts_assignee_id_users_id_fk" FOREIGN KEY ("assignee_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "creative_file_comments" ADD CONSTRAINT "creative_file_comments_version_id_creative_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."creative_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "creative_file_comments" ADD CONSTRAINT "creative_file_comments_content_post_id_content_posts_id_fk" FOREIGN KEY ("content_post_id") REFERENCES "public"."content_posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "creative_file_comments" ADD CONSTRAINT "creative_file_comments_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "creative_versions" ADD CONSTRAINT "creative_versions_content_post_id_content_posts_id_fk" FOREIGN KEY ("content_post_id") REFERENCES "public"."content_posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "creative_versions" ADD CONSTRAINT "creative_versions_uploaded_by_users_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "daily_ops_delivery_logs" ADD CONSTRAINT "daily_ops_delivery_logs_report_id_daily_ops_reports_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."daily_ops_reports"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "daily_ops_delivery_logs" ADD CONSTRAINT "daily_ops_delivery_logs_recipient_id_daily_ops_recipients_id_fk" FOREIGN KEY ("recipient_id") REFERENCES "public"."daily_ops_recipients"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "daily_ops_recipients" ADD CONSTRAINT "daily_ops_recipients_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_events" ADD CONSTRAINT "task_events_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_events" ADD CONSTRAINT "task_events_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_events" ADD CONSTRAINT "task_events_completed_by_users_id_fk" FOREIGN KEY ("completed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "monthly_delivery_snapshots" ADD CONSTRAINT "monthly_delivery_snapshots_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "monthly_delivery_snapshots" ADD CONSTRAINT "monthly_delivery_snapshots_generated_by_users_id_fk" FOREIGN KEY ("generated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employees" ADD CONSTRAINT "employees_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employees" ADD CONSTRAINT "employees_manager_id_users_id_fk" FOREIGN KEY ("manager_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "file_attachments" ADD CONSTRAINT "file_attachments_uploaded_by_users_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "client_lifecycle_events" ADD CONSTRAINT "client_lifecycle_events_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "client_lifecycle_events" ADD CONSTRAINT "client_lifecycle_events_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_expenses" ADD CONSTRAINT "employee_expenses_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_expenses" ADD CONSTRAINT "employee_expenses_vendor_id_vendors_id_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_expenses" ADD CONSTRAINT "employee_expenses_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_expenses" ADD CONSTRAINT "employee_expenses_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_expenses" ADD CONSTRAINT "employee_expenses_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "proforma_invoices" ADD CONSTRAINT "proforma_invoices_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "proforma_invoices" ADD CONSTRAINT "proforma_invoices_converted_invoice_id_invoices_id_fk" FOREIGN KEY ("converted_invoice_id") REFERENCES "public"."invoices"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "proforma_invoices" ADD CONSTRAINT "proforma_invoices_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "proforma_invoices" ADD CONSTRAINT "proforma_invoices_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_bill_payments" ADD CONSTRAINT "supplier_bill_payments_supplier_bill_id_supplier_bills_id_fk" FOREIGN KEY ("supplier_bill_id") REFERENCES "public"."supplier_bills"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_bill_payments" ADD CONSTRAINT "supplier_bill_payments_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_bills" ADD CONSTRAINT "supplier_bills_vendor_id_vendors_id_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_bills" ADD CONSTRAINT "supplier_bills_purchase_order_id_purchase_orders_id_fk" FOREIGN KEY ("purchase_order_id") REFERENCES "public"."purchase_orders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_bills" ADD CONSTRAINT "supplier_bills_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_bills" ADD CONSTRAINT "supplier_bills_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_ideas" ADD CONSTRAINT "content_ideas_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_ideas" ADD CONSTRAINT "content_ideas_plan_id_monthly_content_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."monthly_content_plans"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_ideas" ADD CONSTRAINT "content_ideas_assigned_ideator_id_users_id_fk" FOREIGN KEY ("assigned_ideator_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_ideas" ADD CONSTRAINT "content_ideas_reviewer_id_users_id_fk" FOREIGN KEY ("reviewer_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_ideas" ADD CONSTRAINT "content_ideas_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_ideas" ADD CONSTRAINT "content_ideas_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "idea_references" ADD CONSTRAINT "idea_references_idea_id_content_ideas_id_fk" FOREIGN KEY ("idea_id") REFERENCES "public"."content_ideas"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "idea_references" ADD CONSTRAINT "idea_references_added_by_users_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "monthly_content_plans" ADD CONSTRAINT "monthly_content_plans_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "monthly_content_plans" ADD CONSTRAINT "monthly_content_plans_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_items" ADD CONSTRAINT "invoice_items_invoice_id_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."invoices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_balances" ADD CONSTRAINT "leave_balances_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_requests" ADD CONSTRAINT "leave_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_requests" ADD CONSTRAINT "leave_requests_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meeting_attendees" ADD CONSTRAINT "meeting_attendees_meeting_id_meetings_id_fk" FOREIGN KEY ("meeting_id") REFERENCES "public"."meetings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meeting_attendees" ADD CONSTRAINT "meeting_attendees_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meetings" ADD CONSTRAINT "meetings_organizer_id_users_id_fk" FOREIGN KEY ("organizer_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meetings" ADD CONSTRAINT "meetings_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meetings" ADD CONSTRAINT "meetings_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_sender_id_users_id_fk" FOREIGN KEY ("sender_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_invoice_id_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."invoices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_requests" ADD CONSTRAINT "project_requests_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_requests" ADD CONSTRAINT "project_requests_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_assigned_to_users_id_fk" FOREIGN KEY ("assigned_to") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "proposal_items" ADD CONSTRAINT "proposal_items_proposal_id_proposals_id_fk" FOREIGN KEY ("proposal_id") REFERENCES "public"."proposals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "proposals" ADD CONSTRAINT "proposals_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_order_items" ADD CONSTRAINT "purchase_order_items_purchase_order_id_purchase_orders_id_fk" FOREIGN KEY ("purchase_order_id") REFERENCES "public"."purchase_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_vendor_id_vendors_id_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotation_items" ADD CONSTRAINT "quotation_items_quotation_id_quotations_id_fk" FOREIGN KEY ("quotation_id") REFERENCES "public"."quotations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotations" ADD CONSTRAINT "quotations_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_permissions" ADD CONSTRAINT "role_permissions_role_id_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."roles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_permissions" ADD CONSTRAINT "role_permissions_permission_id_permissions_id_fk" FOREIGN KEY ("permission_id") REFERENCES "public"."permissions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shoots" ADD CONSTRAINT "shoots_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shoots" ADD CONSTRAINT "shoots_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subprojects" ADD CONSTRAINT "subprojects_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subprojects" ADD CONSTRAINT "subprojects_assigned_to_users_id_fk" FOREIGN KEY ("assigned_to") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_checklists" ADD CONSTRAINT "task_checklists_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_checklists" ADD CONSTRAINT "task_checklists_completed_by_users_id_fk" FOREIGN KEY ("completed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_dependencies" ADD CONSTRAINT "task_dependencies_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_dependencies" ADD CONSTRAINT "task_dependencies_depends_on_task_id_tasks_id_fk" FOREIGN KEY ("depends_on_task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_dependencies" ADD CONSTRAINT "task_dependencies_overridden_by_users_id_fk" FOREIGN KEY ("overridden_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_subproject_id_subprojects_id_fk" FOREIGN KEY ("subproject_id") REFERENCES "public"."subprojects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_assignee_id_users_id_fk" FOREIGN KEY ("assignee_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_parent_id_tasks_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_manager_approved_by_users_id_fk" FOREIGN KEY ("manager_approved_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_reviewer_id_users_id_fk" FOREIGN KEY ("reviewer_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "time_entries" ADD CONSTRAINT "time_entries_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "time_entries" ADD CONSTRAINT "time_entries_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "time_entries" ADD CONSTRAINT "time_entries_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_permission_overrides" ADD CONSTRAINT "user_permission_overrides_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_permission_overrides" ADD CONSTRAINT "user_permission_overrides_permission_id_permissions_id_fk" FOREIGN KEY ("permission_id") REFERENCES "public"."permissions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_roles" ADD CONSTRAINT "user_roles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_roles" ADD CONSTRAINT "user_roles_role_id_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."roles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_report_audit_logs" ADD CONSTRAINT "work_report_audit_logs_report_id_work_reports_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."work_reports"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_report_reopen_requests" ADD CONSTRAINT "work_report_reopen_requests_report_id_work_reports_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."work_reports"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_report_versions" ADD CONSTRAINT "work_report_versions_report_id_work_reports_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."work_reports"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_reports" ADD CONSTRAINT "work_reports_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_contacts" ADD CONSTRAINT "lead_contacts_lead_id_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."leads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_milestones" ADD CONSTRAINT "project_milestones_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "activity_logs_client_id_idx" ON "activity_logs" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "ai_action_batch_items_batch_idx" ON "ai_action_batch_items" USING btree ("batch_id");--> statement-breakpoint
CREATE INDEX "ai_action_batches_status_idx" ON "ai_action_batches" USING btree ("status");--> statement-breakpoint
CREATE INDEX "ai_action_batches_client_idx" ON "ai_action_batches" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "ai_conversations_channel_chat_idx" ON "ai_conversations" USING btree ("channel","external_chat_id");--> statement-breakpoint
CREATE INDEX "ai_conversations_user_idx" ON "ai_conversations" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "ai_employee_profiles_user_idx" ON "ai_employee_profiles" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "ai_executions_batch_idx" ON "ai_executions" USING btree ("batch_id");--> statement-breakpoint
CREATE INDEX "ai_memory_client_idx" ON "ai_memory" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "ai_memory_source_idx" ON "ai_memory" USING btree ("source_type");--> statement-breakpoint
CREATE INDEX "ai_messages_conv_idx" ON "ai_messages" USING btree ("conversation_id","created_at");--> statement-breakpoint
CREATE INDEX "approval_requests_entity_idx" ON "approval_requests" USING btree ("entity_type","entity_id");--> statement-breakpoint
CREATE INDEX "approval_requests_status_idx" ON "approval_requests" USING btree ("status");--> statement-breakpoint
CREATE INDEX "approval_requests_approver_idx" ON "approval_requests" USING btree ("approver_id");--> statement-breakpoint
CREATE INDEX "approval_requests_requester_idx" ON "approval_requests" USING btree ("requester_id");--> statement-breakpoint
CREATE INDEX "workflow_outbox_status_idx" ON "workflow_outbox" USING btree ("status");--> statement-breakpoint
CREATE INDEX "workflow_outbox_entity_idx" ON "workflow_outbox" USING btree ("entity_type","entity_id");--> statement-breakpoint
CREATE UNIQUE INDEX "attendance_user_id_date_idx" ON "attendance" USING btree ("user_id","date");--> statement-breakpoint
CREATE INDEX "audit_logs_target_user_idx" ON "audit_logs" USING btree ("target_user_id");--> statement-breakpoint
CREATE INDEX "audit_logs_admin_user_idx" ON "audit_logs" USING btree ("admin_user_id");--> statement-breakpoint
CREATE INDEX "clients_company_name_idx" ON "clients" USING btree ("company_name");--> statement-breakpoint
CREATE INDEX "clients_category_idx" ON "clients" USING btree ("category");--> statement-breakpoint
CREATE INDEX "clients_assigned_to_idx" ON "clients" USING btree ("assigned_to");--> statement-breakpoint
CREATE INDEX "comments_entity_idx" ON "comments" USING btree ("entity_type","entity_id");--> statement-breakpoint
CREATE INDEX "comments_user_id_idx" ON "comments" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "content_posts_client_id_idx" ON "content_posts" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "content_posts_status_idx" ON "content_posts" USING btree ("status");--> statement-breakpoint
CREATE INDEX "content_posts_scheduled_at_idx" ON "content_posts" USING btree ("scheduled_at");--> statement-breakpoint
CREATE INDEX "content_posts_current_owner_idx" ON "content_posts" USING btree ("current_owner_id");--> statement-breakpoint
CREATE INDEX "content_posts_internal_approval_idx" ON "content_posts" USING btree ("internal_approval_status");--> statement-breakpoint
CREATE INDEX "creative_file_comments_version_idx" ON "creative_file_comments" USING btree ("version_id");--> statement-breakpoint
CREATE INDEX "creative_versions_post_idx" ON "creative_versions" USING btree ("content_post_id");--> statement-breakpoint
CREATE INDEX "daily_ops_delivery_logs_report_idx" ON "daily_ops_delivery_logs" USING btree ("report_id");--> statement-breakpoint
CREATE INDEX "daily_ops_delivery_logs_dedupe_idx" ON "daily_ops_delivery_logs" USING btree ("dedupe_key");--> statement-breakpoint
CREATE INDEX "daily_ops_delivery_logs_status_idx" ON "daily_ops_delivery_logs" USING btree ("status");--> statement-breakpoint
CREATE INDEX "daily_ops_recipients_active_idx" ON "daily_ops_recipients" USING btree ("is_active");--> statement-breakpoint
CREATE INDEX "daily_ops_recipients_user_idx" ON "daily_ops_recipients" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "daily_ops_reports_date_ver_idx" ON "daily_ops_reports" USING btree ("reporting_date","version");--> statement-breakpoint
CREATE INDEX "daily_ops_reports_latest_idx" ON "daily_ops_reports" USING btree ("is_latest");--> statement-breakpoint
CREATE INDEX "daily_ops_reports_delivery_idx" ON "daily_ops_reports" USING btree ("delivery_status");--> statement-breakpoint
CREATE INDEX "task_events_task_id_occurred_idx" ON "task_events" USING btree ("task_id","occurred_at");--> statement-breakpoint
CREATE INDEX "task_events_occurred_at_idx" ON "task_events" USING btree ("occurred_at");--> statement-breakpoint
CREATE INDEX "task_events_actor_id_idx" ON "task_events" USING btree ("actor_id");--> statement-breakpoint
CREATE INDEX "task_events_completed_by_idx" ON "task_events" USING btree ("completed_by");--> statement-breakpoint
CREATE INDEX "task_events_event_type_idx" ON "task_events" USING btree ("event_type");--> statement-breakpoint
CREATE INDEX "task_events_idempotency_idx" ON "task_events" USING btree ("idempotency_key");--> statement-breakpoint
CREATE INDEX "monthly_snapshots_month_idx" ON "monthly_delivery_snapshots" USING btree ("month");--> statement-breakpoint
CREATE INDEX "monthly_snapshots_client_month_idx" ON "monthly_delivery_snapshots" USING btree ("client_id","month");--> statement-breakpoint
CREATE INDEX "employees_user_id_idx" ON "employees" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "employees_manager_id_idx" ON "employees" USING btree ("manager_id");--> statement-breakpoint
CREATE INDEX "file_attachments_entity_idx" ON "file_attachments" USING btree ("entity_type","entity_id");--> statement-breakpoint
CREATE INDEX "file_attachments_uploaded_by_idx" ON "file_attachments" USING btree ("uploaded_by");--> statement-breakpoint
CREATE INDEX "client_lifecycle_events_client_id_idx" ON "client_lifecycle_events" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "client_lifecycle_events_effective_date_idx" ON "client_lifecycle_events" USING btree ("effective_date");--> statement-breakpoint
CREATE INDEX "employee_expenses_user_id_idx" ON "employee_expenses" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "employee_expenses_status_idx" ON "employee_expenses" USING btree ("status");--> statement-breakpoint
CREATE INDEX "employee_expenses_spend_date_idx" ON "employee_expenses" USING btree ("spend_date");--> statement-breakpoint
CREATE UNIQUE INDEX "proforma_invoices_number_unique" ON "proforma_invoices" USING btree ("number");--> statement-breakpoint
CREATE INDEX "proforma_invoices_client_id_idx" ON "proforma_invoices" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "proforma_invoices_status_idx" ON "proforma_invoices" USING btree ("status");--> statement-breakpoint
CREATE INDEX "proforma_invoices_date_idx" ON "proforma_invoices" USING btree ("invoice_date");--> statement-breakpoint
CREATE INDEX "supplier_bill_payments_bill_id_idx" ON "supplier_bill_payments" USING btree ("supplier_bill_id");--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_bills_vendor_invoice_unique" ON "supplier_bills" USING btree ("vendor_id","vendor_invoice_number");--> statement-breakpoint
CREATE INDEX "supplier_bills_vendor_id_idx" ON "supplier_bills" USING btree ("vendor_id");--> statement-breakpoint
CREATE INDEX "supplier_bills_status_idx" ON "supplier_bills" USING btree ("status");--> statement-breakpoint
CREATE INDEX "supplier_bills_date_idx" ON "supplier_bills" USING btree ("bill_date");--> statement-breakpoint
CREATE INDEX "holidays_date_idx" ON "holidays" USING btree ("date");--> statement-breakpoint
CREATE INDEX "content_ideas_client_month_idx" ON "content_ideas" USING btree ("client_id","month");--> statement-breakpoint
CREATE INDEX "content_ideas_status_idx" ON "content_ideas" USING btree ("status");--> statement-breakpoint
CREATE INDEX "content_ideas_ideator_idx" ON "content_ideas" USING btree ("assigned_ideator_id");--> statement-breakpoint
CREATE INDEX "idea_references_idea_id_idx" ON "idea_references" USING btree ("idea_id");--> statement-breakpoint
CREATE INDEX "monthly_plans_client_month_idx" ON "monthly_content_plans" USING btree ("client_id","month");--> statement-breakpoint
CREATE INDEX "invoice_items_invoice_id_idx" ON "invoice_items" USING btree ("invoice_id");--> statement-breakpoint
CREATE INDEX "invoices_client_id_idx" ON "invoices" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "invoices_status_idx" ON "invoices" USING btree ("status");--> statement-breakpoint
CREATE INDEX "invoices_number_idx" ON "invoices" USING btree ("number");--> statement-breakpoint
CREATE INDEX "leads_stage_idx" ON "leads" USING btree ("stage");--> statement-breakpoint
CREATE INDEX "leads_email_idx" ON "leads" USING btree ("email");--> statement-breakpoint
CREATE UNIQUE INDEX "leave_balances_user_id_year_idx" ON "leave_balances" USING btree ("user_id","year");--> statement-breakpoint
CREATE INDEX "leave_balances_user_id_idx" ON "leave_balances" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "leave_requests_user_id_idx" ON "leave_requests" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "leave_requests_status_idx" ON "leave_requests" USING btree ("status");--> statement-breakpoint
CREATE INDEX "notifications_user_id_idx" ON "notifications" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "notifications_is_read_idx" ON "notifications" USING btree ("is_read");--> statement-breakpoint
CREATE INDEX "notifications_sender_idx" ON "notifications" USING btree ("sender_id");--> statement-breakpoint
CREATE INDEX "notifications_created_at_idx" ON "notifications" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "notifications_reference_idx" ON "notifications" USING btree ("reference_id","reference_type");--> statement-breakpoint
CREATE INDEX "payments_invoice_id_idx" ON "payments" USING btree ("invoice_id");--> statement-breakpoint
CREATE INDEX "project_requests_project_id_idx" ON "project_requests" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "project_requests_requested_by_idx" ON "project_requests" USING btree ("requested_by");--> statement-breakpoint
CREATE INDEX "project_requests_status_idx" ON "project_requests" USING btree ("status");--> statement-breakpoint
CREATE INDEX "projects_client_id_idx" ON "projects" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "projects_assigned_to_idx" ON "projects" USING btree ("assigned_to");--> statement-breakpoint
CREATE INDEX "projects_status_idx" ON "projects" USING btree ("status");--> statement-breakpoint
CREATE INDEX "proposal_items_proposal_id_idx" ON "proposal_items" USING btree ("proposal_id");--> statement-breakpoint
CREATE INDEX "proposals_client_id_idx" ON "proposals" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "proposals_status_idx" ON "proposals" USING btree ("status");--> statement-breakpoint
CREATE INDEX "purchase_order_items_po_id_idx" ON "purchase_order_items" USING btree ("purchase_order_id");--> statement-breakpoint
CREATE INDEX "purchase_orders_client_id_idx" ON "purchase_orders" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "purchase_orders_vendor_id_idx" ON "purchase_orders" USING btree ("vendor_id");--> statement-breakpoint
CREATE INDEX "purchase_orders_status_idx" ON "purchase_orders" USING btree ("status");--> statement-breakpoint
CREATE INDEX "quotation_items_quotation_id_idx" ON "quotation_items" USING btree ("quotation_id");--> statement-breakpoint
CREATE INDEX "quotations_client_id_idx" ON "quotations" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "quotations_status_idx" ON "quotations" USING btree ("status");--> statement-breakpoint
CREATE INDEX "quotations_number_idx" ON "quotations" USING btree ("number");--> statement-breakpoint
CREATE INDEX "shoots_client_id_idx" ON "shoots" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "shoots_shoot_date_idx" ON "shoots" USING btree ("shoot_date");--> statement-breakpoint
CREATE INDEX "shoots_status_idx" ON "shoots" USING btree ("status");--> statement-breakpoint
CREATE INDEX "subprojects_project_id_idx" ON "subprojects" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "task_checklists_task_idx" ON "task_checklists" USING btree ("task_id");--> statement-breakpoint
CREATE INDEX "task_deps_task_idx" ON "task_dependencies" USING btree ("task_id");--> statement-breakpoint
CREATE INDEX "task_deps_predecessor_idx" ON "task_dependencies" USING btree ("depends_on_task_id");--> statement-breakpoint
CREATE INDEX "tasks_project_id_idx" ON "tasks" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "tasks_subproject_id_idx" ON "tasks" USING btree ("subproject_id");--> statement-breakpoint
CREATE INDEX "tasks_assignee_id_idx" ON "tasks" USING btree ("assignee_id");--> statement-breakpoint
CREATE INDEX "tasks_status_idx" ON "tasks" USING btree ("status");--> statement-breakpoint
CREATE INDEX "tasks_due_date_idx" ON "tasks" USING btree ("due_date");--> statement-breakpoint
CREATE INDEX "tasks_parent_id_idx" ON "tasks" USING btree ("parent_id");--> statement-breakpoint
CREATE INDEX "time_entries_user_id_idx" ON "time_entries" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "time_entries_project_id_idx" ON "time_entries" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "time_entries_task_id_idx" ON "time_entries" USING btree ("task_id");--> statement-breakpoint
CREATE INDEX "time_entries_started_at_idx" ON "time_entries" USING btree ("started_at");--> statement-breakpoint
CREATE UNIQUE INDEX "user_hidden_items_user_entity_idx" ON "user_hidden_items" USING btree ("user_id","entity_type","entity_id");--> statement-breakpoint
CREATE INDEX "users_email_idx" ON "users" USING btree ("email");--> statement-breakpoint
CREATE INDEX "users_role_idx" ON "users" USING btree ("role");--> statement-breakpoint
CREATE INDEX "users_is_active_idx" ON "users" USING btree ("is_active");--> statement-breakpoint
CREATE INDEX "vendors_name_idx" ON "vendors" USING btree ("name");--> statement-breakpoint
CREATE INDEX "vendors_gstin_idx" ON "vendors" USING btree ("gstin");--> statement-breakpoint
CREATE INDEX "work_report_audit_logs_report_id_idx" ON "work_report_audit_logs" USING btree ("report_id");--> statement-breakpoint
CREATE INDEX "work_report_audit_logs_created_at_idx" ON "work_report_audit_logs" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "work_report_reopen_requests_report_id_idx" ON "work_report_reopen_requests" USING btree ("report_id");--> statement-breakpoint
CREATE INDEX "work_report_reopen_requests_status_idx" ON "work_report_reopen_requests" USING btree ("status");--> statement-breakpoint
CREATE INDEX "work_report_versions_report_id_idx" ON "work_report_versions" USING btree ("report_id");--> statement-breakpoint
CREATE INDEX "work_reports_user_id_idx" ON "work_reports" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "work_reports_status_idx" ON "work_reports" USING btree ("status");--> statement-breakpoint
CREATE INDEX "work_reports_created_at_idx" ON "work_reports" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "lead_contacts_lead_id_idx" ON "lead_contacts" USING btree ("lead_id");--> statement-breakpoint
CREATE INDEX "project_milestones_project_id_idx" ON "project_milestones" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "project_milestones_status_idx" ON "project_milestones" USING btree ("status");--> statement-breakpoint
CREATE INDEX "stored_files_filename_idx" ON "stored_files" USING btree ("filename");
--> statement-breakpoint
-- self-healing block (lib/db/src/index.ts at fbead47)
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "is_delegated_admin" boolean DEFAULT false;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "portal_mode" text DEFAULT 'MODE_1';
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "view_all_clients" boolean DEFAULT false;
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "description" text;

CREATE TABLE IF NOT EXISTS "audit_logs" (
  "id" text PRIMARY KEY,
  "admin_user_id" text NOT NULL,
  "admin_user_name" text,
  "target_user_id" text NOT NULL,
  "target_user_name" text,
  "action" text NOT NULL,
  "permissions_added" jsonb DEFAULT '[]'::jsonb,
  "permissions_removed" jsonb DEFAULT '[]'::jsonb,
  "reason" text,
  "details" text,
  "created_at" timestamp DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "audit_logs_target_user_idx" ON "audit_logs" ("target_user_id");
CREATE INDEX IF NOT EXISTS "audit_logs_admin_user_idx" ON "audit_logs" ("admin_user_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS subprojects (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      status TEXT DEFAULT 'NOT_STARTED',
      priority TEXT DEFAULT 'MEDIUM',
      description TEXT,
      objective TEXT,
      requirements TEXT,
      deliverables TEXT,
      notes TEXT,
      start_date TIMESTAMP WITH TIME ZONE,
      due_date TIMESTAMP WITH TIME ZONE,
      assigned_to TEXT REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
      updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
      created_by TEXT,
      updated_by TEXT
    )
--> statement-breakpoint
ALTER TABLE leads ADD COLUMN IF NOT EXISTS next_call_date TIMESTAMP WITH TIME ZONE
--> statement-breakpoint
ALTER TABLE leads ADD COLUMN IF NOT EXISTS phone TEXT
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS start_date TIMESTAMP WITH TIME ZONE
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS objective TEXT
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS requirements TEXT
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS deliverables TEXT
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS notes TEXT
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS co_assignees JSONB DEFAULT '[]'::jsonb
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS assignment_note TEXT
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS manager_approved_by TEXT
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS manager_approved_at TIMESTAMP WITH TIME ZONE
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS subproject_id TEXT REFERENCES subprojects(id) ON DELETE SET NULL
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS tasks_subproject_id_idx ON tasks(subproject_id)
--> statement-breakpoint
ALTER TABLE projects ADD COLUMN IF NOT EXISTS co_assignees JSONB DEFAULT '[]'::jsonb
--> statement-breakpoint
ALTER TABLE projects ADD COLUMN IF NOT EXISTS started_at TIMESTAMP WITH TIME ZONE
--> statement-breakpoint
ALTER TABLE projects ADD COLUMN IF NOT EXISTS completed_at TIMESTAMP WITH TIME ZONE
--> statement-breakpoint
ALTER TABLE projects ADD COLUMN IF NOT EXISTS completion_notes TEXT
--> statement-breakpoint
ALTER TABLE projects ADD COLUMN IF NOT EXISTS completion_percentage INTEGER DEFAULT 0
--> statement-breakpoint
ALTER TABLE projects ADD COLUMN IF NOT EXISTS activity_timeline JSONB DEFAULT '[]'::jsonb
--> statement-breakpoint
ALTER TABLE subprojects ADD COLUMN IF NOT EXISTS objective TEXT
--> statement-breakpoint
ALTER TABLE subprojects ADD COLUMN IF NOT EXISTS requirements TEXT
--> statement-breakpoint
ALTER TABLE subprojects ADD COLUMN IF NOT EXISTS deliverables TEXT
--> statement-breakpoint
ALTER TABLE subprojects ADD COLUMN IF NOT EXISTS notes TEXT
--> statement-breakpoint
ALTER TABLE subprojects ADD COLUMN IF NOT EXISTS start_date TIMESTAMP WITH TIME ZONE
--> statement-breakpoint
ALTER TABLE subprojects ADD COLUMN IF NOT EXISTS due_date TIMESTAMP WITH TIME ZONE
--> statement-breakpoint
ALTER TABLE subprojects ADD COLUMN IF NOT EXISTS assigned_to TEXT
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS user_hidden_items (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      hidden_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
      CONSTRAINT user_hidden_items_user_entity_unique UNIQUE(user_id, entity_type, entity_id)
    )
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS work_reports (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      employee_name TEXT,
      employee_designation TEXT,
      title TEXT NOT NULL,
      period TEXT DEFAULT 'Monthly' NOT NULL,
      start_date TEXT,
      end_date TEXT,
      status TEXT DEFAULT 'Draft' NOT NULL,
      client_handled TEXT,
      projects JSONB DEFAULT '[]'::jsonb,
      self_assessment TEXT,
      summary TEXT,
      manager_feedback TEXT,
      manager_comment_sections JSONB DEFAULT '{}'::jsonb,
      current_version INTEGER DEFAULT 1 NOT NULL,
      pdf_url TEXT,
      reopen_requested BOOLEAN DEFAULT false NOT NULL,
      reopen_reason TEXT,
      reopen_status TEXT DEFAULT 'None' NOT NULL,
      submitted_at TIMESTAMP WITH TIME ZONE,
      reviewed_at TIMESTAMP WITH TIME ZONE,
      approved_at TIMESTAMP WITH TIME ZONE,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
      updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
      created_by TEXT,
      updated_by TEXT
    )
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS work_report_versions (
      id TEXT PRIMARY KEY,
      report_id TEXT NOT NULL REFERENCES work_reports(id) ON DELETE CASCADE,
      version_number INTEGER NOT NULL,
      status_at_version TEXT NOT NULL,
      snapshot JSONB NOT NULL,
      submitted_by TEXT NOT NULL,
      submitted_by_name TEXT,
      change_summary TEXT,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL
    )
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS work_report_audit_logs (
      id TEXT PRIMARY KEY,
      report_id TEXT NOT NULL REFERENCES work_reports(id) ON DELETE CASCADE,
      actor_id TEXT NOT NULL,
      actor_name TEXT,
      actor_role TEXT,
      action TEXT NOT NULL,
      fields_changed JSONB DEFAULT '[]'::jsonb,
      manager_comments TEXT,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL
    )
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS work_report_reopen_requests (
      id TEXT PRIMARY KEY,
      report_id TEXT NOT NULL REFERENCES work_reports(id) ON DELETE CASCADE,
      requested_by TEXT NOT NULL,
      requested_by_name TEXT,
      reason TEXT NOT NULL,
      status TEXT DEFAULT 'Pending' NOT NULL,
      reviewed_by TEXT,
      reviewed_by_name TEXT,
      review_comment TEXT,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
      updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL
    )
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS project_requests (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      requested_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      request_type TEXT NOT NULL,
      title TEXT,
      description TEXT NOT NULL,
      status TEXT DEFAULT 'PENDING' NOT NULL,
      admin_notes TEXT,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
      updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL
    )
--> statement-breakpoint
ALTER TABLE clients ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'ACTIVE'
--> statement-breakpoint
ALTER TABLE clients ADD COLUMN IF NOT EXISTS status_changed_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
--> statement-breakpoint
ALTER TABLE clients ADD COLUMN IF NOT EXISTS closed_at TIMESTAMP WITH TIME ZONE
--> statement-breakpoint
ALTER TABLE clients ADD COLUMN IF NOT EXISTS close_reason TEXT
--> statement-breakpoint
ALTER TABLE clients ADD COLUMN IF NOT EXISTS target_revival_date TEXT
--> statement-breakpoint
ALTER TABLE clients ADD COLUMN IF NOT EXISTS revived_at TIMESTAMP WITH TIME ZONE
--> statement-breakpoint
ALTER TABLE clients ADD COLUMN IF NOT EXISTS contract_notes TEXT
--> statement-breakpoint
ALTER TABLE clients ADD COLUMN IF NOT EXISTS payment_behavior TEXT DEFAULT 'ON_TIME'
--> statement-breakpoint
ALTER TABLE clients ADD COLUMN IF NOT EXISTS grace_period_days TEXT DEFAULT '7'
--> statement-breakpoint
ALTER TABLE clients ADD COLUMN IF NOT EXISTS delay_count TEXT DEFAULT '0'
--> statement-breakpoint
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS invoice_type TEXT DEFAULT 'TAX_INVOICE'
--> statement-breakpoint
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS original_proforma_number TEXT
--> statement-breakpoint
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS proforma_converted_at TIMESTAMP WITH TIME ZONE
--> statement-breakpoint
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS payment_status TEXT DEFAULT 'PENDING'
--> statement-breakpoint
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS delayed_days REAL DEFAULT 0
--> statement-breakpoint
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS payment_notes TEXT
--> statement-breakpoint
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS cgst_amount REAL DEFAULT 0
--> statement-breakpoint
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS sgst_amount REAL DEFAULT 0
--> statement-breakpoint
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS igst_amount REAL DEFAULT 0
--> statement-breakpoint
ALTER TABLE quotations ADD COLUMN IF NOT EXISTS is_proforma TEXT DEFAULT 'false'
--> statement-breakpoint
ALTER TABLE quotations ADD COLUMN IF NOT EXISTS proforma_number TEXT
--> statement-breakpoint
ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS receipt_number TEXT
--> statement-breakpoint
ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS receipt_url TEXT
--> statement-breakpoint
ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS receipt_date TEXT
--> statement-breakpoint
ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS itc_eligible TEXT DEFAULT 'true'
--> statement-breakpoint
ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS payment_mode TEXT
--> statement-breakpoint
ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS vendor_name_snapshot TEXT
--> statement-breakpoint
ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS cgst_amount REAL DEFAULT 0
--> statement-breakpoint
ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS sgst_amount REAL DEFAULT 0
--> statement-breakpoint
ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS igst_amount REAL DEFAULT 0
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS finance_sequences (
      id TEXT PRIMARY KEY,
      last_value INTEGER DEFAULT 0 NOT NULL,
      updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL
    )
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS client_lifecycle_events (
      id TEXT PRIMARY KEY,
      client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
      from_status TEXT,
      to_status TEXT NOT NULL,
      effective_date TEXT NOT NULL,
      reason TEXT,
      notes TEXT,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
      created_by TEXT REFERENCES users(id) ON DELETE SET NULL
    )
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS employee_expenses (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      vendor_id TEXT REFERENCES vendors(id) ON DELETE SET NULL,
      client_id TEXT REFERENCES clients(id) ON DELETE SET NULL,
      project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
      category TEXT NOT NULL,
      description TEXT NOT NULL,
      spend_date TEXT NOT NULL,
      vendor_name TEXT,
      vendor_gstin TEXT,
      amount NUMERIC(14, 2) NOT NULL,
      taxable_amount NUMERIC(14, 2) DEFAULT 0 NOT NULL,
      tax_percent NUMERIC(6, 3) DEFAULT 0 NOT NULL,
      tax_amount NUMERIC(14, 2) DEFAULT 0 NOT NULL,
      gst_type TEXT DEFAULT 'CGST_SGST' NOT NULL,
      itc_eligible BOOLEAN DEFAULT false NOT NULL,
      reimbursable BOOLEAN DEFAULT true NOT NULL,
      receipt_reference TEXT,
      status TEXT DEFAULT 'SUBMITTED' NOT NULL,
      rejection_reason TEXT,
      approved_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      approved_at TIMESTAMP WITH TIME ZONE,
      reimbursed_at TIMESTAMP WITH TIME ZONE,
      notes TEXT,
      submitted_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
      updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL
    )
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS proforma_invoices (
      id TEXT PRIMARY KEY,
      number TEXT UNIQUE NOT NULL,
      client_id TEXT REFERENCES clients(id) ON DELETE SET NULL,
      client_name TEXT,
      status TEXT DEFAULT 'DRAFT' NOT NULL,
      invoice_date TEXT NOT NULL,
      valid_until TEXT,
      currency TEXT DEFAULT 'INR' NOT NULL,
      company_gstin TEXT,
      company_state TEXT,
      client_gstin TEXT,
      client_state TEXT,
      place_of_supply_state TEXT,
      gst_type TEXT DEFAULT 'CGST_SGST' NOT NULL,
      subtotal NUMERIC(14, 2) DEFAULT 0 NOT NULL,
      discount NUMERIC(14, 2) DEFAULT 0 NOT NULL,
      tax_amount NUMERIC(14, 2) DEFAULT 0 NOT NULL,
      cgst_amount NUMERIC(14, 2) DEFAULT 0 NOT NULL,
      sgst_amount NUMERIC(14, 2) DEFAULT 0 NOT NULL,
      igst_amount NUMERIC(14, 2) DEFAULT 0 NOT NULL,
      total NUMERIC(14, 2) DEFAULT 0 NOT NULL,
      line_items JSONB DEFAULT '[]'::jsonb NOT NULL,
      notes TEXT,
      terms_and_conditions TEXT,
      bank_details JSONB,
      converted_invoice_id TEXT REFERENCES invoices(id) ON DELETE SET NULL,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
      updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
      created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      updated_by TEXT REFERENCES users(id) ON DELETE SET NULL
    )
--> statement-breakpoint
ALTER TABLE clients ADD COLUMN IF NOT EXISTS monthly_retainer REAL DEFAULT 0
--> statement-breakpoint
ALTER TABLE clients ADD COLUMN IF NOT EXISTS deliverable_quotas JSONB DEFAULT '[]'::jsonb
--> statement-breakpoint
ALTER TABLE clients ADD COLUMN IF NOT EXISTS brand_kit JSONB DEFAULT '{}'::jsonb
--> statement-breakpoint
ALTER TABLE clients ADD COLUMN IF NOT EXISTS portal_token TEXT
--> statement-breakpoint
ALTER TABLE clients ADD COLUMN IF NOT EXISTS gstin TEXT
--> statement-breakpoint
ALTER TABLE clients ADD COLUMN IF NOT EXISTS state TEXT
--> statement-breakpoint
ALTER TABLE content_posts ADD COLUMN IF NOT EXISTS assignee_id TEXT
--> statement-breakpoint
ALTER TABLE content_posts ADD COLUMN IF NOT EXISTS linked_task_id TEXT
--> statement-breakpoint
ALTER TABLE content_posts ADD COLUMN IF NOT EXISTS asset_versions JSONB DEFAULT '[]'::jsonb
--> statement-breakpoint
ALTER TABLE content_posts ADD COLUMN IF NOT EXISTS ideation_assigned_to TEXT
--> statement-breakpoint
ALTER TABLE content_posts ADD COLUMN IF NOT EXISTS videographer_id TEXT
--> statement-breakpoint
ALTER TABLE content_posts ADD COLUMN IF NOT EXISTS editor_id TEXT
--> statement-breakpoint
ALTER TABLE content_posts ADD COLUMN IF NOT EXISTS approver_id TEXT
--> statement-breakpoint
ALTER TABLE content_posts ADD COLUMN IF NOT EXISTS current_owner_id TEXT
--> statement-breakpoint
ALTER TABLE content_posts ADD COLUMN IF NOT EXISTS concept_hook TEXT
--> statement-breakpoint
ALTER TABLE content_posts ADD COLUMN IF NOT EXISTS script_body TEXT
--> statement-breakpoint
ALTER TABLE content_posts ADD COLUMN IF NOT EXISTS script_scenes JSONB DEFAULT '[]'::jsonb
--> statement-breakpoint
ALTER TABLE content_posts ADD COLUMN IF NOT EXISTS trending_audio_url TEXT
--> statement-breakpoint
ALTER TABLE content_posts ADD COLUMN IF NOT EXISTS shot_list JSONB DEFAULT '[]'::jsonb
--> statement-breakpoint
ALTER TABLE content_posts ADD COLUMN IF NOT EXISTS shoot_location TEXT
--> statement-breakpoint
ALTER TABLE content_posts ADD COLUMN IF NOT EXISTS shoot_time_slot TEXT
--> statement-breakpoint
ALTER TABLE content_posts ADD COLUMN IF NOT EXISTS shoot_equipment_props JSONB DEFAULT '[]'::jsonb
--> statement-breakpoint
ALTER TABLE content_posts ADD COLUMN IF NOT EXISTS raw_footage_url TEXT
--> statement-breakpoint
ALTER TABLE content_posts ADD COLUMN IF NOT EXISTS shoot_completed_at TIMESTAMP WITH TIME ZONE
--> statement-breakpoint
ALTER TABLE content_posts ADD COLUMN IF NOT EXISTS videographer_notes TEXT
--> statement-breakpoint
ALTER TABLE content_posts ADD COLUMN IF NOT EXISTS media_files JSONB DEFAULT '[]'::jsonb
--> statement-breakpoint
ALTER TABLE content_posts ADD COLUMN IF NOT EXISTS cover_image_url TEXT
--> statement-breakpoint
ALTER TABLE content_posts ADD COLUMN IF NOT EXISTS qc_checklist JSONB DEFAULT '{}'::jsonb
--> statement-breakpoint
ALTER TABLE content_posts ADD COLUMN IF NOT EXISTS internal_approval_status TEXT DEFAULT 'PENDING'
--> statement-breakpoint
ALTER TABLE content_posts ADD COLUMN IF NOT EXISTS internal_approved_by TEXT
--> statement-breakpoint
ALTER TABLE content_posts ADD COLUMN IF NOT EXISTS internal_approved_at TIMESTAMP WITH TIME ZONE
--> statement-breakpoint
ALTER TABLE content_posts ADD COLUMN IF NOT EXISTS is_fast_track TEXT DEFAULT 'false'
--> statement-breakpoint
ALTER TABLE users ADD COLUMN IF NOT EXISTS hourly_cost_rate REAL DEFAULT 500
--> statement-breakpoint
ALTER TABLE users ADD COLUMN IF NOT EXISTS monthly_salary REAL DEFAULT 0
--> statement-breakpoint
ALTER TABLE users ADD COLUMN IF NOT EXISTS bank_account_no TEXT
--> statement-breakpoint
ALTER TABLE users ADD COLUMN IF NOT EXISTS bank_ifsc TEXT
--> statement-breakpoint
ALTER TABLE users ADD COLUMN IF NOT EXISTS pan_number TEXT
--> statement-breakpoint
ALTER TABLE users ADD COLUMN IF NOT EXISTS designation TEXT
--> statement-breakpoint
ALTER TABLE attendance ADD COLUMN IF NOT EXISTS work_mode TEXT DEFAULT 'WFO'
--> statement-breakpoint
ALTER TABLE attendance ADD COLUMN IF NOT EXISTS location_note TEXT
--> statement-breakpoint
ALTER TABLE vendors ADD COLUMN IF NOT EXISTS vendor_type TEXT DEFAULT 'VENDOR'
--> statement-breakpoint
ALTER TABLE vendors ADD COLUMN IF NOT EXISTS instagram_handle TEXT
--> statement-breakpoint
ALTER TABLE vendors ADD COLUMN IF NOT EXISTS youtube_handle TEXT
--> statement-breakpoint
ALTER TABLE vendors ADD COLUMN IF NOT EXISTS niche TEXT
--> statement-breakpoint
ALTER TABLE vendors ADD COLUMN IF NOT EXISTS follower_count INTEGER DEFAULT 0
--> statement-breakpoint
ALTER TABLE vendors ADD COLUMN IF NOT EXISTS engagement_rate TEXT
--> statement-breakpoint
ALTER TABLE vendors ADD COLUMN IF NOT EXISTS commercial_rate_per_reel REAL DEFAULT 0
--> statement-breakpoint
ALTER TABLE proposals ADD COLUMN IF NOT EXISTS share_token TEXT
--> statement-breakpoint
ALTER TABLE proposals ADD COLUMN IF NOT EXISTS pricing_tiers JSONB DEFAULT '[]'::jsonb
--> statement-breakpoint
ALTER TABLE proposals ADD COLUMN IF NOT EXISTS optional_add_ons JSONB DEFAULT '[]'::jsonb
--> statement-breakpoint
ALTER TABLE proposals ADD COLUMN IF NOT EXISTS selected_tier_id TEXT
--> statement-breakpoint
ALTER TABLE proposals ADD COLUMN IF NOT EXISTS selected_add_on_ids JSONB DEFAULT '[]'::jsonb
--> statement-breakpoint
ALTER TABLE proposals ADD COLUMN IF NOT EXISTS signature_name TEXT
--> statement-breakpoint
ALTER TABLE proposals ADD COLUMN IF NOT EXISTS signed_at TIMESTAMP WITH TIME ZONE
--> statement-breakpoint
ALTER TABLE payments ADD COLUMN IF NOT EXISTS tds_amount REAL DEFAULT 0
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS holidays (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      date TEXT NOT NULL,
      type TEXT DEFAULT 'NATIONAL' NOT NULL,
      is_paid BOOLEAN DEFAULT true NOT NULL,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL
    )
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS shoots (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      client_id TEXT REFERENCES clients(id) ON DELETE CASCADE,
      project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
      shoot_date TEXT NOT NULL,
      start_time TEXT,
      end_time TEXT,
      location_name TEXT,
      google_maps_url TEXT,
      status TEXT DEFAULT 'PLANNED' NOT NULL,
      crew_assignees JSONB DEFAULT '[]'::jsonb,
      equipment_list JSONB DEFAULT '[]'::jsonb,
      shot_list JSONB DEFAULT '[]'::jsonb,
      call_sheet_notes TEXT,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
      updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
      created_by TEXT REFERENCES users(id) ON DELETE SET NULL
    )
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS project_milestones (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      description TEXT,
      due_date TIMESTAMP WITH TIME ZONE,
      status TEXT DEFAULT 'PENDING' NOT NULL,
      completed_at TIMESTAMP WITH TIME ZONE,
      order_index INTEGER DEFAULT 0,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL,
      updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() NOT NULL
    )
