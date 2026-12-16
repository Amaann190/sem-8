import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import dotenv from "dotenv";
import path from "path";
import fs from "fs";
import * as schema from "./schema/index.js";

const { Pool } = pg;

// Load .env from the workspace root. Variables already present in the process
// environment win, so a real deployment (or a test run) can never be redirected
// to another database by a stray .env file.
let currentDir = process.cwd();
let envLoaded = false;
while (currentDir && currentDir !== "/") {
  const envPath = path.resolve(currentDir, ".env");
  if (fs.existsSync(envPath)) {
    dotenv.config({ path: envPath, override: false });
    envLoaded = true;
    break;
  }
  const parent = path.dirname(currentDir);
  if (!parent || parent === currentDir) break;
  currentDir = parent;
}
if (!envLoaded && fs.existsSync("/.env")) {
  dotenv.config({ path: "/.env", override: false });
}

// A PostgreSQL URL is mandatory. There is no fallback database of any kind: a
// silent fallback would make the app look healthy while writing data somewhere
// the operator cannot see.
let databaseUrl =
  process.env.NEON_DATABASE_URL ||
  process.env.SUPABASE_DATABASE_URL ||
  process.env.DATABASE_URL ||
  "";

if (!databaseUrl.trim()) {
  throw new Error(
    "No database configured: set DATABASE_URL (or NEON_DATABASE_URL / SUPABASE_DATABASE_URL) to a PostgreSQL connection string. Refusing to start without one.",
  );
}

{
  let cleanUrl = databaseUrl.trim();
  if (
    cleanUrl.startsWith("DATABASE_URL=") ||
    cleanUrl.startsWith("NEON_DATABASE_URL=") ||
    cleanUrl.startsWith("SUPABASE_DATABASE_URL=")
  ) {
    cleanUrl = cleanUrl.substring(cleanUrl.indexOf("=") + 1).trim();
  }
  if ((cleanUrl.startsWith('"') && cleanUrl.endsWith('"')) || (cleanUrl.startsWith("'") && cleanUrl.endsWith("'"))) {
    cleanUrl = cleanUrl.substring(1, cleanUrl.length - 1).trim();
  }

  // Ensure an unencoded '@' in the password part is safely URL encoded
  const protocolEnd = cleanUrl.indexOf("://");
  const lastAt = cleanUrl.lastIndexOf("@");
  if (protocolEnd !== -1 && lastAt > protocolEnd + 3) {
    const userPassHost = cleanUrl.substring(protocolEnd + 3);
    const hostAt = userPassHost.lastIndexOf("@");
    if (hostAt !== -1) {
      const userPass = userPassHost.substring(0, hostAt);
      const hostAndRest = userPassHost.substring(hostAt + 1);
      const colonIdx = userPass.indexOf(":");
      if (colonIdx !== -1) {
        const username = userPass.substring(0, colonIdx);
        const rawPass = userPass.substring(colonIdx + 1);
        let decodedPass = rawPass;
        try {
          decodedPass = decodeURIComponent(rawPass);
        } catch {
          // keep the raw value
        }
        cleanUrl = `${cleanUrl.substring(0, protocolEnd + 3)}${username}:${encodeURIComponent(decodedPass)}@${hostAndRest}`;
      }
    }
  }

  databaseUrl = cleanUrl;
  process.env.DATABASE_URL = cleanUrl;
  process.env.NEON_DATABASE_URL = cleanUrl;
  process.env.SUPABASE_DATABASE_URL = cleanUrl;
}

let parsedUrl: URL;
try {
  parsedUrl = new URL(databaseUrl);
} catch (err: any) {
  throw new Error(`DATABASE_URL is not a valid connection string: ${err?.message || err}`);
}

const dbHost = parsedUrl.hostname.replace(/^\[|\]$/g, "").toLowerCase();
const isLocalhost = dbHost === "localhost" || dbHost === "127.0.0.1" || dbHost === "::1";

// SSL is controlled by, in order: DB_SSL=true|false, then sslmode in the URL
// (disable => off, anything else => on), then the host (local => off, remote => on).
function resolveSsl(): false | { rejectUnauthorized: boolean } {
  const sslmode = (parsedUrl.searchParams.get("sslmode") || "").toLowerCase();
  const envSsl = (process.env.DB_SSL || "").trim().toLowerCase();

  let useSsl: boolean;
  if (envSsl === "true") useSsl = true;
  else if (envSsl === "false") useSsl = false;
  else if (sslmode) useSsl = sslmode !== "disable";
  else useSsl = !isLocalhost;

  if (!useSsl) return false;
  // Certificate verification is on by default. Only an explicit opt-out
  // (DB_SSL_REJECT_UNAUTHORIZED=false) turns it off, for providers with
  // self-signed or private-CA certificates.
  const rejectUnauthorized = (process.env.DB_SSL_REJECT_UNAUTHORIZED || "").trim().toLowerCase() !== "false";
  return { rejectUnauthorized };
}

const ssl = resolveSsl();

// pg would parse sslmode from the URL itself; we build the ssl option explicitly
// above, so strip the SSL-related query parameters to avoid conflicting behaviour.
for (const key of ["sslmode", "sslcert", "sslkey", "sslrootcert", "uselibpqcompat"]) {
  parsedUrl.searchParams.delete(key);
}
const poolConnectionString = parsedUrl.toString();

console.log(
  `[Database] host=${parsedUrl.hostname} database=${parsedUrl.pathname.replace(/^\//, "")} ssl=${
    ssl ? (ssl.rejectUnauthorized ? "on(verify)" : "on(no-verify)") : "off"
  }`,
);

const poolConfig: pg.PoolConfig = {
  connectionString: poolConnectionString,
  connectionTimeoutMillis: 15000,
  max: parseInt(process.env.DB_POOL_MAX || "50", 10),
  idleTimeoutMillis: 30000,
  ssl,
};

const pool = new Pool(poolConfig);

pool.on("error", (err) => {
  console.warn("[Database] Suppressed pg pool background error:", err?.message || err);
});

// Strip the 'name' property from query objects to avoid PgBouncer transaction-mode
// prepared statement errors.
const originalQuery = pool.query.bind(pool) as any;
pool.query = function (sql: any, params?: any, cb?: any) {
  let queryObj = sql;
  if (typeof sql === "object" && sql !== null) {
    queryObj = { ...sql };
    if ("name" in queryObj) delete queryObj.name;
  }
  const log = (err: any) =>
    console.error("[PostgreSQL Query Error]:", err?.message || err, "\nSQL:", typeof queryObj === "object" ? queryObj.text : queryObj);

  if (typeof params === "function") {
    cb = params;
    params = undefined;
  }
  if (cb) {
    const wrappedCb = (err: any, res: any) => {
      if (err) log(err);
      cb(err, res);
    };
    return params !== undefined ? originalQuery(queryObj, params, wrappedCb) : originalQuery(queryObj, wrappedCb);
  }
  const p = params !== undefined ? originalQuery(queryObj, params) : originalQuery(queryObj);
  return p.catch((err: any) => {
    log(err);
    throw err;
  });
} as any;

const db = drizzle(pool, { schema });

// Self-healing database schema migrations
(async () => {
  try {
    await pool.query(`
        ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "is_delegated_admin" boolean DEFAULT false;
        ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "portal_mode" text DEFAULT 'MODE_1';
        ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "view_all_clients" boolean DEFAULT false;
        ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "refresh_sessions" jsonb DEFAULT '[]'::jsonb;
        ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "must_change_password" boolean DEFAULT false NOT NULL;
        ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "description" text;
        ALTER TABLE "clients" ADD COLUMN IF NOT EXISTS "portal_token_expires_at" timestamp;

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
      `);
  } catch (err: any) {
    console.warn("[Database] Schema check warning:", err?.message || err);
  }
})();

export { pool, db };
export * from "./schema/index.js";
