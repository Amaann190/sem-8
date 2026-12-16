import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { loadDotEnv, resolveDatabaseConnection } from "./connection";

/**
 * Schema migrations (Phase 5). The ONLY place that creates or alters tables.
 *
 *  - Source of truth: the Drizzle schema files (src/schema) -> `npm run db:generate` -> SQL in lib/db/drizzle.
 *  - 0000_baseline.sql is the complete schema for an EMPTY database.
 *  - An EXISTING database (any state from the original upstream code up to Phase 4: tables made by `drizzle-kit push`,
 *    the old runtime DDL, scripts/migrate-neon.mjs) is first brought to the baseline by the guarded converge step
 *    (drizzle/converge/converge.sql), and the baseline is then recorded as applied. Later migrations (0001+) run
 *    through the normal drizzle migrator for both kinds of database.
 *  - Everything runs under a session advisory lock, so two instances starting together cannot race.
 *    The caller (API startup, `npm run db:migrate`) must treat a rejected promise as fatal.
 */

/** Arbitrary but fixed application-wide lock key (pg_advisory_lock takes a bigint). */
export const MIGRATION_LOCK_KEY = 7420176381;

export interface MigrateOptions {
  /** Connection string. Default: MIGRATION_DATABASE_URL, else the app's database URL. */
  connectionString?: string;
  /** Folder holding meta/_journal.json, the .sql files and converge/converge.sql. Default: auto-detected. */
  migrationsFolder?: string;
  /** Receives progress and Postgres NOTICE lines (default: console). */
  log?: (message: string) => void;
}

export interface MigrateResult {
  /** "fresh": empty database, baseline applied. "converged": existing database brought to the baseline. "up-to-date": baseline already recorded. */
  mode: "fresh" | "converged" | "up-to-date";
  /** Number of migrations recorded before / after this run. */
  appliedBefore: number;
  appliedAfter: number;
  notices: string[];
}

const BASELINE_SCHEMA = "agency_baseline";

/** Finds the migrations folder: next to the bundled server (dist/drizzle), or lib/db/drizzle in the repo. */
export function findMigrationsFolder(): string {
  const candidates: string[] = [];
  if (process.env.MIGRATIONS_DIR) candidates.push(path.resolve(process.env.MIGRATIONS_DIR));
  let here: string | undefined;
  try {
    here = path.dirname(fileURLToPath(import.meta.url));
  } catch {
    here = undefined;
  }
  if (here) {
    candidates.push(path.join(here, "drizzle")); // bundled: dist/index.mjs + dist/drizzle
    candidates.push(path.resolve(here, "..", "drizzle")); // repo: lib/db/src/migrate.ts -> lib/db/drizzle
  }
  candidates.push(path.resolve(process.cwd(), "drizzle"), path.resolve(process.cwd(), "lib", "db", "drizzle"));
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, "meta", "_journal.json"))) return dir;
  }
  throw new Error(`Migrations folder not found (looked in: ${candidates.join(", ")}). Set MIGRATIONS_DIR.`);
}

interface Journal {
  entries: Array<{ idx: number; tag: string; when: number }>;
}

function readJournal(folder: string): Journal {
  return JSON.parse(fs.readFileSync(path.join(folder, "meta", "_journal.json"), "utf8")) as Journal;
}

async function scalar<T>(client: pg.Client, sql: string, params: unknown[] = []): Promise<T | undefined> {
  const res = await client.query(sql, params);
  const row = res.rows[0];
  return row ? (Object.values(row)[0] as T) : undefined;
}

async function countApplied(client: pg.Client): Promise<number> {
  const exists = await scalar<string | null>(client, "SELECT to_regclass('drizzle.__drizzle_migrations')::text");
  if (!exists) return 0;
  return Number(await scalar<string>(client, 'SELECT count(*) FROM "drizzle"."__drizzle_migrations"'));
}

async function ensureMigrationsTable(client: pg.Client): Promise<void> {
  // Same DDL drizzle's own migrator uses.
  await client.query('CREATE SCHEMA IF NOT EXISTS "drizzle"');
  await client.query(
    'CREATE TABLE IF NOT EXISTS "drizzle"."__drizzle_migrations" (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint)',
  );
}

async function userTableCount(client: pg.Client): Promise<number> {
  return Number(
    await scalar<string>(
      client,
      `SELECT count(*) FROM pg_class c
        WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')`,
    ),
  );
}

/** Runs baseline + converge + record, in one transaction. */
async function convergeExisting(
  client: pg.Client,
  folder: string,
  baselineSql: string[],
  baselineHash: string,
  baselineWhen: number,
  log: (m: string) => void,
): Promise<void> {
  const convergeFile = path.join(folder, "converge", "converge.sql");
  if (!fs.existsSync(convergeFile)) throw new Error(`Missing ${convergeFile}`);
  const convergeSql = fs.readFileSync(convergeFile, "utf8");

  await client.query("BEGIN");
  try {
    await client.query(`DROP SCHEMA IF EXISTS ${BASELINE_SCHEMA} CASCADE`);
    await client.query(`CREATE SCHEMA ${BASELINE_SCHEMA}`);
    // The reference shape: the baseline migration, created inside the scratch schema.
    await client.query(`SET LOCAL search_path TO ${BASELINE_SCHEMA}`);
    for (const stmt of baselineSql) {
      await client.query(stmt.replaceAll('"public".', `"${BASELINE_SCHEMA}".`));
    }
    await client.query("SET LOCAL search_path TO public");
    log("Existing database detected: converging it to the baseline schema (no table, column or row is dropped).");
    await client.query(convergeSql);
    await client.query(`DROP SCHEMA ${BASELINE_SCHEMA} CASCADE`);
    await ensureMigrationsTable(client);
    await client.query('INSERT INTO "drizzle"."__drizzle_migrations" ("hash", "created_at") VALUES ($1, $2)', [
      baselineHash,
      baselineWhen,
    ]);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  }
}

/**
 * Brings the database to the latest schema. Safe to call on every start and from several instances at once.
 * Throws (so the caller can exit 1) when anything fails; a failure leaves the database as it was before the failing step.
 */
export async function runMigrations(options: MigrateOptions = {}): Promise<MigrateResult> {
  loadDotEnv();
  const log = options.log ?? ((m: string) => console.log(`[Migrations] ${m}`));
  const folder = options.migrationsFolder ?? findMigrationsFolder();
  const explicit = options.connectionString || process.env.MIGRATION_DATABASE_URL || undefined;
  const connection = resolveDatabaseConnection(explicit);

  const journal = readJournal(folder);
  if (journal.entries.length === 0) throw new Error("The migration journal is empty");
  const migrations = readMigrationFiles({ migrationsFolder: folder });
  const baseline = migrations[0];

  const client = new pg.Client({
    connectionString: connection.connectionString,
    ssl: connection.ssl,
    connectionTimeoutMillis: 15000,
  });
  const notices: string[] = [];
  client.on("notice", (n) => {
    const line = String(n.message ?? "");
    // IF NOT EXISTS / DROP ... IF EXISTS chatter from drizzle's own bookkeeping and the scratch schema
    if (/(does not exist|already exists), skipping|^drop cascades to/.test(line)) return;
    notices.push(line);
    log(line);
  });
  client.on("error", (err) => log(`connection error: ${err.message}`));

  await client.connect();
  let locked = false;
  try {
    await client.query("SET TIME ZONE 'UTC'");
    await client.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK_KEY]);
    locked = true;

    const appliedBefore = await countApplied(client);
    const baselineRecorded =
      appliedBefore > 0 &&
      Number(
        await scalar<string>(client, 'SELECT count(*) FROM "drizzle"."__drizzle_migrations" WHERE hash = $1', [baseline.hash]),
      ) > 0;

    let mode: MigrateResult["mode"];
    if (baselineRecorded) {
      mode = "up-to-date";
    } else if ((await userTableCount(client)) > 0) {
      await convergeExisting(client, folder, baseline.sql, baseline.hash, baseline.folderMillis, log);
      mode = "converged";
    } else {
      mode = "fresh";
    }

    // Baseline (fresh databases) and every later migration: drizzle's own migrator, one transaction.
    await migrate(drizzle(client), { migrationsFolder: folder });

    const appliedAfter = await countApplied(client);
    if (mode === "up-to-date" && appliedAfter === appliedBefore) {
      log("Database schema is up to date.");
    } else {
      log(`Database schema is up to date (${mode}; ${appliedBefore} -> ${appliedAfter} migrations recorded).`);
    }
    return { mode, appliedBefore, appliedAfter, notices };
  } finally {
    if (locked) await client.query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK_KEY]).catch(() => {});
    await client.end().catch(() => {});
  }
}
