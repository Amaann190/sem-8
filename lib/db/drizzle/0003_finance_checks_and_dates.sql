-- D-16 / D-22: CHECK constraints on money and text flags, and holidays.date becomes a real date column.
--
-- Safe on a database that already holds data: before each constraint is added, every existing row is tested against
-- it. If any row would violate a strict rule (non-negative money, true/false flags, date format) the migration stops with a message naming the table, the constraint and the
-- number of offending rows (the whole migration batch rolls back, nothing is half-applied). Fix or correct those
-- rows, then start the server again. The "total = subtotal - discounts + tax" rule is advisory: rows written by
-- older versions may not follow it, so when any existing row breaks it that one constraint is skipped with a
-- warning instead of blocking the deploy. A constraint that already exists is skipped, so re-running is safe.
DO $$
DECLARE
  spec record;
  bad bigint;
BEGIN
  FOR spec IN SELECT * FROM (VALUES
    ('attendance', 'attendance_date_format', $c$"attendance"."date" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'$c$, true),
    ('client_calendar_shares', 'client_calendar_shares_is_revoked_bool', $c$"client_calendar_shares"."is_revoked" IS NULL OR "client_calendar_shares"."is_revoked" IN ('true', 'false')$c$, true),
    ('client_social_accounts', 'client_social_accounts_is_active_bool', $c$"client_social_accounts"."is_active" IS NULL OR "client_social_accounts"."is_active" IN ('true', 'false')$c$, true),
    ('content_posts', 'content_posts_needs_revision_bool', $c$"content_posts"."needs_revision" IS NULL OR "content_posts"."needs_revision" IN ('true', 'false')$c$, true),
    ('content_posts', 'content_posts_is_fast_track_bool', $c$"content_posts"."is_fast_track" IS NULL OR "content_posts"."is_fast_track" IN ('true', 'false')$c$, true),
    ('invoice_items', 'invoice_items_non_negative', $c$"invoice_items"."qty" >= 0 AND "invoice_items"."unit_price" >= 0 AND ("invoice_items"."tax_percent" IS NULL OR ("invoice_items"."tax_percent" >= 0 AND "invoice_items"."tax_percent" <= 100)) AND ("invoice_items"."discount" IS NULL OR "invoice_items"."discount" >= 0)$c$, true),
    ('invoices', 'invoices_total_matches_parts', $c$"invoices"."total" = "invoices"."subtotal" - "invoices"."discount_amount" + "invoices"."tax_amount"$c$, false),
    ('invoices', 'invoices_money_non_negative', $c$"invoices"."subtotal" >= 0 AND "invoices"."tax_amount" >= 0 AND "invoices"."cgst_amount" >= 0 AND "invoices"."sgst_amount" >= 0 AND "invoices"."igst_amount" >= 0 AND "invoices"."discount" >= 0 AND "invoices"."discount_amount" >= 0 AND "invoices"."total" >= 0$c$, true),
    ('leave_requests', 'leave_requests_dates_format', $c$"leave_requests"."start_date" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND "leave_requests"."end_date" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'$c$, true),
    ('payments', 'payments_amounts_non_negative', $c$"payments"."amount" >= 0 AND ("payments"."tds_amount" IS NULL OR "payments"."tds_amount" >= 0)$c$, true),
    ('purchase_order_items', 'purchase_order_items_non_negative', $c$"purchase_order_items"."qty" >= 0 AND "purchase_order_items"."unit_price" >= 0 AND ("purchase_order_items"."tax_percent" IS NULL OR ("purchase_order_items"."tax_percent" >= 0 AND "purchase_order_items"."tax_percent" <= 100)) AND ("purchase_order_items"."discount" IS NULL OR "purchase_order_items"."discount" >= 0)$c$, true),
    ('purchase_orders', 'purchase_orders_total_matches_parts', $c$"purchase_orders"."total" = "purchase_orders"."subtotal" - "purchase_orders"."discount_amount" + "purchase_orders"."tax_amount"$c$, false),
    ('purchase_orders', 'purchase_orders_itc_eligible_bool', $c$"purchase_orders"."itc_eligible" IS NULL OR "purchase_orders"."itc_eligible" IN ('true', 'false')$c$, true),
    ('purchase_orders', 'purchase_orders_money_non_negative', $c$"purchase_orders"."subtotal" >= 0 AND "purchase_orders"."tax_amount" >= 0 AND "purchase_orders"."cgst_amount" >= 0 AND "purchase_orders"."sgst_amount" >= 0 AND "purchase_orders"."igst_amount" >= 0 AND "purchase_orders"."discount" >= 0 AND "purchase_orders"."discount_amount" >= 0 AND "purchase_orders"."total" >= 0$c$, true),
    ('quotation_items', 'quotation_items_non_negative', $c$"quotation_items"."qty" >= 0 AND "quotation_items"."unit_price" >= 0 AND ("quotation_items"."tax_percent" IS NULL OR ("quotation_items"."tax_percent" >= 0 AND "quotation_items"."tax_percent" <= 100)) AND ("quotation_items"."discount" IS NULL OR "quotation_items"."discount" >= 0)$c$, true),
    ('quotations', 'quotations_total_matches_parts', $c$"quotations"."total" = "quotations"."subtotal" - "quotations"."discount_amount" + "quotations"."tax_amount"$c$, false),
    ('quotations', 'quotations_is_proforma_bool', $c$"quotations"."is_proforma" IS NULL OR "quotations"."is_proforma" IN ('true', 'false')$c$, true),
    ('quotations', 'quotations_money_non_negative', $c$"quotations"."subtotal" >= 0 AND "quotations"."tax_amount" >= 0 AND "quotations"."cgst_amount" >= 0 AND "quotations"."sgst_amount" >= 0 AND "quotations"."igst_amount" >= 0 AND "quotations"."discount" >= 0 AND "quotations"."discount_amount" >= 0 AND "quotations"."total" >= 0$c$, true),
    ('tasks', 'tasks_is_recurring_bool', $c$"tasks"."is_recurring" IS NULL OR "tasks"."is_recurring" IN ('true', 'false')$c$, true)
  ) AS v(tbl, cname, expr, strict)
  LOOP
    IF EXISTS (
      SELECT 1 FROM pg_constraint c
      WHERE c.conname = spec.cname AND c.conrelid = to_regclass(format('%I', spec.tbl))
    ) THEN
      CONTINUE;
    END IF;
    EXECUTE format('SELECT count(*) FROM %I WHERE (%s) IS FALSE', spec.tbl, spec.expr) INTO bad;
    IF bad > 0 AND NOT spec.strict THEN
      -- Old data (written before totals were computed by the server) may not follow the totals rule. Such a rule
      -- cannot be enforced without rejecting every later edit of those rows, so it is left off and reported.
      RAISE WARNING 'Skipped constraint % on table %: % existing row(s) do not satisfy it (%). New databases get it; this one does not until those rows are corrected.',
        spec.cname, spec.tbl, bad, spec.expr;
      CONTINUE;
    END IF;
    IF bad > 0 THEN
      RAISE EXCEPTION 'Cannot add constraint % on table %: % existing row(s) break the rule (%). Correct those rows (for example with a SELECT using the opposite of the rule), then restart the server.',
        spec.cname, spec.tbl, bad, spec.expr;
    END IF;
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (%s)', spec.tbl, spec.cname, spec.expr);
  END LOOP;
END
$$;
--> statement-breakpoint
-- holidays.date: text -> date. Only done when the column is still text and every value is a real calendar date.
DO $$
DECLARE
  col_type text;
  bad bigint;
BEGIN
  SELECT data_type INTO col_type FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'holidays' AND column_name = 'date';
  IF col_type IS NULL OR col_type = 'date' THEN
    RETURN;
  END IF;
  SELECT count(*) INTO bad FROM holidays WHERE "date" !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$';
  IF bad > 0 THEN
    RAISE EXCEPTION 'Cannot convert holidays.date to a date column: % row(s) are not in YYYY-MM-DD form. Correct or delete them, then restart the server.', bad;
  END IF;
  BEGIN
    ALTER TABLE "holidays" ALTER COLUMN "date" SET DATA TYPE date USING "date"::date;
  EXCEPTION WHEN others THEN
    RAISE EXCEPTION 'Cannot convert holidays.date to a date column: a value is not a real calendar date (%). Correct or delete it, then restart the server.', SQLERRM;
  END;
END
$$;
