// Runs the real command (npm run db:demo) against its own fresh database on the test server and checks the result.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import pg from "pg";
import request from "supertest";
import { MANAGER_ROLES, PAYROLL_MANAGER_ROLES, ROLE_MODULES } from "@workspace/permissions";
import { findExistingData } from "../../artifacts/api-server/src/demo/existing-data";
import { assertDatabaseEmpty } from "../../artifacts/api-server/src/demo/guards";
import { attendanceRange, openCorrectionDay } from "../../artifacts/api-server/src/demo/hr";
import { datesBetween, istDate, weekday } from "../../artifacts/api-server/src/demo/values";
import { getTestDatabaseUrl, testDbEnv } from "../setup/test-env";

const DB_NAME = `demo_seed_${process.pid}`;
const TEN_MINUTES = 10 * 60 * 1000;
const urlOf = (name: string) => {
  const url = new URL(getTestDatabaseUrl());
  url.pathname = `/${name}`;
  return url.href;
};

function runSeed(url: string, uploads: string): Promise<{ code: number | null; output: string }> {
  const env: NodeJS.ProcessEnv = {
    ...process.env, ...testDbEnv(url), UPLOADS_DIR: uploads,
    // An outbound service that looks configured must stay off.
    TELEGRAM_BOT_TOKEN: "0:not-a-real-token",
  };
  for (const name of ["DEFAULT_ADMIN_EMAIL", "DEFAULT_ADMIN_PASSWORD", "ADMIN_EMAIL", "ADMIN_PASSWORD", "DEMO_PASSWORD"]) env[name] = "";
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.resolve("scripts/demo-seed.mjs")], { env });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.once("error", reject);
    child.once("close", (code) => resolve({ code, output }));
  });
}

async function onTestServer(sql: string): Promise<void> {
  const client = new pg.Client({ connectionString: getTestDatabaseUrl(), ssl: false });
  await client.connect();
  await client.query(sql).finally(() => client.end());
}

/** A fingerprint of the content of every table. */
async function fingerprint(db: pg.Client): Promise<Record<string, string>> {
  const { rows } = await db.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1");
  const out: Record<string, string> = {};
  for (const { tablename } of rows) {
    const result = await db.query(`SELECT count(*) || ':' || coalesce(md5(string_agg(t::text, '|' ORDER BY t::text)), '') AS f FROM "${tablename}" t`);
    out[tablename] = result.rows[0].f;
  }
  return out;
}

/** Runs `use` with the app's modules loaded against another database, then puts the environment back. */
async function withAppOn(url: string, extraEnv: Record<string, string>, use: () => Promise<void>): Promise<void> {
  const saved = { ...process.env };
  Object.assign(process.env, testDbEnv(url), extraEnv);
  // The database module connects to whatever the environment says when it is first loaded.
  vi.resetModules();
  try {
    await use();
    await (await import("@workspace/db")).pool.end();
  } finally {
    for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
    Object.assign(process.env, saved);
    vi.resetModules();
  }
}

describe("npm run db:demo", () => {
  let db: pg.Client;
  let uploads: string;
  let first: { code: number | null; output: string };
  const values = async (sql: string) => (await db.query(sql)).rows.map((r) => Object.values(r)[0]);

  beforeAll(async () => {
    await onTestServer(`CREATE DATABASE ${DB_NAME}`);
    uploads = mkdtempSync(path.join(tmpdir(), "demo-seed-uploads-"));
    first = await runSeed(urlOf(DB_NAME), uploads);
    db = new pg.Client({ connectionString: urlOf(DB_NAME), ssl: false });
    await db.connect();
  }, TEN_MINUTES);

  afterAll(async () => {
    await db?.end();
    await onTestServer(`DROP DATABASE IF EXISTS ${DB_NAME} WITH (FORCE)`);
    if (uploads) rmSync(uploads, { recursive: true, force: true });
  }, 60_000);

  it("succeeds and prints the sign-in emails and the password once", () => {
    expect(first.code, first.output).toBe(0);
    expect(first.output).toContain("Sign-in emails by role:");
    expect(first.output).toMatch(/^ {2}Corrections +2$/m);
    expect(first.output.match(/Password for all demo accounts: \S+/g)).toHaveLength(1);
  });

  it("creates one user per role, on reserved email domains only", async () => {
    const roles = [...new Set([...Object.keys(ROLE_MODULES), ...MANAGER_ROLES, ...PAYROLL_MANAGER_ROLES])];
    expect(await values("SELECT DISTINCT system_role FROM users")).toEqual(expect.arrayContaining(roles));
    expect(await values("SELECT email FROM users WHERE email NOT LIKE '%@agencyos.test'")).toEqual([]);
  });

  it("has invoices in every status, with totals that add up", async () => {
    expect(await values("SELECT DISTINCT status FROM invoices")).toEqual(
      expect.arrayContaining(["DRAFT", "SENT", "VIEWED", "PAID", "OVERDUE", "CANCELLED"]),
    );
    expect(await values("SELECT DISTINCT payment_status FROM invoices")).toEqual(expect.arrayContaining(["PENDING", "PARTIALLY_PAID", "PAID"]));
    expect(await values("SELECT DISTINCT gst_type FROM invoices")).toEqual(expect.arrayContaining(["CGST_SGST", "IGST"]));
    expect(await values("SELECT DISTINCT invoice_type FROM invoices")).toEqual(expect.arrayContaining(["TAX_INVOICE", "PROFORMA"]));
    expect((await values("SELECT count(*)::int FROM payments WHERE tds_amount > 0"))[0]).toBeGreaterThan(0);

    const wrong = await db.query(`
      SELECT i.number FROM invoices i
        LEFT JOIN (SELECT invoice_id, sum(taxable_amount) AS taxable, sum(tax_amount) AS tax FROM invoice_items GROUP BY 1) l ON l.invoice_id = i.id
       WHERE l.invoice_id IS NULL
          OR l.taxable <> i.subtotal - i.discount_amount
          OR l.tax <> i.tax_amount
          OR i.cgst_amount + i.sgst_amount + i.igst_amount <> i.tax_amount
          OR i.subtotal - i.discount_amount + i.tax_amount <> i.total`);
    expect(wrong.rows).toEqual([]);

    const wrongPayments = await db.query(`
      SELECT i.number FROM invoices i
        LEFT JOIN (SELECT invoice_id, sum(amount + coalesce(tds_amount, 0)) AS paid FROM payments GROUP BY 1) p ON p.invoice_id = i.id
       WHERE i.payment_status <> CASE WHEN coalesce(p.paid, 0) = 0 THEN 'PENDING' WHEN p.paid = i.total THEN 'PAID' ELSE 'PARTIALLY_PAID' END`);
    expect(wrongPayments.rows).toEqual([]);
  });

  it("has a finalized payroll run for the previous month, with a payslip for everyone on a salary", async () => {
    const { rows } = await db.query(`
      SELECT r.status, r.employee_count, (SELECT count(*)::int FROM payslips p WHERE p.run_id = r.id AND p.net > 0) AS paid,
             r.month = to_char((now() AT TIME ZONE 'Asia/Kolkata') - interval '1 month', 'YYYY-MM') AS previous_month
        FROM payroll_runs r`);
    const staff = (await values("SELECT count(*)::int FROM users WHERE monthly_salary > 0"))[0];
    expect(rows).toEqual([{ status: "FINALIZED", employee_count: staff, paid: staff, previous_month: true }]);
  });

  it("covers the content pipeline and leaves work for the approvers", async () => {
    expect(await values("SELECT DISTINCT status FROM content_posts")).toEqual(
      expect.arrayContaining(["IDEA", "SCRIPTING", "SHOOTING", "PRODUCTION", "IN_REVIEW", "ADMIN_APPROVED", "SCHEDULED", "PUBLISHED", "COMPLETED"]),
    );
    for (const sql of [
      "SELECT count(*)::int FROM leave_requests WHERE status = 'PENDING'",
      "SELECT count(*)::int FROM attendance WHERE overtime_status = 'PENDING'",
      "SELECT count(*)::int FROM approval_requests WHERE status = 'PENDING'",
      "SELECT count(*)::int FROM tasks WHERE status = 'IN_REVIEW'",
      "SELECT count(*)::int FROM content_posts WHERE internal_approval_status = 'APPROVED' AND approval_status = 'PENDING'",
      "SELECT count(*)::int FROM client_calendar_shares",
      "SELECT count(*)::int FROM clients WHERE portal_token IS NOT NULL",
    ]) {
      expect((await values(sql))[0], sql).toBeGreaterThan(0);
    }
  });

  it("has no open task behind a post that is approved, scheduled or published", async () => {
    const { rows } = await db.query(`
      SELECT p.status AS post, t.status AS task, count(*)::int AS n FROM content_posts p JOIN tasks t ON t.id = p.linked_task_id
       WHERE p.status IN ('ADMIN_APPROVED', 'SCHEDULED', 'SCHEDULING', 'PUBLISHED', 'POSTED', 'COMPLETED') GROUP BY 1, 2`);
    expect(rows.reduce((sum, row) => sum + row.n, 0)).toBeGreaterThan(0);
    expect(rows.filter((row) => !["DONE", "COMPLETED"].includes(row.task))).toEqual([]);
  });

  it("has an approved correction, one that can still be decided, and a cancelled leave", async () => {
    const { rows } = await db.query(`
      SELECT c.id, c.status, u.system_role AS who, d.system_role AS decided_by, c.before->>'status' AS before, c.after->>'status' AS after,
             a.status AS day, EXISTS (SELECT 1 FROM payroll_runs r WHERE r.month = left(c.date, 7) AND r.status = 'FINALIZED') AS finalized
        FROM attendance_corrections c JOIN users u ON u.id = c.user_id LEFT JOIN users d ON d.id = c.decided_by
        JOIN attendance a ON a.user_id = c.user_id AND a.date = c.date ORDER BY c.status`);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ status: "APPROVED", who: "SALES_EXECUTIVE", decided_by: "HR", before: "ABSENT", after: "PRESENT", day: "PRESENT" });
    expect(rows[1]).toMatchObject({ status: "PENDING", who: "DESIGNER", decided_by: null, before: null, after: null, finalized: false });

    const cancelled = await db.query(`
      SELECT l.days_charged, (SELECT count(*)::int FROM attendance a WHERE a.user_id = l.user_id AND a.date BETWEEN l.start_date AND l.end_date) AS rows,
             (SELECT sum(b.casual_used)::int FROM leave_balances b WHERE b.user_id = l.user_id) AS used
        FROM leave_requests l WHERE l.status = 'CANCELLED'`);
    expect(cancelled.rows).toEqual([{ days_charged: 0, rows: 0, used: 0 }]);
  });

  // The seed above runs on today's date; these are days on which the newest working day is in the month payroll closes.
  it.each([
    ["2027-01-01", "2026-11-30"],
    ["2027-03-01", "2027-01-29"],
    ["2027-05-03", "2027-03-31"],
    ["2027-01-05", "2027-01-04"],
  ])("seeded on %s, the open correction is for %s", (today, expected) => {
    const { start, end } = attendanceRange(today);
    const days = datesBetween(start, end).filter((d) => weekday(d) !== 0 && weekday(d) !== 6);
    expect(openCorrectionDay(days, today)).toBe(expected);
    // Never the designer's leave day, even when it is the newest one left.
    const short = days.slice(days.indexOf(expected) - 6);
    expect(openCorrectionDay(short, today)).toBe(short[5]);
  });

  it("gives every post past production a creative that exists, and early posts none", async () => {
    const stored = await values("SELECT url FROM stored_files");
    expect(stored.length).toBeGreaterThan(40);
    expect(readdirSync(uploads).sort()).toEqual(stored.map((url) => path.basename(url as string)).sort());
    const sizes = readdirSync(uploads).map((name) => readFileSync(path.join(uploads, name)));
    expect(sizes.every((file) => file.subarray(1, 4).toString("latin1") === "PNG")).toBe(true);
    expect(sizes.reduce((sum, file) => sum + file.length, 0)).toBeLessThan(3 * 1024 * 1024);

    const { rows } = await db.query(`
      SELECT status, assets_link, media_urls, media_files, asset_versions, needs_revision, raw_footage_url, final_storage_location, publication_proof_url
        FROM content_posts`);
    for (const post of rows) {
      const early = ["IDEA", "SCRIPTING", "SHOOTING"].includes(post.status) || (post.status === "PRODUCTION" && post.needs_revision !== "true");
      const urls = [post.assets_link, ...(post.media_urls ?? []), ...(post.media_files ?? []), ...(post.asset_versions ?? []).map((v: { url: string }) => v.url)];
      if (early) expect(urls.filter(Boolean), post.status).toEqual([]);
      else expect(urls.length, post.status).toBeGreaterThanOrEqual(4);
      if (["PUBLISHED", "COMPLETED"].includes(post.status)) expect(post.final_storage_location && post.publication_proof_url).toBeTruthy();
      for (const url of [...urls, post.raw_footage_url, post.final_storage_location, post.publication_proof_url]) if (url) expect(stored).toContain(url);
    }
  });

  it("charges client expenses on the retainer invoice, apart from paying the employee back", async () => {
    const { rows } = await db.query(`
      SELECT e.status, i.status AS invoice, i.client_id = e.client_id AS same_client, i.line_items::text LIKE '%' || e.description || '%' AS listed
        FROM employee_expenses e JOIN invoices i ON i.id = e.billed_invoice_id ORDER BY 1`);
    const billed = { invoice: "DRAFT", same_client: true, listed: true };
    expect(rows).toEqual([{ status: "APPROVED", ...billed }, { status: "REIMBURSED", ...billed }, { status: "REIMBURSED", ...billed }]);
    // Approved client expenses of retainer clients are all on an invoice.
    expect(await values(`
      SELECT e.description FROM employee_expenses e JOIN clients c ON c.id = e.client_id
       WHERE c.monthly_retainer > 0 AND e.status IN ('APPROVED', 'REIMBURSED') AND e.billed_invoice_id IS NULL`)).toEqual([]);
  });

  it("serves the creatives, and keeps other people's attendance from the developer", async () => {
    await withAppOn(urlOf(DB_NAME), { UPLOADS_DIR: uploads }, async () => {
      const { default: app } = await import("../../artifacts/api-server/src/app");
      const { signToken } = await import("../../artifacts/api-server/src/lib/jwt");
      const { rows: people } = await db.query("SELECT id, system_role, token_version FROM users WHERE system_role IN ('DEVELOPER', 'DESIGNER', 'HR')");
      const person = (role: string) => people.find((p) => p.system_role === role);
      const as = (role: string, url: string) => request(app).get(url).set("Authorization", `Bearer ${signToken(person(role).id, person(role).token_version)}`);

      const [url] = await values("SELECT assets_link FROM content_posts WHERE assets_link IS NOT NULL LIMIT 1");
      const picture = await as("DESIGNER", url as string);
      expect(picture.status).toBe(200);
      expect(picture.headers["content-type"]).toBe("image/png");

      const developer = person("DEVELOPER").id;
      const owners = (body: Array<{ userId: string }>) => [...new Set(body.map((row) => row.userId))];
      const own = await as("DEVELOPER", "/api/attendance");
      expect(own.status).toBe(200);
      expect(owners(own.body)).toEqual([developer]);
      const other = await as("DEVELOPER", `/api/attendance?userId=${person("DESIGNER").id}`);
      expect(other.status === 403 || owners(other.body).every((id) => id === developer), JSON.stringify(other.body).slice(0, 200)).toBe(true);
      expect((await as("DEVELOPER", "/api/projects")).status).toBe(200);
      expect((await as("DEVELOPER", "/api/tasks")).status).toBe(200);
      // The same call shows everybody to HR, so the checks above are not passing on an empty table.
      expect(owners((await as("HR", "/api/attendance")).body).length).toBeGreaterThan(20);
    });
  });

  it("leaves no first-run step open, so the setup card does not show on the demo data", async () => {
    await withAppOn(urlOf(DB_NAME), {}, async () => {
      const { default: app } = await import("../../artifacts/api-server/src/app");
      const { signToken } = await import("../../artifacts/api-server/src/lib/jwt");
      const { rows: [root] } = await db.query("SELECT id, token_version FROM users WHERE system_role = 'SUPER_ADMIN'");
      const res = await request(app).get("/api/dashboard/setup").set("Authorization", `Bearer ${signToken(root.id, root.token_version)}`);
      expect(res.status, res.text).toBe(200);
      expect(res.body.steps.filter((step: { done: boolean }) => !step.done)).toEqual([]);
      expect(res.body).toMatchObject({ doneCount: 6, total: 6, complete: true });
    });
  });

  it("refuses a second run and changes nothing", async () => {
    const before = await fingerprint(db);
    const files = readdirSync(uploads);
    const second = await runSeed(urlOf(DB_NAME), uploads);
    expect(second.code).toBe(1);
    expect(second.output).toMatch(/REFUSED: This database already holds data/);
    expect(second.output).toContain("Nothing was changed.");
    expect(await fingerprint(db)).toEqual(before);
    expect(readdirSync(uploads)).toEqual(files);
  }, TEN_MINUTES);
});

// These call the check the command uses, on a database as the app leaves it when it has been running for a while and
// nobody has worked in it: the real bootstrap, sign-in, first screens and timers. Each case is undone by a rollback.
describe("the empty-database check of npm run db:demo", () => {
  const DAY = 86_400_000;
  const BOOTED = `demo_seed_boot_${process.pid}`;
  const ADMIN = "first-admin@agencyos.test";
  let db: pg.Client;

  beforeAll(async () => {
    await onTestServer(`CREATE DATABASE ${BOOTED}`);
    await withAppOn(urlOf(BOOTED), { DEFAULT_ADMIN_EMAIL: ADMIN }, async () => {
      const { runMigrations } = await import("../../lib/db/src/migrate");
      await runMigrations({ connectionString: urlOf(BOOTED), log: () => {} });
      const { bootstrapDatabase } = await import("../../artifacts/api-server/src/lib/bootstrap");
      await bootstrapDatabase();
      const { getCompanySettings } = await import("../../artifacts/api-server/src/lib/companySettings");
      await getCompanySettings();

      // Signing in (after a wrong password) and the screen that fills the permission list.
      const { default: app } = await import("../../artifacts/api-server/src/app");
      const signIn = (password: string) => request(app).post("/api/auth/login").send({ email: ADMIN, password });
      expect((await signIn("not-the-password")).status).toBe(401);
      expect((await signIn(process.env.DEFAULT_ADMIN_PASSWORD!)).status).toBe(200);
      const { ensureRbacSeeded } = await import("../../artifacts/api-server/src/services/rbacService");
      await ensureRbacSeeded();

      // The timers. The account must be older than the days they look at.
      const { pool } = await import("@workspace/db");
      await pool.query("UPDATE users SET created_at = '2026-02-01T10:00:00+05:30'");
      const { runAbsentSweepTick } = await import("../../artifacts/api-server/src/services/attendanceScheduler");
      const { runScheduledDailyOpsTick } = await import("../../artifacts/api-server/src/services/dailyOpsScheduler");
      // One fixed Wednesday: 4 March 2026.
      expect(await runAbsentSweepTick({ now: new Date("2026-03-05T00:05:00+05:30") })).toMatchObject({ executed: true, date: "2026-03-04", result: { markedAbsentCount: 1 } });
      expect((await runScheduledDailyOpsTick({ now: new Date("2026-03-04T18:59:00+05:30") })).executed).toBe(false);
      expect((await runScheduledDailyOpsTick({ now: new Date("2026-03-04T19:00:00+05:30") })).executed).toBe(true);
      // Then the app was left on for the last nine days, which the seeded attendance also covers.
      for (let ago = 9; ago >= 0; ago--) {
        const now = new Date(Date.now() - ago * DAY);
        expect((await runAbsentSweepTick({ now })).executed).toBe(true);
        const evening = new Date(`${istDate(now)}T20:00:00+05:30`);
        if (ago > 0) expect((await runScheduledDailyOpsTick({ now: evening })).executed).toBe(true);
      }
    });
    db = new pg.Client({ connectionString: urlOf(BOOTED), ssl: false });
    await db.connect();
    const count = async (table: string) => (await db.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n;
    expect(await count("attendance")).toBeGreaterThanOrEqual(4);
    for (const table of ["daily_ops_reports", "scheduler_locks", "permissions"]) expect(await count(table), table).toBeGreaterThan(1);
  }, TEN_MINUTES);

  afterAll(async () => {
    await db?.end();
    await onTestServer(`DROP DATABASE IF EXISTS ${BOOTED} WITH (FORCE)`);
  }, 60_000);

  /** Runs the check after `sql`; throws what the command would print. */
  async function check(sql: string, adminEmail = ADMIN): Promise<void> {
    await db.query("BEGIN");
    try {
      await db.query(sql);
      assertDatabaseEmpty(await findExistingData(db, adminEmail));
    } finally {
      await db.query("ROLLBACK");
    }
  }

  const adminId = "(SELECT id FROM users LIMIT 1)";
  const cases: Array<[string, string, RegExp]> = [
    [
      "a proposal, a company holiday and an agency name, without a legal name or GSTIN",
      `INSERT INTO proposals (id, title) VALUES ('p1', 'Real proposal');
       INSERT INTO holidays (id, name, date, type) VALUES ('h1', 'Company Day', '2031-03-05', 'COMPANY');
       UPDATE agency_settings SET agency_name = 'Real Agency Name'`,
      /changed values in agency_settings: agency_name; 1 in holidays; 1 in proposals/,
    ],
    ["only a changed agency name", "UPDATE agency_settings SET agency_name = 'Real Agency Name'", /changed values in agency_settings: agency_name\)/],
    ["only changed working hours", "UPDATE agency_settings SET work_day_start = '10:00', tax_percent = 12", /agency_settings: tax_percent, work_day_start\)/],
    ["only an extra holiday", "INSERT INTO holidays (id, name, date, type) VALUES ('h1', 'Company Day', '2031-03-05', 'COMPANY')", /\(1 in holidays\)/],
    ["a renamed built-in holiday", "UPDATE holidays SET name = 'Office closed' WHERE name = 'Christmas'", /in holidays\)/],
    ["an edited role", "UPDATE roles SET description = 'Our own text' WHERE name = 'HR'", /\(1 in roles\)/],
    ["a salary on the first admin", `UPDATE users SET monthly_salary = 90000 WHERE id = ${adminId}`, /changed values in users: monthly_salary/],
    ["an attendance row with a check-in", "UPDATE attendance SET check_in_at = now() WHERE date = '2026-03-04'", /changed values in attendance: check_in_at\)/],
    ["an attendance row with a note", "UPDATE attendance SET location_note = 'Client office' WHERE date = '2026-03-04'", /changed values in attendance: location_note\)/],
    ["a day the first admin was present", "UPDATE attendance SET status = 'PRESENT' WHERE date = '2026-03-04'", /\(1 in attendance\)/],
    [
      "an absent day of somebody else",
      `INSERT INTO users (id, name, email) VALUES ('u2', 'Somebody', 'somebody@agencyos.test');
       UPDATE attendance SET user_id = 'u2' WHERE date = '2026-03-04'`,
      /\(1 in attendance; 1 in users\)/,
    ],
    ["a daily report that a person made", "UPDATE daily_ops_reports SET trigger_type = 'MANUAL' WHERE reporting_date = '2026-03-04'", /\(1 in daily_ops_reports\)/],
    ["a corrected daily report", "UPDATE daily_ops_reports SET correction_reason = 'Wrong count' WHERE reporting_date = '2026-03-04'", /changed values in daily_ops_reports: correction_reason\)/],
    ["a daily report about real work", `UPDATE daily_ops_reports SET client_metrics = '[{"clientName":"Real client"}]' WHERE reporting_date = '2026-03-04'`, /\(1 in daily_ops_reports\)/],
    ["a recipient of the daily report", "INSERT INTO daily_ops_recipients (id, name) VALUES ('r1', 'Somebody')", /\(1 in daily_ops_recipients\)/],
    ["changed daily report settings", "INSERT INTO daily_ops_settings (id, cutoff_time) VALUES ('default', '20:00')", /\(1 in daily_ops_settings\)/],
    ["a role with a permission", "INSERT INTO role_permissions (role_id, permission_id) SELECT r.id, p.id FROM roles r, permissions p WHERE r.name = 'HR' LIMIT 1", /\(1 in role_permissions\)/],
    ["a role that a person added", "INSERT INTO roles (id, name, description) VALUES ('x1', 'Night shift', 'Ours')", /\(1 in roles\)/],
    ["a table that a later migration adds", "CREATE TABLE brand_new_module (id int); INSERT INTO brand_new_module VALUES (1)", /\(1 in brand_new_module\)/],
  ];
  for (const [name, sql, message] of cases) {
    it(`refuses ${name}`, async () => {
      await expect(check(sql)).rejects.toThrow(message);
    });
  }

  it("refuses when the configured admin is somebody else", async () => {
    await expect(check("SELECT 1", "other@agencyos.test")).rejects.toThrow(/1 in users/);
  });

  it("accepts a database that only the app itself has written to", async () => {
    expect((await db.query("SELECT count(*)::int AS n FROM holidays")).rows[0].n).toBeGreaterThan(0);
    expect((await db.query("SELECT agency_name FROM agency_settings")).rows).toEqual([{ agency_name: "AGENCY OS" }]);
    await expect(check("SELECT 1")).resolves.toBeUndefined();
    // The Telegram poller saves its position in the settings row.
    await expect(check("UPDATE agency_settings SET telegram_update_offset = 42")).resolves.toBeUndefined();
  });
});
