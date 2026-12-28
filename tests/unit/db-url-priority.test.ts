// A database variable that is set but ignored must be reported. Run: npx vitest run --config vitest.unit.config.ts tests/unit/db-url-priority.test.ts
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { resolveDatabaseConnection } from "../../lib/db/src/connection";

const NAMES = ["DATABASE_URL", "NEON_DATABASE_URL", "SUPABASE_DATABASE_URL"] as const;
const A = "postgres://app:pw-a@127.0.0.1:5432/first";
const B = "postgres://app:pw-b@127.0.0.1:5432/second";

// resolveDatabaseConnection() writes the chosen URL back into all three variables, so put the real ones back by hand.
let saved: Record<string, string | undefined>;
let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  saved = Object.fromEntries(NAMES.map((name) => [name, process.env[name]]));
  for (const name of NAMES) delete process.env[name];
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const name of NAMES) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
});

it("uses the legacy alias and says that DATABASE_URL is ignored", () => {
  process.env.DATABASE_URL = A;
  process.env.NEON_DATABASE_URL = B;
  expect(resolveDatabaseConnection().database).toBe("second");
  expect(warn).toHaveBeenCalledTimes(1);
  const message = String(warn.mock.calls[0][0]);
  expect(message).toContain("NEON_DATABASE_URL is used");
  expect(message).toContain("DATABASE_URL is also set");
  expect(message).not.toContain("pw-a");
  expect(message).not.toContain("pw-b");
  expect(message).not.toContain("127.0.0.1");
});

it("names every ignored variable", () => {
  process.env.DATABASE_URL = A;
  process.env.SUPABASE_DATABASE_URL = A;
  process.env.NEON_DATABASE_URL = B;
  resolveDatabaseConnection();
  expect(String(warn.mock.calls[0][0])).toContain("SUPABASE_DATABASE_URL and DATABASE_URL are also set");
});

it("stays quiet when the variables agree, when only one is set, and for an explicit URL", () => {
  process.env.DATABASE_URL = A;
  process.env.NEON_DATABASE_URL = ` "${A}" `; // same database, written with quotes and spaces
  resolveDatabaseConnection();

  for (const name of NAMES) delete process.env[name];
  process.env.DATABASE_URL = A;
  resolveDatabaseConnection();

  for (const name of NAMES) delete process.env[name];
  process.env.DATABASE_URL = A;
  process.env.NEON_DATABASE_URL = B;
  expect(resolveDatabaseConnection(A).database).toBe("first");
  expect(process.env.NEON_DATABASE_URL).toBe(B); // an explicit URL leaves the environment alone

  expect(warn).not.toHaveBeenCalled();
});

it("warns only once, because the first call makes the variables equal", () => {
  process.env.DATABASE_URL = A;
  process.env.SUPABASE_DATABASE_URL = B;
  resolveDatabaseConnection();
  resolveDatabaseConnection();
  expect(warn).toHaveBeenCalledTimes(1);
  expect(process.env.DATABASE_URL).toBe(B);
});
