// A developer's .env must never reach a test run. Run: npx vitest run --config vitest.unit.config.ts tests/unit/test-env-isolation.test.ts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { loadDotEnv } from "../../lib/db/src/connection";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agencyos-env-"));
fs.writeFileSync(path.join(dir, ".env"), "DOTENV_PROBE=from-dotenv\n");

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  delete process.env.DOTENV_PROBE;
});

it("ignores .env in test mode and still reads it otherwise", () => {
  vi.spyOn(process, "cwd").mockReturnValue(dir);
  vi.stubEnv("NODE_ENV", "test");
  loadDotEnv();
  expect(process.env.DOTENV_PROBE).toBeUndefined();
  vi.stubEnv("NODE_ENV", "development");
  loadDotEnv();
  expect(process.env.DOTENV_PROBE).toBe("from-dotenv");
});
