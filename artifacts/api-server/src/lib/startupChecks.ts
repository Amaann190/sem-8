import { DEV_SECRET, isDevOrTestEnv } from "./jwt";

/** Values published in this repository, plus the obvious ones. Compared trimmed and case-insensitively. */
const PLACEHOLDER_SECRETS = new Set([
  "change-me-to-a-long-random-string", // .env.example JWT_SECRET
  "change-me-too", // .env.example CRON_SECRET
  DEV_SECRET.toLowerCase(),
  "test-jwt-secret-not-for-production", // tests/setup/test-env.ts
  "change-me",
  "change_me",
  "changeme",
  "secret",
  "jwt-secret",
  "jwt_secret",
  "cron-secret",
  "cron_secret",
  "your-secret-key",
  "password",
  "admin",
  "test",
]);

export const MIN_JWT_SECRET_LENGTH = 32;

export interface SecretCheckResult {
  /** Reasons the server must not start. */
  fatal: string[];
  warnings: string[];
}

/**
 * Refuses secrets anyone can read in this repository, and warns about a short JWT_SECRET (only a warning, because a
 * running deployment may have one and must survive its next deploy). Skipped only when NODE_ENV is "development" or
 * "test", the same rule assertJwtConfigured() uses for a missing JWT_SECRET, so an unset NODE_ENV is checked too.
 * Messages name the variable and the reason, never the value.
 */
export function checkProductionSecrets(env: Record<string, string | undefined>): SecretCheckResult {
  const result: SecretCheckResult = { fatal: [], warnings: [] };
  if (isDevOrTestEnv(env)) return result;

  for (const name of ["JWT_SECRET", "CRON_SECRET"]) {
    const value = env[name]?.trim();
    if (value && PLACEHOLDER_SECRETS.has(value.toLowerCase())) {
      result.fatal.push(
        `${name} is a publicly known placeholder value. Set it to a long random string (for example the output of "openssl rand -hex 32").`,
      );
    }
  }

  const jwtSecret = env.JWT_SECRET?.trim();
  if (jwtSecret && jwtSecret.length < MIN_JWT_SECRET_LENGTH) {
    result.warnings.push(
      `JWT_SECRET is shorter than ${MIN_JWT_SECRET_LENGTH} characters, so it is easier to guess and forge logins with. Replace it with a long random string (everyone has to log in again).`,
    );
  }
  return result;
}
