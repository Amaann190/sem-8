-- An expense charged to a client keeps the invoice it is on. Before this, generating a retainer invoice set the expense
-- to REIMBURSED, although nobody had paid the employee. The backfill links the expenses that were charged that way (same
-- transaction, so the same moment) so they are not charged twice; their status is left as it is.
ALTER TABLE "employee_expenses" ADD COLUMN IF NOT EXISTS "billed_invoice_id" text;--> statement-breakpoint
ALTER TABLE "employee_expenses" ADD CONSTRAINT "employee_expenses_billed_invoice_id_invoices_id_fk" FOREIGN KEY ("billed_invoice_id") REFERENCES "public"."invoices"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "employee_expenses_billed_invoice_id_idx" ON "employee_expenses" USING btree ("billed_invoice_id");--> statement-breakpoint
UPDATE "employee_expenses" e SET "billed_invoice_id" = i."id"
FROM "invoices" i
WHERE e."billed_invoice_id" IS NULL AND e."status" = 'REIMBURSED' AND e."client_id" = i."client_id"
  AND i."deleted_at" IS NULL AND i."status" IS DISTINCT FROM 'CANCELLED'
  AND i."notes" LIKE 'Monthly Retainer billing for%'
  AND e."reimbursed_at" BETWEEN i."created_at" - interval '10 seconds' AND i."created_at" + interval '10 seconds';
