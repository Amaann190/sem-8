// Shared test-environment constants. Test-only credentials for a throwaway local Postgres.
export const DEFAULT_TEST_DATABASE_URL =
  "postgres://agency:agency_test_pw@127.0.0.1:55432/agencyos_test";

export const TEST_ADMIN_EMAIL = process.env.TEST_ADMIN_EMAIL || "test-admin@agencyos.test";
export const TEST_ADMIN_PASSWORD = process.env.TEST_ADMIN_PASSWORD || "Test-Admin-Pass-1!";
export const TEST_ADMIN_NAME = process.env.TEST_ADMIN_NAME || "Test Super Admin";

export function getTestDatabaseUrl(): string {
  return (process.env.TEST_DATABASE_URL || DEFAULT_TEST_DATABASE_URL).trim();
}

/** Throws unless the URL points at this machine. Protects real databases. */
export function assertLocalDatabaseUrl(url: string): void {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    throw new Error("TEST_DATABASE_URL is not a valid URL; refusing to run tests.");
  }
  const allowed = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
  if (!allowed.has(host)) {
    throw new Error(
      `Refusing to run tests: TEST_DATABASE_URL host "${host}" is not localhost/127.0.0.1/::1. ` +
        "The test setup drops the public schema and must never touch a real database."
    );
  }
}

/** Env vars the app's DB layer reads; all point at the test DB. */
export function testDbEnv(url: string): Record<string, string> {
  return {
    DATABASE_URL: url,
    NEON_DATABASE_URL: url,
    SUPABASE_DATABASE_URL: url,
    MIGRATION_DATABASE_URL: url,
    DB_SSL: "false",
    DEFAULT_ADMIN_EMAIL: TEST_ADMIN_EMAIL,
    DEFAULT_ADMIN_PASSWORD: TEST_ADMIN_PASSWORD,
    DEFAULT_ADMIN_NAME: TEST_ADMIN_NAME,
    JWT_SECRET: process.env.JWT_SECRET || "test-jwt-secret-not-for-production",
    NODE_ENV: "test",
  };
}
