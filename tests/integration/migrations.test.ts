// Phase 5: the SQL migrations in lib/db/drizzle are the only way the schema is built.
// These tests run the real runMigrations() on scratch databases created on the test Postgres server.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import pg from "pg";
import { runMigrations, findMigrationsFolder, MIGRATION_LOCK_KEY } from "../../lib/db/src/migrate";
import { getTestDatabaseUrl } from "../setup/test-env";

const root = path.resolve(__dirname, "../..");
const quiet = { log: () => {} };
const created: string[] = [];

function urlFor(dbName: string): string {
  const u = new URL(getTestDatabaseUrl());
  u.pathname = `/${dbName}`;
  return u.toString();
}

async function adminQuery(sqlText: string): Promise<void> {
  const c = new pg.Client({ connectionString: urlFor("postgres"), ssl: false });
  await c.connect();
  try {
    await c.query(sqlText);
  } finally {
    await c.end();
  }
}

async function scratchDb(label: string): Promise<string> {
  const name = `mig_${label}_${Date.now().toString(36)}_${Math.floor(Math.random() * 1e4)}`;
  await adminQuery(`CREATE DATABASE "${name}"`);
  created.push(name);
  return urlFor(name);
}

async function rows<T = any>(url: string, sqlText: string): Promise<T[]> {
  const c = new pg.Client({ connectionString: url, ssl: false });
  await c.connect();
  try {
    return (await c.query(sqlText)).rows as T[];
  } finally {
    await c.end();
  }
}

afterAll(async () => {
  for (const name of created) await adminQuery(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`).catch(() => {});
});

describe("migrations replay on an empty database", () => {
  let url: string;
  beforeAll(async () => {
    url = await scratchDb("replay");
  });

  it("applies the baseline, records it, and a second start changes nothing", async () => {
    const first = await runMigrations({ connectionString: url, ...quiet });
    expect(first.mode).toBe("fresh");
    const journal = JSON.parse(fs.readFileSync(path.join(findMigrationsFolder(), "meta", "_journal.json"), "utf8"));
    expect(first.appliedAfter).toBe(first.appliedBefore + journal.entries.length);
    expect((await rows(url, 'SELECT count(*)::int AS n FROM drizzle."__drizzle_migrations"'))[0].n).toBe(journal.entries.length);

    const before = await rows(url, "SELECT table_name, column_name, data_type FROM information_schema.columns WHERE table_schema = 'public' ORDER BY 1, 2");
    const second = await runMigrations({ connectionString: url, ...quiet });
    expect(second.mode).toBe("up-to-date");
    expect(second.appliedAfter).toBe(second.appliedBefore);
    expect(await rows(url, "SELECT table_name, column_name, data_type FROM information_schema.columns WHERE table_schema = 'public' ORDER BY 1, 2")).toEqual(before);
    expect(before.length).toBeGreaterThan(500);
  });

  it("leaves no scratch objects behind (the converge schema is not created for an empty database)", async () => {
    const schemas = await rows<{ schema_name: string }>(url, "SELECT schema_name FROM information_schema.schemata WHERE schema_name = 'agency_baseline'");
    expect(schemas).toHaveLength(0);
  });

  it("builds the same schema the Drizzle schema files describe: drizzle-kit generate finds nothing to add", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agency-drizzle-check-"));
    try {
      fs.cpSync(findMigrationsFolder(), path.join(tmp, "drizzle"), { recursive: true });
      const cfg = path.join(tmp, "drizzle.config.mjs");
      // drizzle-kit resolves paths against its working directory, so run it inside the temp folder with relative paths
      const schemaGlob = path.relative(tmp, path.join(root, "lib", "db", "src", "schema", "*.ts")).replace(/\\/g, "/");
      fs.writeFileSync(cfg, `export default { schema: ${JSON.stringify(schemaGlob)}, out: "./drizzle", dialect: "postgresql" };\n`);
      const bin = path.join(root, "node_modules", ".bin", process.platform === "win32" ? "drizzle-kit.cmd" : "drizzle-kit");
      const res = spawnSync(`"${bin}" generate --config "${cfg}"`, { cwd: tmp, shell: true, encoding: "utf8", timeout: 120000 });
      const out = `${res.stdout}\n${res.stderr}`;
      expect(out).toMatch(/No schema changes/i);
      expect(fs.readdirSync(path.join(tmp, "drizzle")).filter((f) => f.endsWith(".sql"))).toEqual(
        fs.readdirSync(findMigrationsFolder()).filter((f) => f.endsWith(".sql")),
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }, 150000);

  it("every migration file in the folder is in the journal, in order", () => {
    const dir = findMigrationsFolder();
    const journal = JSON.parse(fs.readFileSync(path.join(dir, "meta", "_journal.json"), "utf8"));
    const files = fs.readdirSync(dir).filter((f) => f.endsWith(".sql")).map((f) => f.replace(/\.sql$/, "")).sort();
    expect(journal.entries.map((e: any) => e.tag)).toEqual(files);
    const whens = journal.entries.map((e: any) => e.when);
    expect([...whens].sort((a, b) => a - b)).toEqual(whens);
  });
});

describe("schema rules the migrated database must satisfy", () => {
  let url: string;
  beforeAll(async () => {
    url = await scratchDb("rules");
    await runMigrations({ connectionString: url, ...quiet });
  });

  it("has no float columns except the few non-money measures (scores, hours) and no timestamp without time zone", async () => {
    const bad = await rows<{ c: string }>(
      url,
      `SELECT table_name || '.' || column_name || ' ' || data_type AS c FROM information_schema.columns
        WHERE table_schema = 'public' AND data_type IN ('real', 'double precision', 'timestamp without time zone')
        ORDER BY 1`,
    );
    // Money is numeric (lib/db/src/schema/_money.ts). These are measurements, not money, and stay real.
    expect(bad.map((b) => b.c)).toEqual([
      "ai_action_batch_items.match_score real",
      "ai_employee_profiles.avg_turnaround_hours real",
      "ai_employee_profiles.deadline_reliability_pct real",
      "ai_employee_profiles.quality_score real",
      "ai_employee_profiles.revision_rate_pct real",
      "invoices.delayed_days real",
      "tasks.actual_hours real",
      "tasks.estimated_hours real",
      "users.capacity_hours_per_week real",
    ]);
  });

  // Foreign keys whose column is only an audit stamp ("who approved/verified/published this post"): nothing ever looks
  // posts up by them, so an index would only slow writes. Every other foreign key must have a leading index so that
  // deleting the parent and joining from the parent do not scan the child table.
  const AUDIT_STAMP_FKS = new Set([
    "content_posts.client_approved_by",
    "content_posts.final_uploaded_by",
    "content_posts.internal_approved_by",
    "content_posts.published_by",
    "content_posts.verified_by",
  ]);

  it("every foreign key column has an index that starts with it (except the audit stamps listed here)", async () => {
    const missing = await rows<{ tbl: string; col: string }>(
      url,
      `SELECT c.conrelid::regclass::text AS tbl, a.attname AS col
         FROM pg_constraint c
         JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
        WHERE c.contype = 'f' AND c.connamespace = 'public'::regnamespace
          AND NOT EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = c.conrelid AND i.indkey[0] = c.conkey[1] AND i.indpred IS NULL)
        ORDER BY 1, 2`,
    );
    expect(missing.map((m) => `${m.tbl}.${m.col}`).filter((k) => !AUDIT_STAMP_FKS.has(k))).toEqual([]);
  });

  it("enforces the unique constraints the review asked for", async () => {
    const idx = await rows<{ indexname: string }>(
      url,
      "SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND indexdef LIKE 'CREATE UNIQUE%'",
    );
    const names = new Set(idx.map((i) => i.indexname));
    for (const expected of [
      "users_email_lower_unique",
      "employees_user_id_unique_idx",
      "holidays_date_unique_idx",
      "clients_portal_token_unique",
      "proposals_share_token_unique",
      "task_deps_pair_unique",
      "monthly_plans_client_month_unique",
      "monthly_snapshots_client_month_unique",
      "creative_versions_post_version_unique",
      "task_events_idempotency_unique",
      "daily_ops_reports_date_ver_unique",
      "daily_ops_delivery_logs_dedupe_unique",
      "attendance_corrections_one_pending_idx",
    ]) {
      expect(names, `missing unique index ${expected}`).toContain(expected);
    }
  });

  it("finance foreign keys are RESTRICT (a client or invoice with documents cannot be hard-deleted)", async () => {
    const fks = await rows<{ tbl: string; col: string; del: string }>(
      url,
      `SELECT c.conrelid::regclass::text AS tbl, a.attname AS col, c.confdeltype::text AS del
         FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
        WHERE c.contype = 'f' AND c.connamespace = 'public'::regnamespace
          AND ((c.conrelid = 'invoices'::regclass AND a.attname = 'client_id')
            OR (c.conrelid = 'payments'::regclass AND a.attname = 'invoice_id')
            OR (c.conrelid = 'quotations'::regclass AND a.attname = 'client_id')
            OR (c.conrelid = 'purchase_orders'::regclass AND a.attname IN ('client_id', 'vendor_id')))`,
    );
    expect(fks.length).toBeGreaterThanOrEqual(5);
    for (const f of fks) expect(f.del, `${f.tbl}.${f.col}`).toBe("r");
  });

  it("rejects a second employee row for the same user and a duplicate e-mail that differs only by case", async () => {
    const c = new pg.Client({ connectionString: url, ssl: false });
    await c.connect();
    try {
      await c.query("INSERT INTO users (id, name, email, password_hash) VALUES ('mu1', 'A', 'Same@Example.com', 'x')");
      await expect(c.query("INSERT INTO users (id, name, email, password_hash) VALUES ('mu2', 'B', 'same@example.com', 'x')")).rejects.toThrow(/users_email_lower_unique/);
      await c.query("INSERT INTO employees (id, user_id) VALUES ('me1', 'mu1')");
      await expect(c.query("INSERT INTO employees (id, user_id) VALUES ('me2', 'mu1')")).rejects.toThrow(/employees_user_id_unique_idx/);
    } finally {
      await c.end();
    }
  });
});

describe("attendance corrections table", () => {
  let c: pg.Client;
  beforeAll(async () => {
    const url = await scratchDb("corrections");
    await runMigrations({ connectionString: url, ...quiet });
    c = new pg.Client({ connectionString: url, ssl: false });
    await c.connect();
    await c.query("INSERT INTO users (id, name, email) VALUES ('cu1', 'A', 'cu1@x.test')");
  });
  afterAll(async () => {
    await c?.end();
  });
  const insert = (id: string, date: string, status: string, requested: string | null) =>
    c.query("INSERT INTO attendance_corrections (id, user_id, date, status, requested_status, reason) VALUES ($1, 'cu1', $2, $3, $4, 'r')", [id, date, status, requested]);

  it.each([
    ["a date that is not YYYY-MM-DD", "2026-1-1", "PENDING", null, /attendance_corrections_date_format/],
    ["an unknown status", "2026-01-01", "X", null, /attendance_corrections_status_check/],
    ["a requested status nobody may ask for", "2026-01-01", "PENDING", "ON_LEAVE", /attendance_corrections_requested_status_check/],
  ])("rejects %s", async (_name, date, status, requested, constraint) => {
    await expect(insert("bad", date, status, requested)).rejects.toThrow(constraint);
  });

  it("allows one pending request per person and day, next to any number of closed ones", async () => {
    await insert("k1", "2026-01-02", "PENDING", "PRESENT");
    await expect(insert("k2", "2026-01-02", "PENDING", null)).rejects.toThrow(/attendance_corrections_one_pending_idx/);
    for (const status of ["APPROVED", "REJECTED", "WITHDRAWN"]) await insert(`k-${status}`, "2026-01-02", status, null);
    await insert("k3", "2026-01-03", "PENDING", null);
  });
});

// A new enum value cannot be used in the transaction that adds it, and all pending migrations share one transaction. On
// an empty database Postgres lets it pass, because the type is new too; only an upgrade with this test's shape fails.
describe("upgrading a database that stopped before attendance corrections (0005)", () => {
  /** Everything structural, as comparable strings. */
  const catalog = async (url: string) => ({
    columns: await rows(url, `SELECT table_name, column_name, data_type, udt_name, numeric_precision, numeric_scale, is_nullable, column_default
      FROM information_schema.columns WHERE table_schema = 'public' ORDER BY 1, 2`),
    indexes: await rows(url, "SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' ORDER BY 1"),
    constraints: await rows(url, `SELECT conrelid::regclass::text AS tbl, conname, pg_get_constraintdef(oid) AS def, convalidated
      FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND contype IN ('p', 'u', 'c', 'f') ORDER BY 1, 2`),
    enums: await rows(url, "SELECT t.typname, e.enumlabel FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid ORDER BY t.typname, e.enumsortorder"),
  });

  it("applies the later migrations, keeps every row and ends with the schema of a new database", async () => {
    const url = await scratchDb("from0005");
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agency-mig-0005-"));
    try {
      fs.cpSync(findMigrationsFolder(), tmp, { recursive: true });
      const journalPath = path.join(tmp, "meta", "_journal.json");
      const journal = JSON.parse(fs.readFileSync(journalPath, "utf8"));
      const total = journal.entries.length;
      journal.entries = journal.entries.filter((e: any) => e.idx <= 5);
      fs.writeFileSync(journalPath, JSON.stringify(journal));
      expect((await runMigrations({ connectionString: url, migrationsFolder: tmp, ...quiet })).appliedAfter).toBe(6);
      expect((await rows(url, "SELECT to_regclass('public.attendance_corrections')::text AS t"))[0].t).toBeNull();

      await rows(url, `INSERT INTO users (id, name, email, monthly_salary) VALUES ('up1', 'A', 'up1@x.test', 21000.50);
        INSERT INTO leave_requests (id, user_id, type, start_date, end_date, status, days_charged) VALUES ('ul1', 'up1', 'CASUAL', '2026-01-05', '2026-01-06', 'APPROVED', 2);
        INSERT INTO attendance (id, user_id, date, status, check_in_at) VALUES ('ua1', 'up1', '2026-01-07', 'PRESENT', '2026-01-07 09:05+05:30')`);
      const content = async () => ({
        users: await rows(url, "SELECT to_jsonb(t) AS row FROM users t"),
        leaves: await rows(url, "SELECT to_jsonb(t) AS row FROM leave_requests t"),
        attendance: await rows(url, "SELECT to_jsonb(t) AS row FROM attendance t"),
      });
      const before = await content();

      const upgrade = await runMigrations({ connectionString: url, ...quiet });
      expect(upgrade).toMatchObject({ mode: "up-to-date", appliedBefore: 6, appliedAfter: total });
      expect(await content()).toEqual(before);

      const fresh = await scratchDb("fresh");
      await runMigrations({ connectionString: fresh, ...quiet });
      expect(await catalog(url)).toEqual(await catalog(fresh));
      // The new leave status can be used once the upgrade is committed.
      expect(await rows(url, "UPDATE leave_requests SET status = 'CANCELLED' RETURNING status::text")).toEqual([{ status: "CANCELLED" }]);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("migrator behaviour", () => {
  it("two instances starting at once: one applies, the other waits on the advisory lock and finds nothing to do", async () => {
    const url = await scratchDb("race");
    const [a, b] = await Promise.all([
      runMigrations({ connectionString: url, ...quiet }),
      runMigrations({ connectionString: url, ...quiet }),
    ]);
    expect([a.mode, b.mode].sort()).toEqual(["fresh", "up-to-date"]);
    const journalLen = JSON.parse(fs.readFileSync(path.join(findMigrationsFolder(), "meta", "_journal.json"), "utf8")).entries.length;
    expect((await rows(url, 'SELECT count(*)::int AS n FROM drizzle."__drizzle_migrations"'))[0].n).toBe(journalLen);
  });

  it("holds a session advisory lock while it runs and releases it afterwards", async () => {
    const url = await scratchDb("lock");
    const holder = new pg.Client({ connectionString: url, ssl: false });
    await holder.connect();
    try {
      await holder.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK_KEY]);
      let finished = false;
      const run = runMigrations({ connectionString: url, ...quiet }).then((r) => {
        finished = true;
        return r;
      });
      await new Promise((r) => setTimeout(r, 1500));
      expect(finished).toBe(false); // blocked by the lock we hold
      await holder.query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK_KEY]);
      expect((await run).mode).toBe("fresh");
    } finally {
      await holder.end();
    }
    const left = await rows(url, "SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND granted AND objid = " + (MIGRATION_LOCK_KEY % 4294967296));
    expect(left).toHaveLength(0);
  });

  it("a failing migration rejects (the server then exits with code 1) and records nothing from the failed step", async () => {
    const url = await scratchDb("fail");
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agency-bad-mig-"));
    try {
      fs.cpSync(findMigrationsFolder(), tmp, { recursive: true });
      fs.writeFileSync(path.join(tmp, "9999_bad.sql"), 'CREATE TABLE "half_done" ("id" text);--> statement-breakpoint\nSELECT * FROM table_that_does_not_exist;\n');
      const journalPath = path.join(tmp, "meta", "_journal.json");
      const journal = JSON.parse(fs.readFileSync(journalPath, "utf8"));
      const last = journal.entries[journal.entries.length - 1];
      journal.entries.push({ idx: journal.entries.length, version: "7", when: last.when + 1000, tag: "9999_bad", breakpoints: true });
      fs.writeFileSync(journalPath, JSON.stringify(journal));
      await expect(runMigrations({ connectionString: url, migrationsFolder: tmp, ...quiet })).rejects.toThrow(/table_that_does_not_exist/);
      // drizzle applies all pending migrations in ONE transaction, so even the baseline is rolled back: all or nothing
      expect((await rows(url, "SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public'"))[0].n).toBe(0);
      // and the lock was released: the real migrations still apply afterwards
      expect((await runMigrations({ connectionString: url, ...quiet })).mode).toBe("fresh");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
