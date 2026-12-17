// Phase 5: an existing production database (built by the ORIGINAL upstream code, commit fbead47: drizzle-kit push plus
// runtime DDL) must be brought to the new schema by the first start of the new server, with its data intact.
// tests/fixtures/upstream-fbead47-schema.sql is that original schema; upstream-fbead47-data.sql holds a few rows
// written the way the old code stored them (float4 money, naive timestamps, dangling ids, duplicates).
// Each test here builds and migrates a whole database; under a full parallel run that can pass 90 s, so this file allows 240 s.
import { afterAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import pg from "pg";
import { runMigrations } from "../../lib/db/src/migrate";
import { getTestDatabaseUrl } from "../setup/test-env";

const fixtures = path.resolve(__dirname, "../fixtures");
const quiet = (lines?: string[]) => ({ log: (m: string) => void lines?.push(m) });
const created: string[] = [];

function urlFor(dbName: string): string {
  const u = new URL(getTestDatabaseUrl());
  u.pathname = `/${dbName}`;
  return u.toString();
}

async function withClient<T>(url: string, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: url, ssl: false });
  await c.connect();
  try {
    await c.query("SET TIME ZONE 'UTC'");
    return await fn(c);
  } finally {
    await c.end();
  }
}

async function runSqlFile(c: pg.Client, file: string): Promise<void> {
  for (const part of fs.readFileSync(path.join(fixtures, file), "utf8").split("--> statement-breakpoint")) {
    if (part.trim()) await c.query(part);
  }
}

/** A database in the state production is in today: original schema plus the fixture rows. */
async function legacyDb(label: string, extraSql: string[] = []): Promise<string> {
  const name = `conv_${label}_${Date.now().toString(36)}_${Math.floor(Math.random() * 1e4)}`;
  await withClient(urlFor("postgres"), (c) => c.query(`CREATE DATABASE "${name}"`));
  created.push(name);
  const url = urlFor(name);
  await withClient(url, async (c) => {
    await runSqlFile(c, "upstream-fbead47-schema.sql");
    await runSqlFile(c, "upstream-fbead47-data.sql");
    for (const s of extraSql) await c.query(s);
  });
  return url;
}

async function q<T = any>(url: string, sqlText: string): Promise<T[]> {
  return withClient(url, async (c) => (await c.query(sqlText)).rows as T[]);
}

/** Everything structural, as comparable strings. */
async function catalog(url: string) {
  return withClient(url, async (c) => {
    const cols = await c.query(
      `SELECT table_name || '.' || column_name || ' ' || data_type || coalesce('(' || numeric_precision || ',' || numeric_scale || ')', '') ||
              ' null=' || is_nullable || ' def=' || coalesce(column_default, '') AS v
         FROM information_schema.columns WHERE table_schema = 'public' ORDER BY 1`,
    );
    const idx = await c.query("SELECT indexdef AS v FROM pg_indexes WHERE schemaname = 'public' ORDER BY 1");
    const cons = await c.query(
      `SELECT conrelid::regclass::text || ' ' || conname || ' ' || pg_get_constraintdef(oid) AS v
         FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND contype IN ('p', 'u', 'c', 'f') ORDER BY 1`,
    );
    return { cols: cols.rows.map((r) => r.v), idx: idx.rows.map((r) => r.v), cons: cons.rows.map((r) => r.v) };
  });
}

afterAll(async () => {
  for (const name of created) await withClient(urlFor("postgres"), (c) => c.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`)).catch(() => {});
});

describe("converging a database built by the original code", { timeout: 240_000 }, () => {
  let url: string;
  const notices: string[] = [];

  it("the first start succeeds and reports what it did", async () => {
    url = await legacyDb("main");
    const result = await runMigrations({ connectionString: url, ...quiet(notices) });
    expect(result.mode).toBe("converged");
    // the baseline is recorded by converge, then every later migration (0001...) is applied normally
    const journalLen = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../lib/db/drizzle/meta/_journal.json"), "utf8")).entries.length;
    expect(result.appliedAfter).toBe(result.appliedBefore + journalLen);
    const text = notices.join("\n");
    expect(text).toMatch(/Existing database detected/);
    expect(text).toMatch(/legacy overtime: 1 approved by migration/);
    expect(text).toMatch(/renamed 1 duplicate document number/);
    expect(text).toMatch(/dangling content_posts\.linked_task_id/);
  });

  it("keeps every row and does not lose a cent: float4 money becomes numeric with the decimal users saw", async () => {
    const counts = await q(url, `SELECT (SELECT count(*) FROM users)::int u, (SELECT count(*) FROM employees)::int e, (SELECT count(*) FROM invoices)::int i,
      (SELECT count(*) FROM invoice_items)::int ii, (SELECT count(*) FROM payments)::int p, (SELECT count(*) FROM attendance)::int a, (SELECT count(*) FROM content_posts)::int cp,
      (SELECT count(*) FROM task_events)::int te, (SELECT count(*) FROM holidays)::int h, (SELECT count(*) FROM clients)::int c`);
    expect(counts[0]).toEqual({ u: 3, e: 2, i: 3, ii: 2, p: 1, a: 2, cp: 2, te: 3, h: 2, c: 2 });
    const inv = await q(url, "SELECT id, total::text AS total, subtotal::text AS subtotal, discount::text AS discount FROM invoices ORDER BY id");
    expect(inv).toEqual([
      { id: "i-1", total: "1234567.90", subtotal: "1046362.50", discount: "0.00" },
      { id: "i-2", total: "118.00", subtotal: "100.00", discount: "10.00" },
      { id: "i-3", total: "33333.34", subtotal: "33333.34", discount: "0.00" },
    ]);
    expect((await q(url, "SELECT value::text AS v FROM leads"))[0].v).toBe("1234567.90");
    expect((await q(url, "SELECT monthly_retainer::text AS v FROM clients WHERE id = 'c-1'"))[0].v).toBe("25000.50");
    const items = await q(url, "SELECT id, qty::text AS qty, unit_price::text AS up FROM invoice_items ORDER BY id");
    expect(items).toEqual([{ id: "ii-1", qty: "1.000", up: "1046362.50" }, { id: "ii-2", qty: "2.000", up: "50.00" }]);
  });

  it("converts naive timestamps as UTC wall clock (the old server wrote UTC) and fills the new finance columns", async () => {
    const t = await q(url, "SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS') AS v, pg_typeof(created_at)::text AS t FROM users WHERE id = 'u-root'");
    expect(t[0]).toEqual({ v: "2026-01-05 10:00:00", t: "timestamp with time zone" });
    const fy = await q(url, "SELECT id, financial_year FROM invoices ORDER BY id");
    expect(fy).toEqual([{ id: "i-1", financial_year: "2026-27" }, { id: "i-2", financial_year: "2026-27" }, { id: "i-3", financial_year: "2025-26" }]);
    // two invoices both numbered 0001 in 2026-27: the second one is renamed, never deleted, so the unique index can be built
    expect((await q(url, "SELECT id, number FROM invoices ORDER BY id")).map((r) => r.number)).toEqual(["0001", "0001-D2", "0002"]);
    expect((await q(url, "SELECT paid_at IS NOT NULL AS p FROM invoices WHERE id = 'i-1'"))[0].p).toBe(true);
  });

  it("copies salaries and approves legacy overtime exactly once", async () => {
    // employees.salary was the only place Ravi's salary lived; users.monthly_salary was 0
    expect(await q(url, "SELECT id, monthly_salary::text AS s FROM users ORDER BY id")).toEqual([
      { id: "u-emp1", s: "45000.50" }, { id: "u-emp2", s: "30000.00" }, { id: "u-root", s: "0.00" },
    ]);
    const ot = await q(url, "SELECT id, overtime_status, overtime_approved_min, overtime_approved_by, overtime_review_note FROM attendance ORDER BY id");
    expect(ot[0]).toEqual({ id: "a-1", overtime_status: "APPROVED", overtime_approved_min: 90, overtime_approved_by: null, overtime_review_note: "approved by migration" });
    expect(ot[1].overtime_status).toBeNull(); // no overtime, nothing to approve
  });

  it("new foreign keys: dangling ids become NULL (rows kept), valid ones stay, orphaned preferences are removed", async () => {
    expect(await q(url, "SELECT id, linked_task_id, editor_id, videographer_id, idea_id FROM content_posts ORDER BY id")).toEqual([
      { id: "cp-ok", linked_task_id: "t-1", editor_id: "u-emp1", videographer_id: "u-emp2", idea_id: null },
      { id: "cp-orphan", linked_task_id: null, editor_id: null, videographer_id: null, idea_id: null },
    ]);
    expect((await q(url, "SELECT id FROM user_hidden_items")).map((r) => r.id)).toEqual(["uh-1"]);
    // duplicate idempotency keys: the first event keeps the key, the duplicate loses it (row kept)
    expect(await q(url, "SELECT id, idempotency_key FROM task_events ORDER BY id")).toEqual([
      { id: "te-1", idempotency_key: "key-1" }, { id: "te-2", idempotency_key: null }, { id: "te-3", idempotency_key: null },
    ]);
    expect((await q(url, "SELECT share_token IS NOT NULL AS has FROM proposals"))[0].has).toBe(true);
    expect((await q(url, "SELECT portal_token_expires_at > now() AS future FROM clients WHERE id = 'c-1'"))[0].future).toBe(true);
  });

  it("the result is the same schema a fresh database gets (apart from the old app_migrations table, which is kept)", async () => {
    const fresh = `conv_fresh_${Date.now().toString(36)}`;
    await withClient(urlFor("postgres"), (c) => c.query(`CREATE DATABASE "${fresh}"`));
    created.push(fresh);
    expect((await runMigrations({ connectionString: urlFor(fresh), ...quiet() })).mode).toBe("fresh");
    const a = await catalog(url);
    const b = await catalog(urlFor(fresh));
    const noOld = (list: string[]) => list.filter((x) => !x.includes("app_migrations"));
    expect(noOld(a.cols)).toEqual(noOld(b.cols));
    expect(noOld(a.idx)).toEqual(noOld(b.idx));
    // The "total = subtotal - discounts + tax" rules (0003) are advisory: old rows in this fixture break them, so a
    // converged database skips them with a warning while a fresh one has them. Everything else must match.
    const advisory = (list: string[]) => list.filter((x) => !/_total_matches_parts/.test(x));
    expect(noOld(advisory(a.cons))).toEqual(noOld(advisory(b.cons)));
    expect(a.cons.filter((x) => /_total_matches_parts/.test(x))).toEqual([]);
    expect(b.cons.filter((x) => /_total_matches_parts/.test(x)).length).toBe(3);
  });

  it("the second start changes nothing: no schema change, no data change, no log lines about work", async () => {
    const before = await catalog(url);
    const dataBefore = await q(url, "SELECT (SELECT md5(string_agg(t::text, '|' ORDER BY id)) FROM invoices t) a, (SELECT md5(string_agg(t::text, '|' ORDER BY id)) FROM attendance t) b, (SELECT md5(string_agg(t::text, '|' ORDER BY id)) FROM users t) c, (SELECT md5(string_agg(t::text, '|' ORDER BY id)) FROM task_events t) d");
    const lines: string[] = [];
    const again = await runMigrations({ connectionString: url, ...quiet(lines) });
    expect(again.mode).toBe("up-to-date");
    expect(again.appliedAfter).toBe(again.appliedBefore);
    expect(lines.filter((l) => /converge/.test(l))).toEqual([]);
    expect(await catalog(url)).toEqual(before);
    expect(await q(url, "SELECT (SELECT md5(string_agg(t::text, '|' ORDER BY id)) FROM invoices t) a, (SELECT md5(string_agg(t::text, '|' ORDER BY id)) FROM attendance t) b, (SELECT md5(string_agg(t::text, '|' ORDER BY id)) FROM users t) c, (SELECT md5(string_agg(t::text, '|' ORDER BY id)) FROM task_events t) d")).toEqual(dataBefore);
  });

  it("leaves no scratch schema behind", async () => {
    expect(await q(url, "SELECT 1 FROM information_schema.schemata WHERE schema_name = 'agency_baseline'")).toHaveLength(0);
  });
});

describe("converge refuses instead of guessing", { timeout: 240_000 }, () => {
  it("two employee rows for one user: aborts with a clear message and changes nothing (salary data is never deleted)", async () => {
    const url = await legacyDb("dupemp", [`INSERT INTO employees (id, user_id, designation, salary) VALUES ('e-dup', 'u-emp1', 'Duplicate', 99999)`]);
    await expect(runMigrations({ connectionString: url, ...quiet() })).rejects.toThrow(/employees.*user_id|duplicate/i);
    // all-or-nothing: still the old schema, no migration recorded, both rows and the float column intact
    expect((await q(url, "SELECT data_type FROM information_schema.columns WHERE table_name = 'invoices' AND column_name = 'total'"))[0].data_type).toBe("real");
    expect((await q(url, "SELECT count(*)::int AS n FROM employees WHERE user_id = 'u-emp1'"))[0].n).toBe(2);
    expect(await q(url, "SELECT 1 FROM information_schema.tables WHERE table_schema = 'drizzle' AND table_name = '__drizzle_migrations'")).toHaveLength(0);
    // once an admin resolves the duplicate the next start succeeds
    await q(url, "DELETE FROM employees WHERE id = 'e-dup'");
    expect((await runMigrations({ connectionString: url, ...quiet() })).mode).toBe("converged");
  });

  it("two users whose e-mails differ only by case: aborts naming the problem", async () => {
    const url = await legacyDb("dupmail", [`INSERT INTO users (id, name, email, password_hash) VALUES ('u-case', 'Asha Again', 'ASHA@agency.test', 'x')`]);
    await expect(runMigrations({ connectionString: url, ...quiet() })).rejects.toThrow(/users_email_lower_unique|email|duplicate/i);
    expect((await q(url, "SELECT count(*)::int AS n FROM users"))[0].n).toBe(4);
  });
});
