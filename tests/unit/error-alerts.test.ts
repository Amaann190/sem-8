// Error alerts with a fake clock, fake channels, a mocked fetch and a mocked NotificationService: no database, no network.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DrizzleQueryError } from "drizzle-orm/errors";
import pg from "pg";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@workspace/db";
import {
  captureLogLine,
  flushErrorAlerts,
  installErrorAlerts,
  MAX_ALERT_LENGTH,
  MAX_FINGERPRINTS,
  resetErrorAlertsForTests,
  type AlertChannel,
  type ErrorAlert,
} from "../../artifacts/api-server/src/lib/errorAlerts";
import { cleanLogErrors, serializeError } from "../../artifacts/api-server/src/lib/logSafeError";
import { logger } from "../../artifacts/api-server/src/lib/logger";
import { buildAlertChannels, IN_APP_TIMEOUT_MS } from "../../artifacts/api-server/src/services/errorAlertChannels";
import { NotificationService } from "../../artifacts/api-server/src/services/notificationService";

const MINUTE = 60_000;
const START = Date.UTC(2026, 11, 29, 8, 30, 0); // 14:00 IST

// The same pino options as lib/logger.ts, so the lines look like the real ones.
const log = pino(
  { formatters: { log: cleanLogErrors }, serializers: { err: (e: unknown) => serializeError(e) } },
  pino.multistream([{ stream: { write: () => {} } }, { level: "error", stream: { write: captureLogLine } }]),
);

let clock: number;
let sent: ErrorAlert[];
let dir: string;

function fakeChannel(send: (alert: ErrorAlert) => Promise<unknown> = async () => {}): AlertChannel {
  return { name: "fake", send: (alert) => (sent.push(alert), send(alert)) };
}

function install(options: Partial<Parameters<typeof installErrorAlerts>[0]> = {}) {
  installErrorAlerts({ channels: [fakeChannel()], now: () => clock, statePath: null, ...options });
}

/** Sends start one step after the log call. */
async function messages(): Promise<ErrorAlert[]> {
  await flushErrorAlerts(1000);
  return sent;
}

const withCode = (code: string, message: string = code) => Object.assign(new Error(message), { code });
const failedQuery = (cause: Error) => new DrizzleQueryError('select "id" from "users" where "email" = $1', ["owner@secret.example"], cause);

beforeEach(() => {
  clock = START;
  sent = [];
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "error-alerts-"));
});
afterEach(() => {
  resetErrorAlertsForTests();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("what raises an alert", () => {
  it("nothing before install, and nothing without a channel", async () => {
    log.error("Broken");
    install({ channels: [], statePath: path.join(dir, "state.json") });
    log.error("Broken");
    expect(await messages()).toEqual([]);
    install();
    log.error("Broken");
    expect(await messages()).toHaveLength(1);
  });

  it("error and fatal lines, but not warnings and not the notification and access categories", async () => {
    install();
    log.warn("Only a warning");
    captureLogLine(JSON.stringify({ level: 40, msg: "Only a warning" }));
    log.child({ category: "notification" }).error("Notification creation failed");
    log.child({ category: "access" }).error("request failed");
    expect(await messages()).toEqual([]);
    log.child({ category: "db" }).error("Bootstrap failed");
    log.fatal("Crash");
    expect((await messages()).map((a) => a.fatal)).toEqual([false, true]);
  });

  it("a line that is not JSON is ignored without a throw", async () => {
    install();
    for (const line of ["", "not json", "null", "[]", '{"level":50,"err":7,"url":{},"msg":null}']) expect(() => captureLogLine(line)).not.toThrow();
    expect(await messages()).toHaveLength(1); // only the last one is an error line
  });

  it("the application's own logger is connected", async () => {
    install();
    logger.error({ err: new Error("private detail") }, "Alert wiring check");
    logger.warn("Not this one");
    expect((await messages()).map((a) => a.text)).toEqual([expect.stringContaining("Message: Alert wiring check")]);
  });
});

describe("limits", () => {
  it("100 equal errors give one message; the next after 60 minutes says 99 were held back", async () => {
    install();
    for (let i = 0; i < 100; i++) log.error({ err: new TypeError(`row ${i}`), method: "GET", url: `/api/tasks/${i}?q=${i}` }, "Unhandled error");
    expect(await messages()).toHaveLength(1);
    expect(sent[0].text).not.toContain("Held back");
    clock += 60 * MINUTE - 1;
    log.error({ err: new Error("other type") }, "Something else");
    expect(await messages()).toHaveLength(2);
    clock += 1;
    log.error({ err: new TypeError("again"), method: "GET", url: "/api/tasks/7" }, "Unhandled error");
    expect(await messages()).toHaveLength(3);
    expect(sent[2].text).toContain("Held back: 99 more of the same error");
  });

  it("a different route, method or code is a different error", async () => {
    install();
    const err = withCode("E1");
    log.error({ err, method: "GET", url: "/api/tasks" }, "Unhandled error");
    log.error({ err, method: "POST", url: "/api/tasks" }, "Unhandled error");
    log.error({ err, method: "GET", url: "/api/clients" }, "Unhandled error");
    log.error({ err: new Error("outer", { cause: withCode("E2") }), method: "GET", url: "/api/tasks" }, "Unhandled error");
    expect(await messages()).toHaveLength(4);
    expect(sent[3].text).toContain("code E2");
  });

  it("50 different errors stop at 10 an hour, and only fatal lines get the 2 extra", async () => {
    install();
    const word = (i: number) => String.fromCharCode(97 + (i % 26)) + String.fromCharCode(97 + Math.floor(i / 26));
    for (let i = 0; i < 50; i++) log.error(`Fault ${word(i)}`);
    expect(await messages()).toHaveLength(10);
    for (let i = 0; i < 5; i++) log.fatal(`Crash ${word(i)}`);
    expect(await messages()).toHaveLength(12);
    expect(sent.slice(10).every((a) => a.fatal)).toBe(true);
    clock += 60 * MINUTE;
    log.error(`Fault ${word(20)}`);
    expect(await messages()).toHaveLength(13);
    expect(sent[12].text).toContain("Held back: 1 more");
  });

  it("remembers at most 200 errors and forgets the oldest", async () => {
    const statePath = path.join(dir, "state.json");
    const fingerprints = Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`key${i}`, START - 1]));
    fs.writeFileSync(statePath, JSON.stringify({ fingerprints, sends: [] }));
    install({ statePath });
    log.error("One more");
    await messages();
    const keys = Object.keys(JSON.parse(fs.readFileSync(statePath, "utf8")).fingerprints);
    expect(keys).toHaveLength(MAX_FINGERPRINTS);
    expect(keys).not.toContain("key300");
    expect(keys).toContain("key499");
  });

  it("an alert that no channel wants uses none of the hourly limit", async () => {
    install({ channels: [{ ...fakeChannel(), wants: (a) => !a.databaseUnreachable }] });
    for (let i = 0; i < 20; i++) log.error({ err: failedQuery(withCode("ECONNREFUSED")) }, "Unhandled error");
    for (const name of "abcdefghij") log.error(`Fault ${name}`);
    expect(await messages()).toHaveLength(10);
  });
});

describe("a database outage", () => {
  it("gives one message for five routes, the readiness check, a scheduler and a migration, with or without a code", async () => {
    install();
    const route = (err: Error, url: string) => log.error({ err, method: "GET", url }, "Unhandled error");
    route(failedQuery(withCode("ECONNREFUSED")), "/api/tasks");
    route(failedQuery(withCode("57P01", "terminating connection due to administrator command")), "/api/clients");
    route(failedQuery(new Error("Connection terminated unexpectedly")), "/api/invoices");
    route(failedQuery(new Error("timeout exceeded when trying to connect")), "/api/leads");
    route(withCode("08006", "connection failure"), "/api/meetings");
    log.error({ err: new Error("database check timed out") }, "Readiness check failed");
    log.error({ err: withCode("ECONNREFUSED") }, "Readiness check failed");
    log.error({ err: failedQuery(withCode("ETIMEDOUT")) }, "[DailyOpsScheduler] Tick error");
    log.error({ err: withCode("ENOTFOUND") }, "FATAL: database migration failed; refusing to start.");
    log.error({ err: new Error("timeout expired") }, "FATAL: database migration failed; refusing to start.");
    expect(await messages()).toHaveLength(1);
    expect(sent[0]).toMatchObject({ databaseUnreachable: true, title: "Agency OS: the database cannot be reached" });
  });

  it("gives the same one message when db.transaction() cannot connect", async () => {
    install();
    log.error({ err: failedQuery(withCode("ECONNREFUSED")) }, "Unhandled error");
    // A real pool on a port where nothing listens: its error has no "Failed query", as in db.transaction().
    const pool = new pg.Pool({ host: "127.0.0.1", port: 1 });
    const refused = await pool.connect().then(() => undefined, (err: Error) => err);
    await pool.end();
    expect(refused).toMatchObject({ code: "ECONNREFUSED" });
    log.error({ err: refused, method: "POST", url: "/api/invoices" }, "Unhandled error");
    for (const frame of ["/app/node_modules/pg-pool/index.js", "C:\\app\\node_modules\\pg\\lib\\client.js"]) {
      const err = withCode("ECONNREFUSED");
      err.stack = `Error: ECONNREFUSED\n    at ${frame}:45:11`;
      log.error({ err, method: "POST", url: "/api/tasks" }, "Unhandled error");
    }
    expect(await messages()).toHaveLength(1);
  });

  it.each(["EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH"])("counts %s as an outage, but only when the database raised it", async (code) => {
    install();
    const err = withCode(code);
    err.stack = `Error: ${code}\n    at /app/node_modules/pg-pool/index.js:45:11`;
    log.error({ err, method: "POST", url: "/api/tasks" }, "Unhandled error");
    log.error({ err: failedQuery(withCode(code)), method: "GET", url: "/api/clients" }, "Unhandled error");
    log.error({ err: withCode(code) }, "Readiness check failed");
    log.error({ err: new TypeError("fetch failed", { cause: withCode(code) }) }, "Could not send the message");
    expect((await messages()).map((a) => a.databaseUnreachable)).toEqual([true, false]);
  });

  it("is not claimed for a refused call to another service, nor for an ordinary failed query", async () => {
    install();
    log.error({ err: new TypeError("fetch failed", { cause: withCode("ECONNREFUSED") }) }, "Could not send the message");
    log.error({ err: failedQuery(withCode("42P01", 'relation "x" does not exist')) }, "Unhandled error");
    expect((await messages()).map((a) => a.databaseUnreachable)).toEqual([false, false]);
  });
});

describe("a channel that fails", () => {
  it("never reaches the code that logged, does not stop the other channel, and a hanging one cannot hold the exit", async () => {
    const good = vi.fn(async () => {});
    install({
      channels: [
        fakeChannel(() => { throw new Error("throws"); }),
        fakeChannel(() => Promise.reject(new Error("rejects"))),
        fakeChannel(() => new Promise(() => {})),
        { name: "good", send: good },
      ],
    });
    vi.useFakeTimers();
    expect(() => log.error("Broken")).not.toThrow();
    let done = false;
    const flushed = flushErrorAlerts(3000).then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(2999);
    expect(good).toHaveBeenCalledOnce();
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);
    await flushed;
  });

  it("causes no unhandled rejection, which would stop the server, when nothing waits for the send", async () => {
    const before = process.listeners("unhandledRejection");
    const unhandled = vi.fn();
    process.removeAllListeners("unhandledRejection");
    process.on("unhandledRejection", unhandled);
    try {
      install({ channels: [fakeChannel(() => Promise.reject(new Error("rejects")))] });
      log.error("Broken");
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(sent).toHaveLength(1);
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.removeAllListeners("unhandledRejection");
      for (const listener of before) process.on("unhandledRejection", listener);
    }
  });

  it("the flush waits for a slow send, then ends at once and leaves no timer", async () => {
    vi.useFakeTimers();
    let finish = () => {};
    install({ channels: [fakeChannel(() => new Promise<void>((resolve) => { finish = resolve; }))] });
    log.error("Broken");
    let done = false;
    void flushErrorAlerts(3000).then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(500);
    expect(done).toBe(false);
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    await flushErrorAlerts(3000); // nothing on its way: no wait
  });

  it("the flush timer keeps Node running", async () => {
    install({ channels: [fakeChannel(() => new Promise(() => {}))] });
    const timers = vi.spyOn(globalThis, "setTimeout");
    log.error("Broken");
    const flushed = flushErrorAlerts(20);
    expect((timers.mock.results[0].value as NodeJS.Timeout).hasRef()).toBe(true);
    await flushed;
  });
});

describe("the state file", () => {
  it("in LOG_DIRECTORY keeps a restarted server from repeating a message, and holds no readable text", async () => {
    vi.stubEnv("LOG_DIRECTORY", path.join(dir, "new", "logs"));
    const file = path.join(dir, "new", "logs", "alertstate.json");
    const restart = () => {
      resetErrorAlertsForTests();
      install({ statePath: undefined });
    };
    restart();
    log.fatal("Crash");
    await messages();
    expect(fs.readFileSync(file, "utf8")).not.toContain("Crash");
    clock += 5 * MINUTE;
    restart();
    log.fatal("Crash");
    expect(await messages()).toHaveLength(1);
    clock += 55 * MINUTE;
    restart();
    log.fatal("Crash");
    expect(await messages()).toHaveLength(2);
  });

  it("also carries the hourly limit over a restart", async () => {
    const statePath = path.join(dir, "state.json");
    install({ statePath });
    for (const name of "abcdefghij") log.error(`Fault ${name}`);
    await messages();
    resetErrorAlertsForTests();
    install({ statePath });
    log.error("Fault k");
    expect(await messages()).toHaveLength(10);
  });

  it.each([
    ["damaged JSON", "{ not json"],
    ["null", "null"],
    ["wrong types", '{"fingerprints":{"a":"x"},"sends":[null,"y"]}'],
    ["times in the future", JSON.stringify({ sends: Array(20).fill(START + 1e12) })],
  ])("%s is ignored", async (_name, content) => {
    const statePath = path.join(dir, "state.json");
    fs.writeFileSync(statePath, content);
    install({ statePath });
    log.error("Broken");
    expect(await messages()).toHaveLength(1);
  });

  it("a folder that cannot be used does not stop the alert, and without LOG_DIRECTORY nothing is written", async () => {
    const blocked = path.join(dir, "file");
    fs.writeFileSync(blocked, "");
    install({ statePath: path.join(blocked, "state.json") });
    log.error("Broken");
    expect(await messages()).toHaveLength(1);

    vi.stubEnv("LOG_DIRECTORY", "");
    const write = vi.spyOn(fs, "writeFileSync");
    install({ statePath: undefined });
    log.error("Broken again");
    expect(await messages()).toHaveLength(2);
    expect(write).not.toHaveBeenCalled();
  });
});

describe("the text", () => {
  const TOKEN = "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6";

  it("names the place, time, version and error, and points to the log", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("RENDER_GIT_COMMIT", "0123456789abcdef");
    install();
    const err = withCode("E_DISK", "private detail");
    err.stack = "Error: private detail\n    at read (node:fs:1:1)\n    at lib (/app/node_modules/x/index.js:2:2)\n    at saveTask (/app/src/routes/tasks.ts:10:5)";
    log.error({ err, method: "PATCH", url: "/api/v1/tasks/42?note=hello", userId: "user-secret" }, "Unhandled error");
    expect((await messages())[0].text).toBe(
      [
        "Agency OS: the server reported an error",
        "Environment: production, version 0123456",
        "Time: 29 Dec 2026, 14:00:00 IST",
        "Level: error",
        "Message: Unhandled error",
        "Error: Error, code E_DISK",
        "Request: PATCH /api/v1/tasks/:id",
        "Place: at saveTask (/app/src/routes/tasks.ts:10:5)",
        "Details are in the server log.",
      ].join("\n"),
    );
  });

  it("holds no token, query, error message, SQL, value or user id", async () => {
    install();
    const badInput = withCode("22P02", 'invalid input syntax for type integer: "9876543210"');
    log.error({ err: failedQuery(withCode("23502", "null value in ABCDE1234F")), userId: "user-secret", method: "GET", url: `/api/public/portal/${TOKEN}?email=owner@secret.example` });
    log.error({ err: badInput });
    log.error(new Error("salary of Asha is 90000"));
    log.error({ err: badInput }, `Import failed: ${badInput.message}`);
    log.error({ err: new Error("x"), url: `/share/proposal/${TOKEN}` }, `Could not open /share/x?token=abc and ${TOKEN}`);
    const all = (await messages()).map((a) => a.title + a.text).join("\n");
    expect(sent).toHaveLength(4); // the two bad-input lines have the same safe text
    expect(all).not.toMatch(/a1b2c3|token=|secret|9876543210|ABCDE1234F|select "id"|Failed query|salary|Asha|user-secret|email/);
    expect(sent[0].text).toContain("Message: Server error");
    expect(sent[0].text).toContain("Request: GET /api/public/portal/:id");
  });

  it.each([
    "at saveTask (/app/src/routes/tasks.ts:10:5)",
    "at async Object.<anonymous> (C:\\My App\\src\\a.ts:1:2)",
    "at new Store (file:///app/dist/index.mjs:3:4)",
    "at Store.#load [as load] (file:///C:/app/src/store.ts:5:6)",
    "at /app/src/index.ts:7:8",
  ])("the place is a source file, never a line of the error's own message: %s", async (frame) => {
    install();
    const err = new Error("Patient Asha\n   at 10:30:45\n   at Asha Clinic (room 4:10:30)");
    err.stack = `Error: ${err.message}\n    ${frame}`;
    log.error({ err }, "Frame check");
    const { text } = (await messages())[0];
    expect(text).toContain(`Place: ${frame}\n`);
    expect(text).not.toMatch(/10:30|Asha/);
  });

  it("a very long log text does not hold up the server, and a long copied error message stays out", async () => {
    install();
    const started = performance.now();
    log.error("?".repeat(60_000));
    expect(performance.now() - started).toBeLessThan(1000);
    const err = new Error("salary of Asha ".repeat(300));
    log.error({ err }, `Import failed: ${err.message}`);
    expect(await messages()).toHaveLength(2);
    expect(sent[1].text).toContain("Message: Server error");
    expect(sent[1].text).not.toContain("Asha");
  });

  it("stays short, also with a very long message, address and stack line", async () => {
    install();
    const err = new Error("x");
    err.stack = `Error: x\n    at ${"f".repeat(3000)} (/app/a.ts:1:1)`;
    log.error({ err, method: "GET", url: "/word".repeat(1000) }, "long words ".repeat(500));
    const { text } = (await messages())[0];
    expect(text.length).toBeLessThanOrEqual(MAX_ALERT_LENGTH);
    expect(text).toContain("Details are in the server log.");
    expect(text.split("\n").find((l) => l.startsWith("Message: "))!.length).toBeLessThanOrEqual(209);
  });
});

describe("buildAlertChannels", () => {
  const TELEGRAM = { TELEGRAM_BOT_TOKEN: "fake-token", ERROR_ALERT_TELEGRAM_CHAT_ID: "10000001" };
  const names = (env: Record<string, string>) => buildAlertChannels(env).map((c) => c.name);
  const alert: ErrorAlert = { title: "A title", text: "A text", fatal: false, databaseUnreachable: false };

  function mockAdmins(rows: () => Promise<Array<{ id: string }>>) {
    const where = vi.fn(rows);
    vi.spyOn(db, "select").mockReturnValue({ from: () => ({ where }) } as any);
    return where;
  }

  it("has none in development and test unless switched on, and none when switched off", () => {
    expect(names({ NODE_ENV: "development", ...TELEGRAM })).toEqual([]);
    expect(names({ NODE_ENV: "test", ...TELEGRAM })).toEqual([]);
    expect(names({ NODE_ENV: "production", ERROR_ALERTS: "off", ...TELEGRAM })).toEqual([]);
    expect(names({ NODE_ENV: "development", ERROR_ALERTS: "on" })).toEqual(["in-app"]);
    expect(names({ NODE_ENV: "production" })).toEqual(["in-app"]);
    expect(names({})).toEqual(["in-app"]); // an unset NODE_ENV counts as production
  });

  it("uses Telegram only with both variables, and warns about a bad chat id without showing it", () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    expect(names({ TELEGRAM_BOT_TOKEN: "fake-token" })).toEqual(["in-app"]);
    expect(names({ ERROR_ALERT_TELEGRAM_CHAT_ID: "10000001" })).toEqual(["in-app"]);
    expect(names(TELEGRAM)).toEqual(["in-app", "telegram"]);
    expect(warn).not.toHaveBeenCalled();
    expect(names({ ...TELEGRAM, ERROR_ALERT_TELEGRAM_CHAT_ID: "@bad-one, @bad-two" })).toEqual(["in-app"]);
    expect(warn).toHaveBeenCalledOnce();
    expect(JSON.stringify(warn.mock.calls)).not.toContain("bad-");
  });

  it("sends the text to every good chat id once; a failure is a warning without the bot token", async () => {
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "fake-token");
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const error = vi.spyOn(logger, "error");
    const fetchMock = vi.fn(async (_url: string, init: any) => {
      if (JSON.parse(init.body).chat_id === "-10000002") throw new Error("bad address /botfake-token/sendMessage");
      return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }));
    });
    vi.stubGlobal("fetch", fetchMock);
    const channels = buildAlertChannels({ ...TELEGRAM, ERROR_ALERT_TELEGRAM_CHAT_ID: "10000001, -10000002,10000001" });
    await channels.find((c) => c.name === "telegram")!.send(alert);
    expect(fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body))).toMatchObject([
      { chat_id: "10000001", text: "A text" },
      { chat_id: "-10000002", text: "A text" },
    ]);
    expect(warn).toHaveBeenCalledOnce();
    expect(JSON.stringify(warn.mock.calls)).not.toContain("fake-token");
    expect(error).not.toHaveBeenCalled();
  });

  it("notifies the active Super Admins in the app, but not about an unreachable database", async () => {
    const where = mockAdmins(async () => [{ id: "admin-1" }, { id: "admin-2" }]);
    const create = vi.spyOn(NotificationService, "createNotificationsForUsers").mockResolvedValue([]);
    const [inApp] = buildAlertChannels({});
    await inApp.send(alert);
    expect(create).toHaveBeenCalledExactlyOnceWith(["admin-1", "admin-2"], { title: "A title", message: "A text", type: "SYSTEM", priority: "URGENT" });
    const { sql, params } = (db as any).dialect.sqlToQuery((where.mock.calls as any)[0][0]);
    expect(sql).toBe('("users"."system_role" = $1 and "users"."is_active" = $2 and "users"."deleted_at" is null)');
    expect(params).toEqual(["SUPER_ADMIN", true]);
    expect(inApp.wants!({ fatal: true, databaseUnreachable: true })).toBe(false);
    expect(inApp.wants!({ fatal: false, databaseUnreachable: false })).toBe(true);
  });

  it("gives up on a hanging or failing database after 3 seconds, with a warning", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const error = vi.spyOn(logger, "error");
    const [inApp] = buildAlertChannels({});
    mockAdmins(() => Promise.reject(new Error("no connection")));
    await inApp.send(alert);
    expect(warn).toHaveBeenCalledTimes(1);

    vi.useFakeTimers();
    mockAdmins(() => new Promise(() => {}));
    let done = false;
    void inApp.send(alert).then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(IN_APP_TIMEOUT_MS - 1);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(error).not.toHaveBeenCalled();
  });
});

describe("index.ts", () => {
  it("installs the alerts, and waits for them before every exit with code 1", () => {
    const source = fs.readFileSync(path.resolve(__dirname, "../../artifacts/api-server/src/index.ts"), "utf8");
    expect(source).toContain("installErrorAlerts({ channels: buildAlertChannels(process.env) });");
    const exits = source.match(/process\.exit\(1\)/g) ?? [];
    const awaited = source.match(/await flushErrorAlerts\(ALERT_FLUSH_MS\);\s+process\.exit\(1\)/g) ?? [];
    // The "error" listener of the server is not async, so it chains the exit instead of awaiting.
    const chained = source.match(/flushErrorAlerts\(ALERT_FLUSH_MS\)\.finally\(\(\) => process\.exit\(1\)\)/g) ?? [];
    expect(exits).toHaveLength(5);
    expect(awaited).toHaveLength(4);
    expect(chained).toHaveLength(1);
  });
});
