import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { checkProductionSecrets } from "../../artifacts/api-server/src/lib/startupChecks";

const GOOD = "k3J9vQ2mX7pL5sR8tW1yB4nC6dF0gH2jZ";
const production = (env: Record<string, string | undefined>) =>
  checkProductionSecrets({ NODE_ENV: "production", JWT_SECRET: GOOD, ...env });

describe("production secret check", () => {
  it("accepts long random secrets, with or without CRON_SECRET", () => {
    expect(production({ CRON_SECRET: GOOD })).toEqual({ fatal: [], warnings: [] });
    expect(production({})).toEqual({ fatal: [], warnings: [] });
    expect(production({ CRON_SECRET: "" })).toEqual({ fatal: [], warnings: [] });
  });

  it("refuses the values shipped in .env.example", () => {
    const example = fs.readFileSync(path.resolve(__dirname, "../../.env.example"), "utf8");
    for (const name of ["JWT_SECRET", "CRON_SECRET"]) {
      const value = example.match(new RegExp(`^${name}=(.+)$`, "m"))?.[1];
      expect(value, name).toBeTruthy();
      const { fatal } = production({ [name]: value });
      expect(fatal).toHaveLength(1);
      expect(fatal[0]).toContain(name);
    }
  });

  it.each(["changeme", "SECRET", "Password", "  change-me-too \n", "agency-os-dev-only-secret-not-for-production"])(
    "refuses the placeholder %j",
    (value) => {
      expect(production({ JWT_SECRET: value }).fatal).toHaveLength(1);
      expect(production({ CRON_SECRET: value }).fatal).toHaveLength(1);
    },
  );

  it("only warns about a short JWT_SECRET, and not about a short CRON_SECRET", () => {
    const short = production({ JWT_SECRET: "x9".repeat(15) });
    expect(short.fatal).toEqual([]);
    expect(short.warnings).toHaveLength(1);
    expect(short.warnings[0]).toContain("JWT_SECRET");
    expect(production({ JWT_SECRET: "x9".repeat(16) }).warnings).toEqual([]);
    expect(production({ CRON_SECRET: "x9x9" })).toEqual({ fatal: [], warnings: [] });
  });

  it.each([undefined, "", "staging", "Development"])("also checks when NODE_ENV is %j", (NODE_ENV) => {
    const { fatal } = checkProductionSecrets({ NODE_ENV, JWT_SECRET: "change-me-to-a-long-random-string", CRON_SECRET: "change-me-too" });
    expect(fatal).toHaveLength(2);
    expect(checkProductionSecrets({ NODE_ENV, JWT_SECRET: "zq81-short-one" })).toMatchObject({ fatal: [], warnings: [expect.any(String)] });
  });

  it("changes nothing in development and test", () => {
    for (const NODE_ENV of ["development", "test"]) {
      expect(checkProductionSecrets({ NODE_ENV, JWT_SECRET: "changeme", CRON_SECRET: "secret" })).toEqual({ fatal: [], warnings: [] });
    }
  });

  it("never puts a secret's value in a message", () => {
    for (const value of ["change-me-to-a-long-random-string", "ChangeMe", "zq81-short-one"]) {
      const { fatal, warnings } = production({ JWT_SECRET: value, CRON_SECRET: value });
      const text = [...fatal, ...warnings].join("\n");
      expect(text).not.toBe("");
      expect(text.toLowerCase()).not.toContain(value.toLowerCase());
    }
  });
});
