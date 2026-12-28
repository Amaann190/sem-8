// The demo seed (npm run db:demo) must refuse anything but an empty database on this machine. No database is used here.
import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import net from "node:net";
import path from "node:path";
import {
  assertDatabaseEmpty,
  checkEnvironment,
  readDemoPassword,
  resolveLocalDatabaseUrl,
} from "../../artifacts/api-server/src/demo/guards";
import { blankOutboundVariables, OUTBOUND_VARIABLES, restrictNetwork } from "../../artifacts/api-server/src/demo/isolation";
import { createRandom, gstinCheckDigit, makeGstin, makePan, monthStart } from "../../artifacts/api-server/src/demo/values";

const LOCAL = "postgres://u:p@127.0.0.1:5999/demo";

describe("demo seed: environment checks", () => {
  it("refuses production, however it is written", () => {
    for (const NODE_ENV of ["production", "PRODUCTION", " production "]) {
      expect(() => checkEnvironment({ NODE_ENV, DATABASE_URL: LOCAL })).toThrow(/production/);
    }
  });

  it("accepts only this machine as the database host", () => {
    for (const host of ["localhost", "127.0.0.1", "[::1]"]) {
      expect(() => resolveLocalDatabaseUrl(`postgres://u:p@${host}:5432/x`, "DATABASE_URL")).not.toThrow();
    }
    for (const url of [
      "postgres://u:p@db.example.com:5432/x",
      "postgres://u:p@localhost.example.com/x",
      "postgres://u:p@10.0.0.5/x",
      "postgres://localhost:p@db.example.com/x",
      "postgres://u:p@localhost/x?host=db.example.com",
      "postgres://u:p@localhost/x?HOST=db.example.com",
      "postgres:///x",
      "mysql://u:p@localhost/x",
      "not a url",
    ]) {
      expect(() => resolveLocalDatabaseUrl(url, "DATABASE_URL"), url).toThrow();
    }
  });

  it("judges the host the app connects to, not the host in the raw text", () => {
    const hostOf = (url: string) => new URL(resolveLocalDatabaseUrl(url, "DATABASE_URL")).hostname;
    // The app takes everything before the last "@" as the password, so these reach evil.example.com.
    for (const url of [
      "postgres://u:p@localhost:5432/x?application_name=a@evil.example.com",
      "postgres://localhost:5432/x?options=a@evil.example.com/y",
      "postgres://u:p@127.0.0.1/x#@evil.example.com",
      "DATABASE_URL=postgres://u:p@evil.example.com/x",
      "'postgres://u:p@evil.example.com/x'",
    ]) {
      expect(() => resolveLocalDatabaseUrl(url, "DATABASE_URL"), url).toThrow(/points at "evil\.example\.com"/);
    }
    for (const url of [
      "postgres://localhost@evil.example.com/db",
      "postgres://localhost:5432@evil.example.com/db",
      "postgres://u:p@localhost.evil.example.com/db",
      "postgres://u:p@localhost./db",
      "postgres://u:p@127.0.0.1./db",
      "postgres://u:p@127.1/db",
    ]) {
      expect(() => resolveLocalDatabaseUrl(url, "DATABASE_URL"), url).toThrow(/points at/);
    }
    expect(hostOf("postgres://u:p@[::1]:5432/db")).toBe("[::1]");
    // A password with a raw "@" is fine: the app reads it the same way.
    expect(resolveLocalDatabaseUrl("postgres://u:p@ss@localhost/db", "DATABASE_URL")).toBe("postgres://u:p%40ss@localhost/db");
  });

  it("uses the app's order: Neon, then Supabase, then DATABASE_URL, and leaves the environment alone", () => {
    const at = (db: string) => `postgres://u:p@localhost/${db}`;
    const before = { ...process.env };
    expect(checkEnvironment({ DATABASE_URL: at("c"), SUPABASE_DATABASE_URL: at("b"), NEON_DATABASE_URL: at("a") })).toBe(at("a"));
    expect(checkEnvironment({ DATABASE_URL: at("c"), SUPABASE_DATABASE_URL: at("b"), NEON_DATABASE_URL: "" })).toBe(at("b"));
    expect(checkEnvironment({ DATABASE_URL: at("c"), MIGRATION_DATABASE_URL: at("m") })).toBe(at("c"));
    expect(process.env).toEqual(before);
  });

  it("checks every database variable, and never prints the URL", () => {
    const remote = "postgres://u:topsecret@db.example.com/x";
    for (const name of ["NEON_DATABASE_URL", "SUPABASE_DATABASE_URL", "MIGRATION_DATABASE_URL"]) {
      let message = "";
      try {
        checkEnvironment({ DATABASE_URL: LOCAL, [name]: remote });
      } catch (err) {
        message = (err as Error).message;
      }
      expect(message).toContain(name);
      expect(message).not.toContain("topsecret");
    }
    expect(() => checkEnvironment({})).toThrow(/DATABASE_URL is not set/);
    expect(checkEnvironment({ DATABASE_URL: LOCAL })).toBe(LOCAL);
  });

  it("uses DEMO_PASSWORD only when it is long enough", () => {
    expect(readDemoPassword({})).toBeNull();
    expect(readDemoPassword({ DEMO_PASSWORD: "long-enough" })).toBe("long-enough");
    expect(() => readDemoPassword({ DEMO_PASSWORD: "short" })).toThrow(/8 to 72/);
  });

  it("the command itself refuses before it connects", () => {
    const run = (env: Record<string, string>) =>
      spawnSync(process.execPath, [path.resolve("scripts/demo-seed.mjs")], {
        env: { ...process.env, NEON_DATABASE_URL: "", SUPABASE_DATABASE_URL: "", MIGRATION_DATABASE_URL: "", ...env },
        encoding: "utf8",
      });
    // Nothing listens on these addresses: a connection attempt would report a connection error instead.
    const production = run({ NODE_ENV: "production", DATABASE_URL: "postgres://u:p@127.0.0.1:1/x" });
    expect(production.status).toBe(1);
    expect(production.stderr).toMatch(/REFUSED: NODE_ENV is "production"/);
    const remote = run({ NODE_ENV: "development", DATABASE_URL: "postgres://u:p@db.example.com/x" });
    expect(remote.status).toBe(1);
    expect(remote.stderr).toMatch(/REFUSED: DATABASE_URL points at "db\.example\.com"/);
  });
});

describe("demo seed: empty database check", () => {
  // What counts as data is tested against a real database in tests/integration/demo-seed.test.ts.
  it("refuses and names what was found", () => {
    expect(() => assertDatabaseEmpty([])).not.toThrow();
    expect(() => assertDatabaseEmpty(["1 in proposals", "changed values in agency_settings: agency_name"])).toThrow(/1 in proposals; changed values in agency_settings: agency_name/);
  });
});

describe("demo seed: no outside calls", () => {
  let restore: (() => void) | undefined;
  afterEach(() => restore?.());

  it("blanks the variables that switch outbound services on", () => {
    const env: Record<string, string | undefined> = { TELEGRAM_BOT_TOKEN: "x", OPENAI_API_KEY: "x", PORT: "3000" };
    blankOutboundVariables(env);
    for (const name of OUTBOUND_VARIABLES) expect(env[name]).toBe("");
    expect(env.PORT).toBe("3000");
  });

  it("blocks every connection except the allowed local ports", async () => {
    const server = net.createServer((socket) => socket.end()).listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    const port = (server.address() as net.AddressInfo).port;
    const network = restrictNetwork([]);
    restore = network.restore;

    expect(() => net.connect(port, "127.0.0.1")).toThrow(/blocked/);
    expect(() => net.connect({ host: "192.0.2.1", port: 443 })).toThrow(/blocked/);
    await expect(fetch("http://192.0.2.1/")).rejects.toThrow();
    await expect(fetch("https://api.example.com/").catch((err) => { throw err.cause ?? err; })).rejects.toThrow(/blocked/);

    network.allow(port);
    const socket = net.connect(port, "127.0.0.1");
    await new Promise((resolve, reject) => socket.once("connect", resolve).once("error", reject));
    socket.destroy();
    expect(() => net.connect({ host: "192.0.2.1", port })).toThrow(/blocked/);
    await new Promise((resolve) => server.close(resolve));
  });
});

describe("demo seed: made-up values", () => {
  it("makes GSTINs with the official checksum", () => {
    expect(gstinCheckDigit("27AAPFU0939F1Z")).toBe("V"); // the published sample number 27AAPFU0939F1ZV
    for (let i = 0; i < 60; i++) {
      expect(makePan("C", i)).toMatch(/^[A-Z]{3}C[A-Z][0-9]{4}[A-Z]$/);
      expect(makeGstin("29", makePan("C", i))).toMatch(/^29[A-Z]{5}[0-9]{4}[A-Z]1Z[0-9A-Z]$/);
    }
  });

  it("gives the same random values for the same seed, and handles year ends", () => {
    const draw = () => Array.from({ length: 5 }, ((r) => () => r.int(1, 1000))(createRandom(7)));
    expect(draw()).toEqual(draw());
    expect(monthStart("2027-01-15", -1)).toBe("2026-12-01");
  });
});
