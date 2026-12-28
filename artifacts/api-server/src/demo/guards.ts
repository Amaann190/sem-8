/**
 * Safety checks of the demo seed. They run (and are unit-tested) before anything that could open a database connection
 * is loaded. The one import only reads and parses URLs.
 */
import { resolveDatabaseConnection } from "../../../../lib/db/src/connection";

export class DemoSeedRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DemoSeedRefused";
  }
}

type Env = Record<string, string | undefined>;

const LOCAL_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "::1"]);

export function isLocalHost(host: string): boolean {
  return LOCAL_HOSTS.has(host.trim().toLowerCase().replace(/^\[|\]$/g, ""));
}

export function assertNotProduction(env: Env): void {
  if ((env.NODE_ENV ?? "").trim().toLowerCase() === "production") {
    throw new DemoSeedRefused("NODE_ENV is \"production\". Demo data is only for a local development database.");
  }
}

/**
 * Returns the connection string the app would really use for this value, and throws unless its server is this machine.
 * The app rewrites the value first (lib/db/src/connection.ts: everything before the last "@" is the password, also in
 * the query string), so the host is read from its result and never from the raw text. Errors never echo the URL,
 * because it has a password.
 */
export function resolveLocalDatabaseUrl(rawUrl: string, name: string): string {
  const invalid = () => new DemoSeedRefused(`${name} is not a valid Postgres URL.`);
  const resolve = (value: string) => {
    try {
      // With an explicit value this only parses: it neither reads nor sets the environment's database variables.
      return resolveDatabaseConnection(value);
    } catch {
      throw invalid();
    }
  };
  const connection = resolve(rawUrl);
  const url = new URL(connection.connectionString);
  if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") {
    throw new DemoSeedRefused(`${name} is not a postgres:// URL.`);
  }
  // The pg driver lets ?host= and ?port= replace the host and port of the URL.
  for (const key of url.searchParams.keys()) {
    if (["host", "hostaddr", "port"].includes(key.toLowerCase())) {
      throw new DemoSeedRefused(`${name} sets "${key}" as a query parameter; put the host and port in the URL itself.`);
    }
  }
  if (!isLocalHost(url.hostname)) {
    throw new DemoSeedRefused(
      `${name} points at "${url.hostname || "(no host)"}". Demo data only goes into a database on this machine (localhost, 127.0.0.1 or ::1).`,
    );
  }
  // The app resolves the string again when it is handed over, so a second pass must not lead anywhere else.
  if (resolve(connection.connectionString).connectionString !== connection.connectionString) throw invalid();
  return connection.connectionString;
}

const URL_VARIABLES = ["NEON_DATABASE_URL", "SUPABASE_DATABASE_URL", "DATABASE_URL"] as const;

/**
 * The database the app would use (NEON_DATABASE_URL, then SUPABASE_DATABASE_URL, then DATABASE_URL). Every database
 * variable that is set must be local, also the ones that would not be used, so a half-changed .env is refused.
 */
export function resolveSeedDatabaseUrl(env: Env): string {
  let chosen: string | undefined;
  for (const name of [...URL_VARIABLES, "MIGRATION_DATABASE_URL"]) {
    const value = env[name]?.trim();
    if (!value) continue;
    const resolved = resolveLocalDatabaseUrl(value, name);
    if (name !== "MIGRATION_DATABASE_URL") chosen ??= resolved;
  }
  if (!chosen) {
    throw new DemoSeedRefused("DATABASE_URL is not set. Start the local database with `npm run db:dev` and use the URL it prints.");
  }
  return chosen;
}

/** The shared demo password from DEMO_PASSWORD, or null when one has to be generated. */
export function readDemoPassword(env: Env): string | null {
  const value = env.DEMO_PASSWORD;
  if (value === undefined || value === "") return null;
  if (value.length < 8 || value.length > 72) {
    throw new DemoSeedRefused("DEMO_PASSWORD must be 8 to 72 characters long.");
  }
  return value;
}

/** Every check that needs no database, in order. Returns the resolved URL of the checked database. */
export function checkEnvironment(env: Env): string {
  assertNotProduction(env);
  const url = resolveSeedDatabaseUrl(env);
  readDemoPassword(env);
  return url;
}

/** Refuses when existing-data.ts found anything the app did not write itself. */
export function assertDatabaseEmpty(found: string[]): void {
  if (found.length > 0) {
    throw new DemoSeedRefused(
      `This database already holds data (${found.join("; ")}). Demo data only goes into an empty database, and there is no reset option. ` +
        "To start over: stop the local database, delete .local/pgdata, start it again and re-run this command.",
    );
  }
}
