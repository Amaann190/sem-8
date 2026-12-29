/**
 * The addresses of this run, and the values global-setup hands to the tests through the environment.
 * password() and publicLinks() only work inside a test (or a hook), not at the top of a spec file.
 */

function portFrom(name: string, fallback: number): number {
  const value = process.env[name];
  if (!value) return fallback;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`${name} must be a port number, not "${value}".`);
  return port;
}

export const e2ePort = (): number => portFrom("E2E_PORT", 3123);
export const e2eDbPort = (): number => portFrom("E2E_DB_PORT", 55434);
export const baseUrl = (): string => `http://127.0.0.1:${e2ePort()}`;

/** The variables global-setup writes. */
export const RUN_VARIABLES = {
  password: "E2E_RUN_PASSWORD",
  portal: "E2E_RUN_PORTAL_PATH",
  calendar: "E2E_RUN_CALENDAR_PATH",
} as const;

function fromSetup(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set. Read it inside a test; tests/e2e/setup/global-setup.ts fills it before the first test.`);
  return value;
}

/** The password of every demo account in this run. */
export const password = (): string => fromSetup(RUN_VARIABLES.password);

/** The two client links of Moonbeam Bakery that need no sign-in, as paths: `page.goto(publicLinks().portal)`. */
export const publicLinks = (): { portal: string; calendar: string } => ({
  portal: fromSetup(RUN_VARIABLES.portal),
  calendar: fromSetup(RUN_VARIABLES.calendar),
});
