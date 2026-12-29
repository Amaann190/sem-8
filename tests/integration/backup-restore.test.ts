// scripts/backup.mjs and scripts/restore.mjs, run as real commands between scratch databases on the test server.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import pg from "pg";
import { runMigrations } from "../../lib/db/src/migrate";
// @ts-expect-error plain JavaScript module without types
import { createBackup, restoreBackup } from "../../scripts/lib/backup-core.mjs";
import { getTestDatabaseUrl } from "../setup/test-env";

const root = path.resolve(__dirname, "../..");
const TIMEOUT = 240_000;
const created: string[] = [];
let work: string;

function urlFor(dbName: string): string {
  const u = new URL(getTestDatabaseUrl());
  u.pathname = `/${dbName}`;
  return u.toString();
}

async function query<T = any>(url: string, sqlText: string, params?: unknown[]): Promise<T[]> {
  const c = new pg.Client({ connectionString: url, ssl: false });
  await c.connect();
  try {
    return (await c.query(sqlText, params)).rows as T[];
  } finally {
    await c.end();
  }
}

async function scratchDb(label: string): Promise<string> {
  const name = `bak_${label}_${Date.now().toString(36)}_${Math.floor(Math.random() * 1e4)}`;
  await query(urlFor("postgres"), `CREATE DATABASE "${name}"`);
  created.push(name);
  return urlFor(name);
}

function run(script: string, args: string[], url: string, uploadsDir: string, env: Record<string, string> = {}): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(root, "scripts", script), ...args], {
      cwd: work,
      env: { ...process.env, DATABASE_URL: url, NEON_DATABASE_URL: url, SUPABASE_DATABASE_URL: url, UPLOADS_DIR: uploadsDir, ...env },
    });
    let output = "";
    child.stdout.on("data", (d) => (output += d));
    child.stderr.on("data", (d) => (output += d));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, output }));
  });
}

/** Row count and an ordered content hash per table, computed by Postgres. */
async function fingerprint(url: string): Promise<Record<string, string>> {
  const tables = await query<{ name: string }>(url, "SELECT relname AS name FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r'");
  const result: Record<string, string> = {};
  for (const { name } of tables) {
    const [row] = await query(url, `SELECT count(*) || ':' || coalesce(md5(string_agg(t::text, E'\\n' ORDER BY t::text COLLATE "C")), '-') AS h FROM public."${name}" t`);
    result[name] = row.h;
  }
  return result;
}

const constraints = (url: string) =>
  query(url, "SELECT conrelid::regclass::text AS tbl, conname, pg_get_constraintdef(oid) AS def, convalidated FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND contype IN ('f', 'c') ORDER BY 1, 2");

/** Runs a statement from another process and waits for it, so it can be used inside a synchronous log callback. */
function querySync(url: string, sqlText: string): void {
  const code = 'const { Client } = require("pg"); const c = new Client(process.argv[1]); c.connect().then(() => c.query(process.argv[2])).then(() => c.end());';
  execFileSync(process.execPath, ["-e", code, url, sqlText], { cwd: root });
}

/** The restore as a library call, with hooks at the moments where something can go wrong. */
function restoreWith(url: string, from: string, uploadsDir: string, hooks: { afterMigrations?: () => unknown; onLog?: (line: string) => void } = {}) {
  return restoreBackup({
    from,
    databaseUrl: url,
    connection: { connectionString: url, ssl: false },
    uploadsDir,
    log: (line: string) => hooks.onLog?.(line),
    runMigrations: async (options: Parameters<typeof runMigrations>[0]) => {
      const result = await runMigrations(options);
      await hooks.afterMigrations?.();
      return result;
    },
  });
}

const TRICKY = "line one\nline two\r\n\"double\" 'single' \\back\\slash\ttab \u2028 separator, emoji 🎬, ₹, {json: [\"like\"]}";

async function seed(url: string): Promise<void> {
  const c = new pg.Client({ connectionString: url, ssl: false });
  await c.connect();
  try {
    // A cycle of managers: no load order satisfies this foreign key.
    await c.query("INSERT INTO users (id, name, email, monthly_salary) VALUES ('u1', $1, 'u1@x.test', 999999999999.99), ('u2', 'Two', 'u2@x.test', 0.10)", [TRICKY]);
    await c.query("UPDATE users SET manager_id = CASE id WHEN 'u1' THEN 'u2' ELSE 'u1' END");
    // The child sorts and is inserted before its parent is final.
    await c.query("INSERT INTO tasks (id, title) VALUES ('t-b', 'parent')");
    await c.query(
      `INSERT INTO tasks (id, title, description, parent_id, assignee_id, start_date, due_date, estimated_hours, co_assignees)
       VALUES ('t-a', $1, NULL, 't-b', 'u1', '2026-03-29 01:59:59.123456+05:30', 'infinity', 0.1, '[]')`,
      [TRICKY],
    );
    // jsonb: numbers beyond double precision, and JSON null as opposed to SQL NULL
    await c.query(
      `INSERT INTO daily_ops_reports (id, reporting_date, cutoff_timestamp, agency_metrics, employee_metrics, client_metrics, consolidated_text, employee_reports, source_metadata)
       VALUES ('r1', '2026-01-01', now(), '{"big": 12345678901234567890.123456789, "n": null}', 'null', '"text"', '', $1, '9007199254740993')`,
      [JSON.stringify([TRICKY])],
    );
    // json keeps its original text, line breaks and duplicate keys included
    await c.query(
      `INSERT INTO proforma_invoices (id, number, invoice_date, line_items, bank_details)
       VALUES ('p1', 'PF-1', '2026-01-01', $1, 'null'), ('p2', 'PF-2', '2026-01-01', '[]', NULL)`,
      ['[\n  {"a": 1.50,\n   "a": 2}\n]'],
    );
    // More rows than one cursor batch, and a table with wide rows
    await c.query("INSERT INTO finance_sequences (id, last_value) SELECT 'seq-' || g, g FROM generate_series(1, 2500) g");
    await c.query("INSERT INTO task_events (id, task_id, event_type, metadata) SELECT 'e' || g, 't-a', 'X', jsonb_build_object('pad', repeat(md5(g::text), 40000)) FROM generate_series(1, 8) g");

    // What a database upgraded from an older version looks like: an unknown table (with a serial) and column, and an
    // advisory CHECK that migration 0003 left off because an old row breaks it.
    await c.query("CREATE TABLE legacy_notes (id serial PRIMARY KEY, body text, amount numeric)");
    await c.query("INSERT INTO legacy_notes (body, amount) SELECT 'note ' || g, 1e30 + g FROM generate_series(1, 5) g");
    await c.query("DELETE FROM legacy_notes WHERE id = 5");
    await c.query("ALTER TABLE invoices DROP CONSTRAINT invoices_total_matches_parts");
    await c.query("ALTER TABLE invoices ADD COLUMN old_note text");
    await c.query("INSERT INTO invoices (id, total, subtotal, old_note) VALUES ('i1', 5, 100, 'kept')");
    // Enum types and labels the migrations do not know, and names that need quoting
    await c.query(`CREATE TYPE "Old kind" AS ENUM ('it''s', 'back\\slash', 'plain')`);
    await c.query(`ALTER TABLE vendors ADD COLUMN "we""ird; name" "Old kind", ADD COLUMN old_kinds "Old kind"[]`);
    await c.query(`INSERT INTO vendors (id, name, "we""ird; name", old_kinds) VALUES ('v1', 'V', 'it''s', ARRAY['plain', 'back\\slash']::"Old kind"[])`);
    await c.query("ALTER TYPE leave_type ADD VALUE 'COMP_OFF' BEFORE 'CASUAL'");
    await c.query("ALTER TYPE leave_type ADD VALUE 'STUDY' AFTER 'SICK'");
    await c.query("INSERT INTO leave_requests (id, user_id, type, start_date, end_date) VALUES ('l1', 'u1', 'COMP_OFF', '2026-01-01', '2026-01-01'), ('l2', 'u1', 'STUDY', '2026-01-02', '2026-01-02')");
    // Phase 2: a cancelled leave, and corrections with and without the values before and after
    await c.query("INSERT INTO leave_requests (id, user_id, type, start_date, end_date, status, days_charged) VALUES ('l3', 'u1', 'CASUAL', '2026-01-05', '2026-01-06', 'CANCELLED', 0)");
    await c.query(
      `INSERT INTO attendance_corrections (id, user_id, date, requested_check_in_at, requested_status, reason, requested_by, status, decided_by, decided_at, before, after)
       VALUES ('c1', 'u1', '2026-01-07', '2026-01-07 09:10:00.123456+05:30', 'HALF_DAY', $1, 'u1', 'APPROVED', 'u2', now(), $2, $3),
              ('c2', 'u1', '2026-01-08', NULL, 'PRESENT', 'Forgot', 'u1', 'PENDING', NULL, NULL, NULL, NULL)`,
      [
        TRICKY,
        JSON.stringify({ status: "ABSENT", checkInAt: null, checkOutAt: null, isLate: false, overtimeMin: 0, overtimeStatus: null }),
        JSON.stringify({ status: "HALF_DAY", checkInAt: "2026-01-07T03:40:00.123Z", checkOutAt: null, isLate: true, overtimeMin: 0, overtimeStatus: null }),
      ],
    );
    await c.query("INSERT INTO file_attachments (id, entity_type, entity_id, filename, url) VALUES ('f1', 'TASK', 't-a', 'a.bin', '/api/uploads/a.bin')");
  } finally {
    await c.end();
  }
}

describe("backup and restore", () => {
  let source: string;
  let uploads: string;
  let backupDir: string;
  let backupOutput: string;

  beforeAll(async () => {
    work = fs.mkdtempSync(path.join(os.tmpdir(), "agencyos-backup-test-"));
    uploads = path.join(work, "uploads");
    fs.mkdirSync(path.join(uploads, "sub"), { recursive: true });
    fs.writeFileSync(path.join(uploads, "a.bin"), Buffer.from(Array.from({ length: 200_000 }, (_, i) => (i * 31) % 256)));
    fs.writeFileSync(path.join(uploads, "sub", "notes ü.txt"), "hello\r\n");
    fs.writeFileSync(path.join(uploads, "empty.pdf"), "");

    source = await scratchDb("source");
    await runMigrations({ connectionString: source, log: () => {} });
    await seed(source);

    const res = await run("backup.mjs", ["--out", path.join(work, "backups")], source, uploads);
    expect(res.output).toContain("Done:");
    expect(res.code).toBe(0);
    backupOutput = res.output;
    const folders = fs.readdirSync(path.join(work, "backups"));
    expect(folders).toHaveLength(1);
    expect(folders[0]).toMatch(/^agencyos-\d{8}T\d{6}Z$/);
    backupDir = path.join(work, "backups", folders[0]);
  }, TIMEOUT);

  afterAll(async () => {
    for (const name of created) await query(urlFor("postgres"), `DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`).catch(() => {});
    fs.rmSync(work, { recursive: true, force: true });
  }, TIMEOUT);

  it("writes a manifest with counts, hashes and migrations, and prints no credentials or row data", () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(backupDir, "manifest.json"), "utf8"));
    const journal = JSON.parse(fs.readFileSync(path.join(root, "lib/db/drizzle/meta/_journal.json"), "utf8"));
    expect(manifest.migrations).toHaveLength(journal.entries.length);
    const table = (name: string) => manifest.tables.find((t: any) => t.name === name);
    expect(table("finance_sequences").rows).toBe(2500);
    expect(table("__drizzle_migrations").rows).toBe(journal.entries.length);
    expect(table("users").sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(manifest.uploads.map((f: any) => [f.path, f.size])).toEqual([["a.bin", 200_000], ["empty.pdf", 0], ["sub/notes ü.txt", 7]]);

    const { username, password } = new URL(source);
    expect(backupOutput).not.toContain("postgres://");
    expect(backupOutput).not.toContain(password);
    expect(backupOutput).not.toContain(`${username}:`);
    expect(backupOutput).not.toContain("u1@x.test");
  });

  it("restores identical content into an empty database, and the sequences go on", async () => {
    const target = await scratchDb("target");
    const restoredUploads = path.join(work, "restored", "uploads");
    const res = await run("restore.mjs", ["--from", backupDir], target, restoredUploads);
    expect(res.output).toContain("Done:");
    expect(res.code).toBe(0);
    expect(res.output).toMatch(/WARNING: table legacy_notes/);
    expect(res.output).toMatch(/WARNING: column invoices\.old_note/);
    expect(res.output).toMatch(/WARNING: CHECK invoices_total_matches_parts/);
    expect(res.output).not.toContain(new URL(target).password);

    const before = await fingerprint(source);
    expect(await fingerprint(target)).toEqual(before);
    expect(before.users).toMatch(/^2:[0-9a-f]{32}$/);

    expect(before.attendance_corrections).toMatch(/^2:/);
    expect(await query(target, "SELECT id, status::text FROM leave_requests WHERE id = 'l3'")).toEqual([{ id: "l3", status: "CANCELLED" }]);
    const [corrected] = await query(target, "SELECT before->>'status' AS before, after->>'status' AS after, reason FROM attendance_corrections WHERE id = 'c1'");
    expect(corrected).toEqual({ before: "ABSENT", after: "HALF_DAY", reason: TRICKY });

    // Every foreign key and CHECK is back and validated.
    const restored = await constraints(target);
    expect(restored).toEqual(await constraints(source));
    expect(restored.length).toBeGreaterThan(150);

    // Enum labels exist in the source's order, which decides how the values sort.
    const enums = "SELECT t.typname, e.enumlabel FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid ORDER BY t.typname, e.enumsortorder";
    expect(await query(target, enums)).toEqual(await query(source, enums));
    expect(res.output).toMatch(/WARNING: enum type Old kind/);
    expect(res.output).toMatch(/WARNING: enum label leave_type\.COMP_OFF/);

    // JSON null and SQL NULL are still different.
    const [kinds] = await query(target, "SELECT (SELECT bank_details::text FROM proforma_invoices WHERE id = 'p1') AS json_null, (SELECT bank_details::text FROM proforma_invoices WHERE id = 'p2') AS sql_null");
    expect(kinds).toEqual({ json_null: "null", sql_null: null });

    // Id 5 was used and deleted before the backup: it must not be handed out again.
    const [note] = await query(target, "INSERT INTO legacy_notes (body) VALUES ('next') RETURNING id");
    expect(note.id).toBe(6);

    for (const file of ["a.bin", "empty.pdf", "sub/notes ü.txt"]) {
      expect(fs.readFileSync(path.join(restoredUploads, file)).equals(fs.readFileSync(path.join(uploads, file))), file).toBe(true);
    }

    // The app's next start finds nothing to migrate.
    expect((await runMigrations({ connectionString: target, log: () => {} })).mode).toBe("up-to-date");
  }, TIMEOUT);

  it("refuses a database that has rows and an uploads folder that has files, changing neither", async () => {
    const before = await fingerprint(source);
    const missing = path.join(work, "never-created");
    const rowsRes = await run("restore.mjs", ["--from", backupDir], source, missing);
    expect(rowsRes.code).toBe(1);
    expect(rowsRes.output).toMatch(/not empty.*[\s\S]*rows in \d+ table\(s\)/);
    expect(fs.existsSync(missing)).toBe(false);
    expect(await fingerprint(source)).toEqual(before);

    const empty = await scratchDb("files");
    const filesRes = await run("restore.mjs", ["--from", backupDir], empty, uploads);
    expect(filesRes.code).toBe(1);
    expect(filesRes.output).toMatch(/not empty[\s\S]*uploads folder .* has 3 item\(s\)/);
    expect(await fingerprint(empty)).toEqual({}); // not even migrated
  }, TIMEOUT);

  it("refuses a tampered table file, a missing upload and another set of migrations before touching the target", async () => {
    const target = await scratchDb("tamper");
    const missing = path.join(work, "tamper-uploads");
    const copy = (name: string) => {
      const dir = path.join(work, name);
      fs.cpSync(backupDir, dir, { recursive: true });
      return dir;
    };

    const tampered = copy("tampered");
    const file = path.join(tampered, "tables", "public.users.ndjson.gz");
    const bytes = fs.readFileSync(file);
    bytes[bytes.length - 1] ^= 1;
    fs.writeFileSync(file, bytes);
    fs.rmSync(path.join(tampered, "uploads", "a.bin"));
    const res = await run("restore.mjs", ["--from", tampered], target, missing);
    expect(res.code).toBe(1);
    expect(res.output).toMatch(/integrity check/);
    expect(res.output).toContain("public.users.ndjson.gz was changed or damaged");
    expect(res.output).toContain("uploads/a.bin cannot be read");

    const older = copy("older");
    const manifestFile = path.join(older, "manifest.json");
    const manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
    manifest.migrations.pop();
    fs.writeFileSync(manifestFile, JSON.stringify(manifest));
    const olderRes = await run("restore.mjs", ["--from", older], target, missing);
    expect(olderRes.code).toBe(1);
    expect(olderRes.output).toMatch(/Check out the commit/);

    expect(await fingerprint(target)).toEqual({});
    expect(fs.existsSync(missing)).toBe(false);
  }, TIMEOUT);

  it("rolls everything back when a count does not match, and the same target can be used again", async () => {
    const target = await scratchDb("rollback");
    const restoredUploads = path.join(work, "rollback-uploads");
    const wrong = path.join(work, "wrong-count");
    fs.cpSync(backupDir, wrong, { recursive: true });
    const manifestFile = path.join(wrong, "manifest.json");
    const manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
    manifest.tables.find((t: any) => t.name === "tasks").rows = 3;
    fs.writeFileSync(manifestFile, JSON.stringify(manifest));

    const res = await run("restore.mjs", ["--from", wrong], target, restoredUploads);
    expect(res.code).toBe(1);
    expect(res.output).toContain("public.tasks has 2 row(s) after loading, the backup has 3");
    expect(Object.values(await fingerprint(target)).every((h) => h === "0:-")).toBe(true);
    expect(fs.existsSync(restoredUploads)).toBe(false);

    const retry = await run("restore.mjs", ["--from", backupDir], target, restoredUploads);
    expect(retry.output).toContain("Done:");
    expect(retry.code).toBe(0);
    expect(await fingerprint(target)).toEqual(await fingerprint(source));
  }, TIMEOUT);

  /** A copy of the backup whose manifest was edited. */
  function craft(name: string, edit: (manifest: any) => void): string {
    const dir = path.join(work, name);
    fs.cpSync(backupDir, dir, { recursive: true });
    const file = path.join(dir, "manifest.json");
    const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
    edit(manifest);
    fs.writeFileSync(file, JSON.stringify(manifest));
    return dir;
  }

  it("keeps rows somebody else writes while the restore runs, and refuses", async () => {
    const insert = "INSERT INTO users (id, name, email) VALUES ('foreign', 'Foreign', 'foreign@x.test')";
    const uploadsDir = path.join(work, "race", "uploads");
    const refusal = /The target received data while the restore was running; nothing was changed: rows in users/;

    const afterMigrations = await scratchDb("race1");
    await expect(restoreWith(afterMigrations, backupDir, uploadsDir, { afterMigrations: () => query(afterMigrations, insert) })).rejects.toThrow(refusal);

    const duringCopy = await scratchDb("race2");
    const onLog = (line: string) => line.startsWith("Copying") && querySync(duringCopy, insert);
    await expect(restoreWith(duringCopy, backupDir, uploadsDir, { onLog })).rejects.toThrow(refusal);

    for (const url of [afterMigrations, duringCopy]) {
      expect(await query(url, "SELECT id FROM users")).toEqual([{ id: "foreign" }]);
      expect(await query(url, "SELECT id FROM tasks")).toEqual([]);
    }
    expect(fs.existsSync(path.join(work, "race"))).toBe(false); // the folders it created are gone too
  }, TIMEOUT);

  it("does not touch files that appear in the uploads folder before the copy", async () => {
    const target = await scratchDb("race3");
    const uploadsDir = path.join(work, "race-files");
    fs.mkdirSync(uploadsDir);
    const afterMigrations = () => fs.writeFileSync(path.join(uploadsDir, "a.bin"), "somebody else's");
    await expect(restoreWith(target, backupDir, uploadsDir, { afterMigrations })).rejects.toThrow(/received data[\s\S]*1 item\(s\)/);
    expect(fs.readdirSync(uploadsDir)).toEqual(["a.bin"]);
    expect(fs.readFileSync(path.join(uploadsDir, "a.bin"), "utf8")).toBe("somebody else's");
  }, TIMEOUT);

  it("a failed file copy leaves nothing behind, so the restore can be repeated", async () => {
    const target = await scratchDb("copyfail");
    const dir = craft("copy-fails", () => {});
    const uploadsDir = path.join(work, "copyfail-uploads");
    fs.mkdirSync(uploadsDir);
    const nested = path.join(dir, "uploads", "sub", "notes ü.txt");
    const content = fs.readFileSync(nested);
    await expect(restoreWith(target, dir, uploadsDir, { afterMigrations: () => fs.rmSync(nested) })).rejects.toThrow(/ENOENT/);
    expect(fs.readdirSync(uploadsDir)).toEqual([]); // emptied, but not removed: it was there before

    fs.writeFileSync(nested, content);
    await restoreWith(target, dir, uploadsDir);
    expect(fs.readdirSync(uploadsDir).sort()).toEqual(["a.bin", "empty.pdf", "sub"]);
    expect(await fingerprint(target)).toEqual(await fingerprint(source));
  }, TIMEOUT);

  it("reports a dropped database connection as such and cleans up", async () => {
    const target = await scratchDb("dropped");
    const uploadsDir = path.join(work, "dropped-uploads");
    const kill = "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid()";
    const onLog = (line: string) => line.startsWith("Checking row counts") && querySync(target, kill);
    await expect(restoreWith(target, backupDir, uploadsDir, { onLog })).rejects.toThrow(/connection to the database was lost/);
    expect(fs.existsSync(uploadsDir)).toBe(false);
    expect(Object.values(await fingerprint(target)).every((h) => h === "0:-")).toBe(true);
  }, TIMEOUT);

  it("refuses unsafe paths in the manifest before touching anything", async () => {
    const target = await scratchDb("paths");
    const data = path.join(work, "data");
    fs.mkdirSync(path.join(data, "uploads"), { recursive: true });
    fs.writeFileSync(path.join(data, "precious.txt"), "keep");
    // The first one resolves to a place inside the target, because the target folder is itself called "uploads".
    const unsafe = ["../uploads/a.bin", "./a.bin", "..", "", "/etc/a.bin", "C:/a.bin", "C:a.bin", "sub\\a.bin", "sub//a.bin", "sub/../a.bin", "a\0.bin"];
    for (const [i, bad] of unsafe.entries()) {
      const dir = craft(`path-${i}`, (m) => {
        m.uploads[0].path = bad;
        m.tables.find((t: any) => t.name === "tasks").rows = 3;
      });
      await expect(restoreWith(target, dir, path.join(data, "uploads")), JSON.stringify(bad)).rejects.toThrow(/is unsafe/);
    }
    const tableFile = craft("path-table", (m) => (m.tables[0].file = "tables/../manifest.json"));
    await expect(restoreWith(target, tableFile, path.join(data, "uploads"))).rejects.toThrow(/unsafe file path/);
    expect(fs.readFileSync(path.join(data, "precious.txt"), "utf8")).toBe("keep");
    expect(fs.readdirSync(data).sort()).toEqual(["precious.txt", "uploads"]);
    expect(await fingerprint(target)).toEqual({});
  }, TIMEOUT);

  it("runs no SQL from a crafted manifest and names a type it cannot restore", async () => {
    const target = await scratchDb("inject");
    const uploadsDir = path.join(work, "inject-uploads");
    const evil = "text; CREATE TABLE public.pwned(); COMMIT; BEGIN";
    const column = (m: any) => m.tables.find((t: any) => t.name === "legacy_notes").columns[1];
    const cases: Array<[(m: any) => void, RegExp]> = [
      [(m) => (column(m).type = evil), /invalid type/],
      [(m) => (column(m).type = "text) AS x; SELECT (1"), /invalid type/],
      [(m) => (column(m).type = "text\n"), /invalid type/],
      [(m) => (column(m).type = "integer primary key"), /does not have/], // right shape, but not a type
      [(m) => (column(m).type = "public.no_such_kind"), /legacy_notes\.body has the type "public\.no_such_kind"/],
      [(m) => (m.enums = m.enums.filter((e: any) => e.name !== "Old kind")), /Old kind/],
      [(m) => (m.tables[0].schema = "pg_catalog"), /table name is not valid/],
      [(m) => (m.sequences[0].table = "users"), /a sequence is not valid/],
      [(m) => (m.sequences[0].value = "1; DROP TABLE users"), /a sequence is not valid/],
    ];
    for (const [i, [edit, message]] of cases.entries()) {
      await expect(restoreWith(target, craft(`inject-${i}`, edit), uploadsDir), `case ${i}`).rejects.toThrow(message);
    }
    expect(await fingerprint(target)).toEqual({}); // no migrations, no "pwned"

    // Names are data: this one ends up as an oddly named table, nothing else.
    const name = 'x"; CREATE TABLE public.pwned(); --';
    const quoted = craft("inject-name", (m) => {
      m.tables.find((t: any) => t.name === "legacy_notes").name = name;
      m.sequences.find((s: any) => s.table === "legacy_notes").table = name;
      m.enums.push({ name: 'e"; CREATE TABLE public.pwned(); --', labels: ["'); CREATE TABLE public.pwned(); --"] });
    });
    await restoreWith(target, quoted, uploadsDir);
    const tables = (await query(target, "SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r'")).map((r) => r.relname);
    expect(tables).toContain(name);
    expect(tables).not.toContain("pwned");
  }, TIMEOUT);

  it("backs up and restores narrow rows followed by many wide ones in a small heap", async () => {
    const wide = await scratchDb("wide");
    await runMigrations({ connectionString: wide, log: () => {} });
    await query(
      wide,
      `INSERT INTO stored_files (id, filename, mime_type, size, data)
       SELECT 'f' || g, 'f' || g, 'x/y', 1, CASE WHEN g <= 60 THEN 'x' ELSE repeat(md5(g::text), 32768) END FROM generate_series(1, 180) g`,
    );
    // 120 MB of wide rows must pass through a 64 MB heap.
    const small = { NODE_OPTIONS: "--max-old-space-size=64" };
    const out = path.join(work, "wide-backups");
    const saved = await run("backup.mjs", ["--out", out], wide, uploads, small);
    expect(saved.output).toContain("Done:");
    expect(saved.code).toBe(0);
    const target = await scratchDb("wide_target");
    const restored = await run("restore.mjs", ["--from", path.join(out, fs.readdirSync(out)[0])], target, path.join(work, "wide-uploads"), small);
    expect(restored.output).toContain("Done:");
    expect(restored.code).toBe(0);
    const content = "SELECT count(*)::int AS n, md5(string_agg(id || md5(data), ',' ORDER BY id)) AS h FROM stored_files";
    expect(await query(target, content)).toEqual(await query(wide, content));
  }, TIMEOUT);

  it("names the table of a row that is too wide to read, and leaves no backup behind", async () => {
    const huge = await scratchDb("huge");
    await runMigrations({ connectionString: huge, log: () => {} });
    await query(huge, "INSERT INTO stored_files (id, filename, mime_type, size, data) VALUES ('big', 'big', 'x/y', 1, repeat('x', 3000000))");
    const out = path.join(work, "huge-backups");
    // The real limit is 400 MB (a JavaScript string ends near 512 MB); the same check with a small limit.
    const options = { connection: { connectionString: huge, ssl: false }, uploadsDir: uploads, outDir: out };
    await expect(createBackup({ ...options, maxRowBytes: 1024 * 1024 })).rejects.toThrow(
      /Table public\.stored_files has a row of 3 MB, more than this script can read \(1 MB per row\), so no backup was made/,
    );
    expect(fs.existsSync(out) ? fs.readdirSync(out) : []).toEqual([]);
    const { manifest } = await createBackup(options);
    expect(manifest.tables.find((t: { name: string }) => t.name === "stored_files").rows).toBe(1);
  }, TIMEOUT);

  it("fails without an uploads folder unless told so, and warns about an empty one", async () => {
    const missing = path.join(work, "no-such-uploads");
    const out = path.join(work, "no-uploads-backups");
    const failed = await run("backup.mjs", ["--out", out], source, missing);
    expect(failed.code).toBe(1);
    expect(failed.output).toMatch(/does not exist, so no backup was made/);
    expect(fs.existsSync(out)).toBe(false);

    const databaseOnly = await run("backup.mjs", ["--out", out, "--no-uploads"], source, missing);
    expect(databaseOnly.code).toBe(0);
    expect(databaseOnly.output).toMatch(/WARNING: --no-uploads/);
    expect(fs.readdirSync(out)).toHaveLength(1);

    const empty = path.join(work, "empty-uploads");
    fs.mkdirSync(empty);
    const warned = await run("backup.mjs", ["--out", path.join(work, "empty-backups")], source, empty);
    expect(warned.code).toBe(0);
    expect(warned.output).toMatch(/WARNING: the uploads folder .* has no files to back up, but 1 database row\(s\) link to uploaded files/);
  }, TIMEOUT);

  it("refuses to write backups inside the uploads folder", async () => {
    const res = await run("backup.mjs", ["--out", path.join(uploads, "backups")], source, uploads);
    expect(res.code).toBe(1);
    expect(res.output).toMatch(/may not be inside the uploads folder/);
    expect(fs.existsSync(path.join(uploads, "backups"))).toBe(false);
  }, TIMEOUT);
});
