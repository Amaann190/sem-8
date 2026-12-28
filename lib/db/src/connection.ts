import dotenv from "dotenv";
import path from "path";
import fs from "fs";

export interface DatabaseConnection {
  /** Connection string with the SSL query parameters removed (SSL is configured through `ssl`). */
  connectionString: string;
  ssl: false | { rejectUnauthorized: boolean };
  host: string;
  database: string;
}

/**
 * Loads the workspace .env (walking up from the working directory). Variables already present in the process
 * environment win, so a real deployment can never be redirected to another database by a stray .env.
 * Test runs ignore .env altogether: its keys (WhatsApp, Telegram, AI) and limits must not reach the tests.
 */
export function loadDotEnv(): void {
  if (process.env.NODE_ENV === "test") return;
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
}

function cleanConnectionString(raw: string): string {
  let cleanUrl = raw.trim();
  if (
    cleanUrl.startsWith("DATABASE_URL=") ||
    cleanUrl.startsWith("NEON_DATABASE_URL=") ||
    cleanUrl.startsWith("SUPABASE_DATABASE_URL=") ||
    cleanUrl.startsWith("MIGRATION_DATABASE_URL=")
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
  return cleanUrl;
}

const DATABASE_URL_VARIABLES = ["NEON_DATABASE_URL", "SUPABASE_DATABASE_URL", "DATABASE_URL"] as const;

/**
 * Says so, once, when a database variable is set but ignored because one earlier in the priority order points somewhere
 * else. Without this, a server with a forgotten NEON_DATABASE_URL quietly uses that database and not DATABASE_URL.
 * Only the names are printed, never the values. It runs before the three variables are made equal below, so later
 * calls find nothing to report.
 */
function warnAboutIgnoredDatabaseUrls(usedUrl: string): void {
  const used = DATABASE_URL_VARIABLES.find((name) => (process.env[name] || "").trim());
  const ignored = DATABASE_URL_VARIABLES.filter((name) => {
    const value = (process.env[name] || "").trim();
    return name !== used && value !== "" && cleanConnectionString(value) !== usedUrl;
  });
  if (!used || ignored.length === 0) return;
  console.warn(
    `[db] WARNING: ${used} is used for the database connection. ${ignored.join(" and ")} ${ignored.length > 1 ? "are" : "is"} also set, ` +
      `to a different database, and ${ignored.length > 1 ? "are" : "is"} ignored. Remove the variables you do not use ` +
      `(priority: NEON_DATABASE_URL, then SUPABASE_DATABASE_URL, then DATABASE_URL).`,
  );
}

/**
 * Resolves the PostgreSQL connection. A URL is mandatory: there is no fallback database of any kind, because a silent
 * fallback would make the app look healthy while writing data somewhere the operator cannot see.
 *
 * Priority: `explicitUrl`, then NEON_DATABASE_URL > SUPABASE_DATABASE_URL > DATABASE_URL.
 */
export function resolveDatabaseConnection(explicitUrl?: string): DatabaseConnection {
  const fromEnv =
    process.env.NEON_DATABASE_URL || process.env.SUPABASE_DATABASE_URL || process.env.DATABASE_URL || "";
  const raw = (explicitUrl || fromEnv).trim();
  if (!raw) {
    throw new Error(
      "No database configured: set DATABASE_URL (or NEON_DATABASE_URL / SUPABASE_DATABASE_URL) to a PostgreSQL connection string. Refusing to start without one.",
    );
  }
  const cleanUrl = cleanConnectionString(raw);
  if (!explicitUrl) {
    warnAboutIgnoredDatabaseUrls(cleanUrl);
    process.env.DATABASE_URL = cleanUrl;
    process.env.NEON_DATABASE_URL = cleanUrl;
    process.env.SUPABASE_DATABASE_URL = cleanUrl;
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(cleanUrl);
  } catch (err: any) {
    throw new Error(`DATABASE_URL is not a valid connection string: ${err?.message || err}`);
  }

  const dbHost = parsedUrl.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const isLocalhost = dbHost === "localhost" || dbHost === "127.0.0.1" || dbHost === "::1";

  // SSL is controlled by, in order: DB_SSL=true|false, then sslmode in the URL
  // (disable => off, anything else => on), then the host (local => off, remote => on).
  const sslmode = (parsedUrl.searchParams.get("sslmode") || "").toLowerCase();
  const envSsl = (process.env.DB_SSL || "").trim().toLowerCase();
  let useSsl: boolean;
  if (envSsl === "true") useSsl = true;
  else if (envSsl === "false") useSsl = false;
  else if (sslmode) useSsl = sslmode !== "disable";
  else useSsl = !isLocalhost;

  let ssl: DatabaseConnection["ssl"] = false;
  if (useSsl) {
    // Certificate verification is on by default. Only an explicit opt-out
    // (DB_SSL_REJECT_UNAUTHORIZED=false) turns it off, for providers with self-signed or private-CA certificates.
    ssl = { rejectUnauthorized: (process.env.DB_SSL_REJECT_UNAUTHORIZED || "").trim().toLowerCase() !== "false" };
  }

  // pg would parse sslmode from the URL itself; the ssl option is built explicitly above, so strip the SSL-related
  // query parameters to avoid conflicting behaviour.
  for (const key of ["sslmode", "sslcert", "sslkey", "sslrootcert", "uselibpqcompat"]) {
    parsedUrl.searchParams.delete(key);
  }
  return {
    connectionString: parsedUrl.toString(),
    ssl,
    host: parsedUrl.hostname,
    database: parsedUrl.pathname.replace(/^\//, ""),
  };
}
