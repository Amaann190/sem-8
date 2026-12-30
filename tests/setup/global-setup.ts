import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import os from "node:os";
import pg from "pg";
import EmbeddedPostgres from "embedded-postgres";
import { loadDotEnv, resolveDatabaseConnection } from "../../lib/db/src/connection";
import {
  assertLocalDatabaseUrl,
  getTestDatabaseUrl,
  testDbEnv,
} from "./test-env";
import { detachFromLibrary, stopWindowsPostgres } from "../e2e/setup/stop-postgres";

const WAIT_MS = Number(process.env.TEST_DB_WAIT_MS || 60 * 1000);

function isListening(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = net.connect({ host, port });
    const done = (ok: boolean) => { sock.destroy(); resolve(ok); };
    sock.setTimeout(2000, () => done(false));
    sock.once("connect", () => done(true));
    sock.once("error", () => done(false));
  });
}

/**
 * The setup drops the schema, so first prove that a developer's .env cannot redirect it: run the app's own .env step
 * (it does nothing in test mode), then require every database setting, and the connection the app would open, to be the
 * test database.
 */
function assertTestDatabaseIsPinned(url: string): void {
  loadDotEnv();
  for (const key of ["DATABASE_URL", "NEON_DATABASE_URL", "SUPABASE_DATABASE_URL", "MIGRATION_DATABASE_URL"]) {
    if (process.env[key] !== url) {
      throw new Error(`Refusing to run tests: ${key} does not point at the test database (is it set in a .env file?).`);
    }
  }
  const used = resolveDatabaseConnection();
  const expected = resolveDatabaseConnection(url);
  if (used.connectionString !== expected.connectionString) {
    throw new Error(`Refusing to run tests: the app would connect to "${used.database}" on ${used.host}, not to the test database.`);
  }
}

async function waitForPostgres(url: string): Promise<void> {
  const deadline = Date.now() + WAIT_MS;
  let lastErr: unknown;
  for (;;) {
    const client = new pg.Client({ connectionString: url, ssl: false, connectionTimeoutMillis: 5000 });
    try {
      await client.connect();
      await client.query("select 1");
      await client.end();
      return;
    } catch (err) {
      lastErr = err;
      await client.end().catch(() => {});
      if (Date.now() > deadline) {
        throw new Error(
          `Test Postgres not reachable at ${new URL(url).host} after ${Math.round(WAIT_MS / 1000)}s: ${(lastErr as Error)?.message}`
        );
      }
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
}

export default async function setup(): Promise<() => Promise<void>> {
  const url = getTestDatabaseUrl();
  assertLocalDatabaseUrl(url);

  Object.assign(process.env, testDbEnv(url));
  process.env.TEST_DATABASE_URL = url;
  assertTestDatabaseIsPinned(url);

  // Use an external Postgres if one is listening; otherwise start an embedded one.
  const u = new URL(url);
  const host = u.hostname.replace(/^\[|\]$/g, "");
  const port = Number(u.port || 5432);
  const dataDir = path.join(os.tmpdir(), "agencyos-test-pg");
  let embedded: EmbeddedPostgres | undefined;
  const dbName = decodeURIComponent(u.pathname.replace(/^\//, "")) || "agencyos_test";
  if (!(await isListening(host, port))) {
    fs.rmSync(dataDir, { recursive: true, force: true });
    embedded = new EmbeddedPostgres({
      databaseDir: dataDir,
      user: decodeURIComponent(u.username),
      password: decodeURIComponent(u.password),
      port,
      persistent: false,
      initdbFlags: ["--encoding=UTF8", "--locale=C"],
    });
    await embedded.initialise();
    await embedded.start();
    await embedded.createDatabase(dbName);
    if (process.platform === "win32") {
      // Also when the run is ended early: a database that lives on keeps the port, and the next run cannot start.
      detachFromLibrary(embedded);
      process.once("exit", () => stopWindowsPostgres(dataDir));
    }
  }

  await waitForPostgres(url);

  // 1. Fresh schema.
  const admin = new pg.Client({ connectionString: url, ssl: false });
  await admin.connect();
  try {
    await admin.query("DROP SCHEMA IF EXISTS public CASCADE");
    await admin.query("DROP SCHEMA IF EXISTS drizzle CASCADE");
    await admin.query("CREATE SCHEMA public");
  } finally {
    await admin.end();
  }

  // 2. Build the schema by running the real migrations (the same code the API runs at startup and `npm run db:migrate`
  //    runs), so every test run proves the migrations work on an empty database. There is no `drizzle-kit push` here.
  const { runMigrations } = await import("../../lib/db/src/migrate");
  const migrated = await runMigrations({ connectionString: url, log: () => {} });
  if (migrated.mode !== "fresh") {
    throw new Error(`Expected the migrations to build a fresh schema, got mode "${migrated.mode}"`);
  }

  // 3. Run the API's own bootstrap (data only: default SUPER_ADMIN seeding, holidays, user sync). It creates no tables.
  const { bootstrapDatabase } = await import("../../artifacts/api-server/src/lib/bootstrap");
  await bootstrapDatabase();
  const { pool } = await import("@workspace/db");
  await pool.end?.();

  return async () => {
    if (!embedded) return;
    if (process.platform === "win32") {
      stopWindowsPostgres(dataDir);
      try {
        fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      } catch {
        // Windows can hold a file for a moment longer. The next run deletes the folder before it starts.
      }
    } else {
      await embedded.stop();
    }
  };
}
