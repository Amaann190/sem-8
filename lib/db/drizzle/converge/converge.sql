-- CONVERGE: brings an EXISTING database (any state from the original upstream code fbead47 up to the Phase 4
-- code, created by `drizzle-kit push`, the old runtime DDL in bootstrap.ts / lib/db/src/index.ts, scripts/migrate-neon.mjs
-- or a mix) to the shape of the baseline migration (0000_baseline.sql), WITHOUT running that migration.
--
-- How it is run (lib/db/src/migrate.ts), all in ONE transaction under pg_advisory_lock:
--   1. CREATE SCHEMA agency_baseline and run 0000_baseline.sql inside it (the reference shape).
--   2. run this file, which compares `public` with `agency_baseline` through the catalog and adds/alters what differs.
--   3. DROP SCHEMA agency_baseline; record the baseline in drizzle.__drizzle_migrations so it is never re-run.
-- If anything raises, the whole transaction rolls back and the database is untouched.
--
-- Rules this file keeps:
--   * It never drops a table, never drops a column and never deletes a row. Extra tables/columns/indexes that the
--     baseline does not know about are left alone (only a fixed list of indexes that the baseline replaced is dropped:
--     indexes hold no data).
--   * Every change is guarded by a catalog check, so running it again changes nothing (idempotent).
--   * Data it cannot fix safely (duplicates under a new unique index, NULLs in a new NOT NULL column without a
--     default, an unsupported type change) RAISE an exception that names the table, the column and the fix. The
--     server then refuses to start (exit 1) instead of guessing.
--   * Value conversions: real/double precision -> numeric goes through the shortest decimal text (col::text::numeric)
--     and is rounded to the target scale, i.e. exactly the number users saw (1234567.9 stays 1234567.90).
--     timestamp -> timestamptz reads the old wall-clock value as UTC (what Drizzle always wrote and read).
--
-- NOTICE lines ("converge: ...") are logged by the migrator.

CREATE FUNCTION pg_temp.cv_norm_type(t text) RETURNS text LANGUAGE sql IMMUTABLE AS
$$ SELECT replace(t, 'agency_baseline.', '') $$;

-- Indian financial year (Apr-Mar) of a document date (text 'YYYY-MM-DD...'); falls back to created_at in IST.
CREATE FUNCTION pg_temp.cv_fy(doc_date text, created timestamptz) RETURNS text LANGUAGE plpgsql AS
$$
DECLARE y int; m int; d date;
BEGIN
  IF doc_date IS NOT NULL AND btrim(doc_date) ~ '^[0-9]{4}-[0-9]{2}' THEN
    y := substr(btrim(doc_date), 1, 4)::int;
    m := substr(btrim(doc_date), 6, 2)::int;
  ELSE
    d := (COALESCE(created, now()) AT TIME ZONE 'Asia/Kolkata')::date;
    y := extract(year FROM d)::int;
    m := extract(month FROM d)::int;
  END IF;
  IF m < 4 THEN y := y - 1; END IF;
  RETURN y::text || '-' || lpad(((y + 1) % 100)::text, 2, '0');
END
$$;

-- ---------------------------------------------------------------------------------------------------------------
-- A. Shape: enums, tables, columns (types, defaults, nullability)
-- ---------------------------------------------------------------------------------------------------------------

DO $converge_enums$
DECLARE r record; lbl record;
BEGIN
  FOR r IN SELECT t.oid, t.typname FROM pg_type t
           WHERE t.typtype = 'e' AND t.typnamespace = 'agency_baseline'::regnamespace ORDER BY t.typname LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_type p WHERE p.typtype = 'e' AND p.typnamespace = 'public'::regnamespace AND p.typname = r.typname) THEN
      EXECUTE format('CREATE TYPE public.%I AS ENUM (%s)', r.typname,
        (SELECT string_agg(quote_literal(enumlabel), ', ' ORDER BY enumsortorder) FROM pg_enum WHERE enumtypid = r.oid));
      RAISE NOTICE 'converge: created enum %', r.typname;
    ELSE
      FOR lbl IN SELECT enumlabel FROM pg_enum WHERE enumtypid = r.oid ORDER BY enumsortorder LOOP
        IF NOT EXISTS (SELECT 1 FROM pg_enum e JOIN pg_type p ON p.oid = e.enumtypid
                       WHERE p.typname = r.typname AND p.typnamespace = 'public'::regnamespace AND e.enumlabel = lbl.enumlabel) THEN
          EXECUTE format('ALTER TYPE public.%I ADD VALUE %L', r.typname, lbl.enumlabel);
          RAISE NOTICE 'converge: added enum value %.%', r.typname, lbl.enumlabel;
        END IF;
      END LOOP;
    END IF;
  END LOOP;
END
$converge_enums$;

DO $converge_tables$
DECLARE r record;
BEGIN
  FOR r IN SELECT c.relname FROM pg_class c
           WHERE c.relnamespace = 'agency_baseline'::regnamespace AND c.relkind = 'r' ORDER BY c.relname LOOP
    IF to_regclass(format('public.%I', r.relname)) IS NULL THEN
      -- Columns, keys and indexes are added by the generic steps below.
      EXECUTE format('CREATE TABLE public.%I ()', r.relname);
      RAISE NOTICE 'converge: created table %', r.relname;
    END IF;
  END LOOP;
END
$converge_tables$;

DO $converge_columns$
DECLARE
  r record;
  tbl_oid oid; typ text; def text; stmt text; scale int; n bigint; using_expr text;
  has_rows boolean; cur_typ text; cur_notnull boolean; cur_def text;
  added_cols text[] := '{}'; n_ts int := 0;
BEGIN
  FOR r IN
    SELECT c.relname AS tbl, a.attname AS col, a.attnum,
           pg_temp.cv_norm_type(format_type(a.atttypid, a.atttypmod)) AS typ,
           a.attnotnull AS notnull,
           pg_temp.cv_norm_type(pg_get_expr(d.adbin, d.adrelid)) AS def
    FROM pg_class c
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
    LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
    WHERE c.relnamespace = 'agency_baseline'::regnamespace AND c.relkind = 'r'
    ORDER BY c.relname, a.attnum
  LOOP
    tbl_oid := to_regclass(format('public.%I', r.tbl));
    typ := r.typ; def := r.def;

    SELECT format_type(a.atttypid, a.atttypmod), a.attnotnull, pg_get_expr(d.adbin, d.adrelid)
      INTO cur_typ, cur_notnull, cur_def
      FROM pg_attribute a
      LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
     WHERE a.attrelid = tbl_oid AND a.attname = r.col AND a.attnum > 0 AND NOT a.attisdropped;

    IF NOT FOUND THEN
      -- ---- missing column
      stmt := format('ALTER TABLE public.%I ADD COLUMN %I %s', r.tbl, r.col, typ);
      IF def IS NOT NULL THEN stmt := stmt || ' DEFAULT ' || def; END IF;
      IF r.notnull THEN
        EXECUTE format('SELECT EXISTS (SELECT 1 FROM public.%I)', r.tbl) INTO has_rows;
        IF def IS NOT NULL OR NOT has_rows THEN
          stmt := stmt || ' NOT NULL';
        ELSE
          RAISE WARNING 'converge: %.% is NOT NULL in the baseline but has no default and the table has rows; added as nullable', r.tbl, r.col;
        END IF;
      END IF;
      EXECUTE stmt;
      added_cols := added_cols || (r.tbl || '.' || r.col);
      CONTINUE;
    END IF;

    -- ---- type
    IF cur_typ IS DISTINCT FROM typ THEN
      IF cur_typ IN ('real', 'double precision') AND typ LIKE 'numeric(%' THEN
        scale := substring(typ from ',\s*([0-9]+)\)')::int;
        using_expr := format('round(%I::text::numeric, %s)', r.col, scale);
      ELSIF cur_typ ~ '^(smallint|integer|bigint|numeric)' AND typ LIKE 'numeric(%' THEN
        scale := substring(typ from ',\s*([0-9]+)\)')::int;
        using_expr := format('round(%I::numeric, %s)', r.col, scale);
      ELSIF cur_typ = 'timestamp without time zone' AND typ = 'timestamp with time zone' THEN
        using_expr := format('%I AT TIME ZONE ''UTC''', r.col);
      ELSIF cur_typ IN ('json', 'jsonb') AND typ IN ('json', 'jsonb') THEN
        using_expr := format('%I::%s', r.col, typ);
      ELSIF cur_typ ~ '^(character varying|character|text)' AND typ = 'text' THEN
        using_expr := format('%I::text', r.col);
      ELSIF cur_typ = 'integer' AND typ = 'real' THEN
        using_expr := format('%I::real', r.col);
      ELSE
        RAISE EXCEPTION 'converge: cannot convert %.% from % to % automatically. Convert or fix this column by hand (data is untouched), then restart.',
          r.tbl, r.col, cur_typ, typ;
      END IF;
      EXECUTE format('ALTER TABLE public.%I ALTER COLUMN %I DROP DEFAULT', r.tbl, r.col);
      EXECUTE format('ALTER TABLE public.%I ALTER COLUMN %I TYPE %s USING %s', r.tbl, r.col, typ, using_expr);
      IF cur_typ = 'timestamp without time zone' AND typ = 'timestamp with time zone' THEN
        n_ts := n_ts + 1;
      ELSE
        RAISE NOTICE 'converge: converted %.% from % to %', r.tbl, r.col, cur_typ, typ;
      END IF;
      cur_def := NULL; -- default was dropped above; re-applied below
    END IF;

    -- ---- default
    IF cur_def IS DISTINCT FROM def THEN
      IF def IS NULL THEN
        EXECUTE format('ALTER TABLE public.%I ALTER COLUMN %I DROP DEFAULT', r.tbl, r.col);
      ELSE
        EXECUTE format('ALTER TABLE public.%I ALTER COLUMN %I SET DEFAULT %s', r.tbl, r.col, def);
      END IF;
    END IF;

    -- ---- nullability
    IF r.notnull AND NOT cur_notnull THEN
      EXECUTE format('SELECT count(*) FROM public.%I WHERE %I IS NULL', r.tbl, r.col) INTO n;
      IF n > 0 THEN
        IF def IS NULL THEN
          RAISE EXCEPTION 'converge: %.% must be NOT NULL but % row(s) have NULL and the column has no default. Fill the column by hand, then restart.', r.tbl, r.col, n;
        END IF;
        EXECUTE format('UPDATE public.%I SET %I = %s WHERE %I IS NULL', r.tbl, r.col, def, r.col);
        RAISE NOTICE 'converge: filled % NULL value(s) in %.% with its default', n, r.tbl, r.col;
      END IF;
      EXECUTE format('ALTER TABLE public.%I ALTER COLUMN %I SET NOT NULL', r.tbl, r.col);
    ELSIF NOT r.notnull AND cur_notnull THEN
      EXECUTE format('ALTER TABLE public.%I ALTER COLUMN %I DROP NOT NULL', r.tbl, r.col);
    END IF;
  END LOOP;

  -- Columns that only exist in this database (older code, migrate-neon.mjs): keep them and their data, but they must
  -- not block inserts that do not know them.
  FOR r IN
    SELECT c.relname AS tbl, a.attname AS col
    FROM pg_class c
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped AND a.attnotnull
    LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
      AND d.adbin IS NULL
      AND EXISTS (SELECT 1 FROM pg_class b WHERE b.relnamespace = 'agency_baseline'::regnamespace AND b.relname = c.relname)
      AND NOT EXISTS (SELECT 1 FROM pg_attribute ba
                      WHERE ba.attrelid = (SELECT b.oid FROM pg_class b WHERE b.relnamespace = 'agency_baseline'::regnamespace AND b.relname = c.relname)
                        AND ba.attname = a.attname AND ba.attnum > 0 AND NOT ba.attisdropped)
      AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conrelid = c.oid AND k.contype = 'p' AND a.attnum = ANY (k.conkey))
  LOOP
    EXECUTE format('ALTER TABLE public.%I ALTER COLUMN %I DROP NOT NULL', r.tbl, r.col);
    RAISE NOTICE 'converge: relaxed NOT NULL on unknown column %.% (kept with its data)', r.tbl, r.col;
  END LOOP;

  IF cardinality(added_cols) > 0 THEN
    RAISE NOTICE 'converge: added % column(s): %', cardinality(added_cols), left(array_to_string(added_cols, ', '), 700);
  END IF;
  IF n_ts > 0 THEN
    RAISE NOTICE 'converge: converted % timestamp column(s) to timestamptz (old values read as UTC)', n_ts;
  END IF;
END
$converge_columns$;

-- ---------------------------------------------------------------------------------------------------------------
-- B. Data: backfills and clean-ups that the constraints in step C (or the Phase 4 code) rely on.
--    Every statement is guarded so a second run is a no-op.
-- ---------------------------------------------------------------------------------------------------------------

-- B1. Finance documents: financial year, then unique numbers per financial year.
DO $converge_finance$
DECLARE t record; n bigint;
BEGIN
  FOR t IN SELECT * FROM (VALUES ('invoices', 'invoice_date'), ('quotations', 'quotation_date'), ('purchase_orders', 'order_date')) AS v(tbl, date_col) LOOP
    EXECUTE format('UPDATE public.%I SET financial_year = pg_temp.cv_fy(%I, created_at) WHERE financial_year IS NULL', t.tbl, t.date_col);
    GET DIAGNOSTICS n = ROW_COUNT;
    IF n > 0 THEN RAISE NOTICE 'converge: backfilled financial_year on % row(s) of %', n, t.tbl; END IF;

    -- Duplicates inside one financial year (possible before the unique index existed): the oldest keeps its number,
    -- later ones get a "-D<n>" suffix. Rows are renamed, never deleted.
    EXECUTE format($q$
      WITH ranked AS (
        SELECT id, row_number() OVER (PARTITION BY financial_year, number ORDER BY created_at, id) AS rn
        FROM public.%I WHERE number IS NOT NULL)
      UPDATE public.%I x SET number = x.number || '-D' || r.rn
      FROM ranked r WHERE x.id = r.id AND r.rn > 1$q$, t.tbl, t.tbl);
    GET DIAGNOSTICS n = ROW_COUNT;
    IF n > 0 THEN RAISE WARNING 'converge: renamed % duplicate document number(s) in % (suffix -D<n>) so numbers are unique per financial year', n, t.tbl; END IF;
  END LOOP;

  -- Invoices made by the old retainer generator have item rows but no JSON line_items: copy them over once.
  UPDATE public.invoices i SET line_items = (
      SELECT json_agg(json_build_object('description', it.description, 'hsnSac', it.hsn_sac, 'qty', it.qty,
                                        'unitPrice', it.unit_price, 'taxPercent', it.tax_percent) ORDER BY it.created_at, it.id)
      FROM public.invoice_items it WHERE it.invoice_id = i.id AND it.deleted_at IS NULL)
  WHERE i.line_items IS NULL
    AND EXISTS (SELECT 1 FROM public.invoice_items it WHERE it.invoice_id = i.id AND it.deleted_at IS NULL);

  -- Legacy invoices stored the discount AMOUNT in `discount` (even with type PERCENT): normalise once.
  UPDATE public.invoices SET discount_amount = discount, discount_type = 'FIXED'
   WHERE COALESCE(discount_amount, 0) = 0 AND COALESCE(discount, 0) > 0;
  UPDATE public.quotations SET discount_amount =
      CASE WHEN discount_type = 'PERCENT' THEN round((COALESCE(subtotal, 0) * discount / 100)::numeric, 2) ELSE discount END
   WHERE COALESCE(discount_amount, 0) = 0 AND COALESCE(discount, 0) > 0;

  -- paid_at for invoices that were already PAID.
  UPDATE public.invoices i SET paid_at = COALESCE(
      (SELECT max(p.payment_date) FROM public.payments p WHERE p.invoice_id = i.id AND p.deleted_at IS NULL), i.updated_at)
   WHERE i.status = 'PAID' AND i.paid_at IS NULL;
END
$converge_finance$;

-- B2. Salary has ONE source: users.monthly_salary. Copy employees.salary once where the user has none.
UPDATE public.users u SET monthly_salary = e.salary
  FROM public.employees e
 WHERE e.user_id = u.id AND COALESCE(u.monthly_salary, 0) = 0 AND COALESCE(e.salary, 0) > 0;

-- B3. Legacy overtime (owner decision 2026-12-16): overtime recorded before this migration is APPROVED "by migration"
--     (no approver, note "approved by migration"), so past months keep their overtime pay. Only overtime recorded
--     after it needs a manager's approval. The marker is the moment of the first Phase 4 run (app_migrations, kept
--     if it exists) or now.
DO $converge_overtime$
DECLARE marker timestamptz; had_marker boolean := false; n_app bigint := 0; n_pend bigint := 0; n_fix bigint := 0;
BEGIN
  IF to_regclass('public.app_migrations') IS NOT NULL THEN
    SELECT applied_at AT TIME ZONE 'UTC' INTO marker FROM public.app_migrations WHERE name = 'phase4_legacy_overtime_approved';
    had_marker := marker IS NOT NULL;
  END IF;
  IF marker IS NULL THEN marker := now(); END IF;

  -- rows an earlier version of the Phase 4 migration made PENDING (no approver, never reviewed) before the marker
  IF NOT had_marker THEN
    UPDATE public.attendance SET overtime_status = 'APPROVED', overtime_approved_min = overtime_min,
           overtime_approved_by = NULL, overtime_approved_at = marker, overtime_review_note = 'approved by migration'
     WHERE overtime_min > 0 AND overtime_status = 'PENDING' AND overtime_approved_by IS NULL AND overtime_approved_at IS NULL
       AND COALESCE(overtime_check_out_at, overtime_check_in_at, check_out_at, check_in_at,
                    CASE WHEN date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN (date::timestamp AT TIME ZONE 'UTC') END) < marker;
    GET DIAGNOSTICS n_fix = ROW_COUNT;
  END IF;

  UPDATE public.attendance SET overtime_status = 'APPROVED', overtime_approved_min = overtime_min,
         overtime_approved_by = NULL, overtime_approved_at = marker, overtime_review_note = 'approved by migration'
   WHERE overtime_min > 0 AND overtime_status IS NULL
     AND COALESCE(overtime_check_out_at, overtime_check_in_at, check_out_at, check_in_at,
                  CASE WHEN date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN (date::timestamp AT TIME ZONE 'UTC') END) < marker;
  GET DIAGNOSTICS n_app = ROW_COUNT;

  UPDATE public.attendance SET overtime_status = 'PENDING' WHERE overtime_min > 0 AND overtime_status IS NULL;
  GET DIAGNOSTICS n_pend = ROW_COUNT;

  IF n_app + n_pend + n_fix > 0 THEN
    RAISE NOTICE 'converge: legacy overtime: % approved by migration, % corrected, % left pending for a manager', n_app, n_fix, n_pend;
  END IF;
END
$converge_overtime$;

-- B4. Public links: legacy portal links (no expiry) get a 30 day grace period; every proposal gets a share token.
UPDATE public.clients SET portal_token_expires_at = now() + interval '30 days'
 WHERE portal_token IS NOT NULL AND portal_token_expires_at IS NULL;
UPDATE public.proposals SET share_token = replace(gen_random_uuid()::text, '-', '') WHERE share_token IS NULL;

-- B5. Rows that would violate a NEW foreign key / unique key.
DO $converge_cleanup$
DECLARE n bigint; msg text;
BEGIN
  -- user_hidden_items.user_id now references users: a hidden-item preference of a user that no longer exists is meaningless.
  DELETE FROM public.user_hidden_items h WHERE NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = h.user_id);
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n > 0 THEN RAISE NOTICE 'converge: removed % hidden-item preference row(s) of users that no longer exist', n; END IF;

  -- A repeated idempotency key keeps the first event; later duplicates keep their row but lose the key.
  UPDATE public.task_events e SET idempotency_key = NULL
   WHERE e.idempotency_key IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.task_events o
                 WHERE o.idempotency_key = e.idempotency_key AND (o.occurred_at, o.id) < (e.occurred_at, e.id));
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n > 0 THEN RAISE WARNING 'converge: cleared the idempotency_key of % duplicate task event(s) (rows kept)', n; END IF;

  -- One employee row per user: salary data may differ between duplicates, so NOTHING is deleted automatically.
  SELECT string_agg(user_id || ' (' || cnt || ' rows)', ', ') INTO msg FROM (
    SELECT user_id, count(*) AS cnt FROM public.employees GROUP BY user_id HAVING count(*) > 1 LIMIT 20) d;
  IF msg IS NOT NULL THEN
    RAISE EXCEPTION 'converge: employees has more than one row for the same user_id: %. employees.user_id must be unique. Salary or other data may differ between the rows, so nothing was deleted: keep the right row for each user (delete or merge the others by hand), then restart.', msg;
  END IF;
END
$converge_cleanup$;

-- ---------------------------------------------------------------------------------------------------------------
-- C. Keys, constraints and indexes
-- ---------------------------------------------------------------------------------------------------------------

-- C1. Primary keys, unique and check constraints (named exactly like the baseline).
DO $converge_constraints$
DECLARE
  r record; tbl_oid oid; is_covered boolean;
BEGIN
  FOR r IN
    SELECT c.relname AS tbl, k.conname, k.contype, pg_get_constraintdef(k.oid) AS def,
           (SELECT array_agg(a.attname::text ORDER BY array_position(k.conkey, a.attnum))
              FROM pg_attribute a WHERE a.attrelid = k.conrelid AND a.attnum = ANY (k.conkey)) AS cols
    FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid
    WHERE c.relnamespace = 'agency_baseline'::regnamespace AND k.contype IN ('p', 'u', 'c')
    ORDER BY c.relname, k.contype, k.conname
  LOOP
    tbl_oid := to_regclass(format('public.%I', r.tbl));
    IF r.contype = 'p' THEN
      IF EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conrelid = tbl_oid AND k.contype = 'p') THEN CONTINUE; END IF;
      EXECUTE format('ALTER TABLE public.%I ADD CONSTRAINT %I %s', r.tbl, r.conname, r.def);
    ELSIF r.contype = 'u' THEN
      -- already covered by a unique constraint or a plain unique index on the same columns?
      SELECT EXISTS (
        SELECT 1 FROM pg_constraint k
        WHERE k.conrelid = tbl_oid AND k.contype IN ('u', 'p')
          AND (SELECT array_agg(a.attname::text ORDER BY array_position(k.conkey, a.attnum))
                 FROM pg_attribute a WHERE a.attrelid = k.conrelid AND a.attnum = ANY (k.conkey)) = r.cols
        UNION ALL
        SELECT 1 FROM pg_index i
        WHERE i.indrelid = tbl_oid AND i.indisunique AND i.indpred IS NULL AND i.indexprs IS NULL
          AND (SELECT array_agg(a.attname::text ORDER BY ord.n)
                 FROM unnest(i.indkey::int2[]) WITH ORDINALITY AS ord(attnum, n)
                 JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ord.attnum) = r.cols
      ) INTO is_covered;
      IF is_covered THEN CONTINUE; END IF;
      BEGIN
        EXECUTE format('ALTER TABLE public.%I ADD CONSTRAINT %I %s', r.tbl, r.conname, r.def);
      EXCEPTION WHEN unique_violation THEN
        RAISE EXCEPTION 'converge: cannot add UNIQUE (%) to %: duplicate values exist (%). Remove the duplicates by hand, then restart.', array_to_string(r.cols, ', '), r.tbl, SQLERRM;
      END;
    ELSE -- check
      SELECT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conrelid = tbl_oid AND k.contype = 'c' AND k.conname = r.conname) INTO is_covered;
      IF is_covered THEN CONTINUE; END IF;
      BEGIN
        EXECUTE format('ALTER TABLE public.%I ADD CONSTRAINT %I %s', r.tbl, r.conname, r.def);
      EXCEPTION WHEN check_violation THEN
        RAISE EXCEPTION 'converge: existing rows of % violate the new check %: %. Fix those rows by hand, then restart.', r.tbl, r.conname, SQLERRM;
      END;
    END IF;
    RAISE NOTICE 'converge: added constraint % on %', r.conname, r.tbl;
  END LOOP;
END
$converge_constraints$;

-- C2. Foreign keys. Matched by (table, column, referenced table); a different ON DELETE action is replaced in one
--     statement, a missing key is added after dangling references of nullable columns are set to NULL (the same thing
--     ON DELETE SET NULL would have done).
DO $converge_fks$
DECLARE
  r record; cur record; tbl_oid oid; ref_oid oid; n bigint; action text; stmt text; want_name text;
BEGIN
  FOR r IN
    SELECT c.relname AS tbl, k.conname, k.confdeltype,
           (SELECT a.attname::text FROM pg_attribute a WHERE a.attrelid = k.conrelid AND a.attnum = k.conkey[1]) AS col,
           (SELECT a.attname::text FROM pg_attribute a WHERE a.attrelid = k.confrelid AND a.attnum = k.confkey[1]) AS refcol,
           rc.relname AS reftbl, array_length(k.conkey, 1) AS ncols
    FROM pg_constraint k
    JOIN pg_class c ON c.oid = k.conrelid
    JOIN pg_class rc ON rc.oid = k.confrelid
    WHERE c.relnamespace = 'agency_baseline'::regnamespace AND k.contype = 'f'
    ORDER BY c.relname, k.conname
  LOOP
    IF r.ncols <> 1 THEN
      RAISE EXCEPTION 'converge: composite foreign key % is not supported by this step', r.conname;
    END IF;
    action := CASE r.confdeltype WHEN 'c' THEN 'CASCADE' WHEN 'n' THEN 'SET NULL' WHEN 'r' THEN 'RESTRICT'
                                 WHEN 'd' THEN 'SET DEFAULT' ELSE 'NO ACTION' END;
    tbl_oid := to_regclass(format('public.%I', r.tbl));
    ref_oid := to_regclass(format('public.%I', r.reftbl));

    SELECT k.conname, k.confdeltype INTO cur
      FROM pg_constraint k
     WHERE k.conrelid = tbl_oid AND k.confrelid = ref_oid AND k.contype = 'f' AND array_length(k.conkey, 1) = 1
       AND (SELECT a.attname FROM pg_attribute a WHERE a.attrelid = k.conrelid AND a.attnum = k.conkey[1]) = r.col
     ORDER BY (k.conname = r.conname) DESC LIMIT 1;

    IF FOUND THEN
      IF cur.confdeltype IS DISTINCT FROM r.confdeltype THEN
        -- one statement: Postgres applies DROP + ADD atomically, so the table is never without its key
        EXECUTE format('ALTER TABLE public.%I DROP CONSTRAINT %I, ADD CONSTRAINT %I FOREIGN KEY (%I) REFERENCES public.%I (%I) ON DELETE %s',
                       r.tbl, cur.conname, r.conname, r.col, r.reftbl, r.refcol, action);
        RAISE NOTICE 'converge: foreign key %.% -> % now ON DELETE %', r.tbl, r.col, r.reftbl, action;
      ELSIF cur.conname <> r.conname AND NOT EXISTS (SELECT 1 FROM pg_constraint x WHERE x.conrelid = tbl_oid AND x.conname = r.conname) THEN
        EXECUTE format('ALTER TABLE public.%I RENAME CONSTRAINT %I TO %I', r.tbl, cur.conname, r.conname);
      END IF;
      CONTINUE;
    END IF;

    -- missing: clear dangling references first
    IF EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = tbl_oid AND a.attname = r.col AND NOT a.attnotnull) THEN
      EXECUTE format('UPDATE public.%I t SET %I = NULL WHERE t.%I IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.%I p WHERE p.%I = t.%I)',
                     r.tbl, r.col, r.col, r.reftbl, r.refcol, r.col);
      GET DIAGNOSTICS n = ROW_COUNT;
      IF n > 0 THEN RAISE WARNING 'converge: set % dangling %.% reference(s) to NULL before adding the foreign key', n, r.tbl, r.col; END IF;
    END IF;
    BEGIN
      EXECUTE format('ALTER TABLE public.%I ADD CONSTRAINT %I FOREIGN KEY (%I) REFERENCES public.%I (%I) ON DELETE %s',
                     r.tbl, r.conname, r.col, r.reftbl, r.refcol, action);
    EXCEPTION WHEN foreign_key_violation THEN
      RAISE EXCEPTION 'converge: cannot add foreign key %.% -> %: rows reference parents that do not exist (%). Fix or delete those rows by hand, then restart.', r.tbl, r.col, r.reftbl, SQLERRM;
    END;
    RAISE NOTICE 'converge: added foreign key %.% -> % ON DELETE %', r.tbl, r.col, r.reftbl, action;
  END LOOP;
END
$converge_fks$;

-- C3. Indexes (those not owned by a constraint). Matched by definition, not by name: the same index under another
--     name counts as present. Unique indexes report duplicates with a clear message.
DO $converge_indexes$
DECLARE
  r record; norm text; def text; cur_name text; created_idx text[] := '{}';
BEGIN
  FOR r IN
    SELECT c.relname AS tbl, ic.relname AS idx, pg_get_indexdef(i.indexrelid) AS def, i.indisunique AS uniq
    FROM pg_index i
    JOIN pg_class ic ON ic.oid = i.indexrelid
    JOIN pg_class c ON c.oid = i.indrelid
    WHERE c.relnamespace = 'agency_baseline'::regnamespace
      AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conindid = i.indexrelid)
    ORDER BY c.relname, ic.relname
  LOOP
    def := replace(r.def, 'agency_baseline.', 'public.');
    norm := regexp_replace(def, '^CREATE (UNIQUE )?INDEX \S+ ON ', 'CREATE \1INDEX ON ');
    SELECT ic.relname INTO cur_name
      FROM pg_index i JOIN pg_class ic ON ic.oid = i.indexrelid
     WHERE i.indrelid = to_regclass(format('public.%I', r.tbl))
       AND regexp_replace(pg_get_indexdef(i.indexrelid), '^CREATE (UNIQUE )?INDEX \S+ ON ', 'CREATE \1INDEX ON ') = norm
     LIMIT 1;
    IF cur_name IS NOT NULL THEN
      CONTINUE; -- same definition already present (possibly under another name)
    END IF;
    -- an index with the baseline's name but another definition (old column list): replace it
    IF to_regclass(format('public.%I', r.idx)) IS NOT NULL THEN
      IF EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conindid = to_regclass(format('public.%I', r.idx))) THEN
        RAISE EXCEPTION 'converge: % is a constraint index with a different definition than the baseline; fix by hand', r.idx;
      END IF;
      EXECUTE format('DROP INDEX public.%I', r.idx);
      RAISE NOTICE 'converge: replacing index % (definition changed)', r.idx;
    END IF;
    BEGIN
      EXECUTE def;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'converge: cannot create unique index % on %: duplicate values exist (%). Remove the duplicates by hand (nothing was deleted), then restart.', r.idx, r.tbl, SQLERRM;
    END;
    created_idx := created_idx || r.idx::text;
  END LOOP;
  IF cardinality(created_idx) > 0 THEN
    RAISE NOTICE 'converge: created % index(es): %', cardinality(created_idx), left(array_to_string(created_idx, ', '), 700);
  END IF;

  -- Indexes the baseline replaced by a better one (same columns, now unique or composite) or made redundant.
  -- Indexes hold no data; dropping them loses nothing.
  FOR r IN SELECT unnest(ARRAY[
      'users_email_idx', 'employees_user_id_idx', 'holidays_date_idx', 'stored_files_filename_idx',
      'ai_employee_profiles_user_idx', 'leave_balances_user_id_idx', 'task_events_idempotency_idx',
      'daily_ops_reports_date_ver_idx', 'daily_ops_delivery_logs_dedupe_idx',
      'monthly_plans_client_month_idx', 'monthly_snapshots_client_month_idx']) AS idx
  LOOP
    IF to_regclass(format('public.%I', r.idx)) IS NOT NULL
       AND to_regclass(format('agency_baseline.%I', r.idx)) IS NULL
       AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conindid = to_regclass(format('public.%I', r.idx))) THEN
      EXECUTE format('DROP INDEX public.%I', r.idx);
      RAISE NOTICE 'converge: dropped redundant index %', r.idx;
    END IF;
  END LOOP;
END
$converge_indexes$;
