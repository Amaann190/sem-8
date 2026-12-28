// Database values must never reach the logs. Run: npx vitest run --config vitest.unit.config.ts tests/unit/log-safe-error.test.ts
import { DrizzleQueryError } from "drizzle-orm/errors";
import pino from "pino";
import { describe, expect, it } from "vitest";
import { cleanLogErrors, serializeError } from "../../artifacts/api-server/src/lib/logSafeError";

function logged(entry: Record<string, unknown>, viaChild = false): { text: string; json: any } {
  let text = "";
  const base = pino({ formatters: { log: cleanLogErrors }, serializers: { err: (e: unknown) => serializeError(e) } }, { write: (line: string) => { text += line; } });
  (viaChild ? base.child({ category: "db" }) : base).error(entry, "Unhandled error");
  return { text, json: JSON.parse(text) };
}

const pgError = Object.assign(new Error('null value in column "name" violates not-null constraint'), {
  code: "23502", table: "users", column: "name", detail: "Failing row contains (HASH-SECRET, ABCDE1234F).",
});
const queryError = new DrizzleQueryError('insert into "users" ("password", "pan") values ($1, $2)', ["HASH-SECRET", "ABCDE1234F"], pgError);

describe("errors in the logs", () => {
  it("keep the SQL, value count, pg code and frames, but no values", () => {
    const { text, json } = logged({ err: queryError, method: "POST" });
    expect(text).not.toMatch(/HASH-SECRET|ABCDE1234F/);
    expect(json.method).toBe("POST");
    expect(json.err).toMatchObject({ type: "DrizzleQueryError", paramCount: 2, cause: { code: "23502", table: "users", column: "name" } });
    expect(json.err.message).toContain('insert into "users"');
    expect(json.err.stack).toMatch(/^\s+at /);
  });

  it("are cleaned under any key, in child loggers and when wrapped in another error", () => {
    const wrapped = new Error("Could not save", { cause: queryError });
    for (const entry of [{ tErr: queryError }, { cause: queryError }, { err: wrapped }]) {
      expect(logged(entry, true).text).not.toMatch(/HASH-SECRET|ABCDE1234F/);
    }
    expect(logged({ err: wrapped }).json.err.message).toBe("Could not save");
  });

  it("drop the rejected value from a bad-input message", () => {
    const { text, json } = logged({ err: Object.assign(new Error('invalid input syntax for type integer: "9876543210"'), { code: "22P02" }) });
    expect(text).not.toContain("9876543210");
    expect(json.err.message).toBe("invalid input syntax for type integer: [value removed]");
  });
});
