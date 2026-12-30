// POST /client-errors: records a crash of the web app, for anybody, without letting a client's private link into the log.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import { logger } from "../../artifacts/api-server/src/lib/logger";
import { errorHandler, errorShape } from "../../artifacts/api-server/src/middleware/errorHandler";

const UUID = "3f2b8c1e-5a4d-4e6f-9b7a-0c1d2e3f4a5b";
const PORTAL_TOKEN = "0123456789abcdef0123456789abcdef01234567";
// Made like a proposal token; one in a few hundred of those has no digit.
const LETTER_TOKEN = "AbcdefGhijklMnopqrStuvwxyzAbcdef";

const ROUTER = "../../artifacts/api-server/src/routes/clientErrors";
let copies = 0;

/** The router on its own, mounted the way the real app mounts its routes. Each call loads a new copy, with fresh limits. */
async function buildApp() {
  const { default: router } = (await import(`${ROUTER}?copy=${++copies}`)) as { default: express.Router };
  const warn = vi.mocked(logger.warn);
  const error = vi.mocked(logger.error);
  warn.mockClear();
  const app = express();
  app.set("trust proxy", 1);
  app.use(express.json({ limit: "2mb" }), errorShape);
  app.use("/api/v1", router);
  app.use("/api", router);
  app.use(errorHandler);
  const send = (body: unknown, { ip = "203.0.113.1", route = "/api/client-errors" } = {}) =>
    request(app).post(route).set("X-Forwarded-For", ip).send(body as object);
  const entries = (message = "Browser error reported") =>
    warn.mock.calls.filter((call) => (call as unknown[])[1] === message).map((call) => call[0] as any);
  return { app, send, entries, error };
}

describe("browser error reports", () => {
  let server: Awaited<ReturnType<typeof buildApp>>;

  beforeEach(async () => {
    vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    vi.spyOn(logger, "error").mockImplementation(() => undefined);
    server = await buildApp();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it.each(["/api/client-errors", "/api/v1/client-errors"])("%s answers 204 without a login and logs the report as a warning", async (route) => {
    vi.stubEnv("RENDER_GIT_COMMIT", "abcdef1234567890");
    const res = await server.send(
      {
        errorId: "ERR-AB12CD",
        name: "TypeError",
        message: "x is not a function",
        stack: "TypeError: x is not a function\n    at Page (https://agency.example/assets/index.js:10:5)",
        componentStack: "\n    at Page\n    at App",
        path: `/clients/${UUID}`,
        userId: "someone-else",
      },
      { route },
    );
    expect(res.status, res.text).toBe(204);
    expect(res.text).toBe("");
    expect(server.entries()).toEqual([
      {
        clientError: {
          errorId: "ERR-AB12CD",
          name: "TypeError",
          message: "x is not a function",
          stack: "TypeError: x is not a function\n    at Page (https://agency.example/assets/index.js:10:5)",
          componentStack: "\n    at Page\n    at App",
          path: "/clients/:id",
        },
        release: "abcdef1",
      },
    ]);
    // An error line would send an alert, and anybody can call this route.
    expect(server.error).not.toHaveBeenCalled();
  });

  it.each([PORTAL_TOKEN, UUID, LETTER_TOKEN])("keeps the token %s of a client's page out of the log", async (token) => {
    const address = `https://agency.example/portal/${token}`;
    const res = await server.send({
      errorId: "ERR-1",
      name: `Error ${address}`,
      message: `Failed to load ${address}?tab=files and /share/proposal/${token}`,
      stack: `Error\n    at load (${address}:3:7)\n    at load (https://agency.example/assets/a.js?t=${token}:10:5)`,
      componentStack: `\n    at Portal (${address})`,
      path: `/portal/${token}`,
    });
    expect(res.status).toBe(204);
    const [{ clientError }] = server.entries();
    expect(JSON.stringify(clientError)).not.toContain(token);
    expect(clientError.path).toBe("/portal/:id");
    expect(clientError.message).toBe("Failed to load https://agency.example/portal/[removed] and /share/proposal/[removed]");
    expect(clientError.stack).toBe("Error\n    at load (https://agency.example/portal/[removed]:3:7)\n    at load (https://agency.example/assets/a.js:10:5)");
  });

  it("removes query strings, also with short values", async () => {
    await server.send({ errorId: "ERR-1", message: "GET '/api/clients?search=Asha(x)&page=2' failed, see https://a.example/b#key=abc.", stack: "load@https://a.example/x.js?v=9:1:2" });
    const [{ clientError }] = server.entries();
    expect(clientError.message).toBe("GET '/api/clients' failed, see https://a.example/b.");
    expect(clientError.stack).toBe("load@https://a.example/x.js:1:2");
  });

  // encodeURIComponent leaves an apostrophe as it is.
  it.each([
    ["GET /api/clients?search=O'Brien&phone=9876543210 failed", "GET /api/clients failed"],
    ["GET '/api/clients?search=James'&phone=9876543210' failed", "GET '/api/clients' failed"],
    ["GET /api/clients?search=James'%20Shop''&phone=9876543210 failed", "GET /api/clients failed"],
    ["GET `/x?q=a`b&key=zz`, then '/y?q=1'.", "GET `/x`, then '/y'."],
    ["GET /api/clients?search=J'.K&phone=9876543210 failed", "GET /api/clients failed"],
    ["GET /api/clients?search=(J')&phone=9876543210 failed", "GET /api/clients failed"],
    ["GET /api/clients?a=J'!K&b=J'~K&c=J'*K&d=J'/K&phone=9876543210 failed", "GET /api/clients failed"],
    ["load ('/api/clients?search=J'.K&phone=9876543210'), then stop", "load ('/api/clients'), then stop"],
  ])("removes the whole query when a value holds a quote: %s", async (message, logged) => {
    await server.send({ errorId: "ERR-1", message });
    expect(server.entries()[0].clientError.message).toBe(logged);
  });

  it("keeps long ordinary words", async () => {
    await server.send({ errorId: "ERR-1", message: "at AttendanceCorrectionRequestDialog" });
    expect(server.entries()[0].clientError.message).toBe("at AttendanceCorrectionRequestDialog");
  });

  it("cuts long texts, and leaves no part of a token that the cut goes through", async () => {
    const long = "word ".repeat(2000);
    await server.send({ errorId: "ERR-1", name: long, message: long, stack: long, componentStack: long, path: "/a".repeat(1000) });
    await server.send({ errorId: "ERR-2", message: `${"x ".repeat(245)}${PORTAL_TOKEN}` });
    const [first, second] = server.entries().map((entry) => entry.clientError);
    expect([first.name, first.message, first.stack, first.componentStack, first.path].map((t) => t.length)).toEqual([100, 500, 4000, 4000, 300]);
    expect(second.message).toBe(`${"x ".repeat(245)}[removed]`);
  });

  it("answers quickly for a text built to be slow", async () => {
    const start = performance.now();
    expect((await server.send({ errorId: "ERR-1", stack: "/".repeat(900_000), message: "/portal".repeat(90_000) })).status).toBe(204);
    expect(performance.now() - start).toBeLessThan(5000);
  });

  it("ignores optional fields of the wrong type", async () => {
    const res = await server.send({ errorId: "ERR-1", name: 5, message: { a: 1 }, stack: ["x"], componentStack: null, path: true });
    expect(res.status).toBe(204);
    expect(JSON.parse(JSON.stringify(server.entries()[0].clientError))).toEqual({ errorId: "ERR-1" });
  });

  it.each([
    ["an id in small letters", { errorId: "ERR-abc" }],
    ["a long id", { errorId: "ERR-ABCDEFGHIJKLM" }],
    ["an id with a second line", { errorId: "ERR-ABC\nfake log line" }],
  ])("answers 400 in the standard shape for %s", async (_what, body) => {
    const res = await server.send(body);
    expect(res.status).toBe(400);
    expect(res.body.error).toEqual({ code: "INVALID_VALUE", message: "errorId must look like ERR-ABC123", field: "errorId" });
    expect(server.entries()).toHaveLength(0);
  });

  // The body check answers these. Its details give the place and the type, never what was sent.
  it.each([
    ["no id", {}, "errorId", "expected string, received undefined"],
    ["an id that is not text", { errorId: ["ERR-ABC"] }, "errorId", "expected string, received array"],
    ["a list as body", [{ errorId: "ERR-ABC" }], undefined, "expected object, received array"],
    ["no body", undefined, "errorId", "expected string, received undefined"],
  ])("answers 400 in the standard shape for %s", async (_what, body, field, reason) => {
    const res = await server.send(body);
    expect(res.status).toBe(400);
    expect(res.body.error).toEqual({
      code: "VALIDATION_ERROR",
      message: "errorId must look like ERR-ABC123",
      ...(field ? { field } : {}),
      details: [{ in: "body", path: field ?? "", message: `Invalid input: ${reason}`, code: "invalid_type" }],
    });
    expect(server.entries()).toHaveLength(0);
  });

  it("answers 429 to one address over its limit, and still serves another address", async () => {
    vi.stubEnv("CLIENT_ERROR_RATE_LIMIT_MAX", "3");
    server = await buildApp();
    for (let i = 0; i < 3; i++) expect((await server.send({ errorId: "ERR-1" })).status).toBe(204);
    const res = await server.send({ errorId: "ERR-1" });
    expect(res.status).toBe(429);
    expect(res.body.error).toEqual({ code: "RATE_LIMITED", message: "Too many error reports, please try again later." });
    expect(res.headers["ratelimit-limit"]).toBe("3");
    expect(server.entries()).toHaveLength(3);
    expect((await server.send({ errorId: "ERR-1" }, { ip: "203.0.113.2" })).status).toBe(204);
  });

  it("allows 20 reports for each address when nothing is set", async () => {
    vi.stubEnv("CLIENT_ERROR_RATE_LIMIT_MAX", "");
    server = await buildApp();
    expect((await server.send({ errorId: "ERR-1" })).headers["ratelimit-limit"]).toBe("20");
  });

  it("logs at most 200 reports an hour from everybody, says so once, and starts again after the hour", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    let n = 0;
    const next = () => server.send({ errorId: "ERR-1" }, { ip: `198.51.100.${Math.floor(n++ / 10)}` });
    for (let i = 0; i < 205; i++) expect((await next()).status).toBe(204);
    const limitWarning = "Browser error reports: hourly limit reached, more are not logged";
    expect(server.entries()).toHaveLength(200);
    expect(server.entries(limitWarning)).toHaveLength(1);

    vi.setSystemTime(Date.now() + 60 * 60 * 1000);
    expect((await next()).status).toBe(204);
    expect(server.entries()).toHaveLength(201);
    expect(server.entries(limitWarning)).toHaveLength(1);
  });

  // The real app, with every router in its real order.
  it.each(["/api/client-errors", "/api/v1/client-errors"])("the real app takes a report on %s without a login", async (route) => {
    const { default: app } = await import("../../artifacts/api-server/src/app");
    const res = await request(app).post(route).send({ errorId: "ERR-REAL1", path: `/portal/${PORTAL_TOKEN}` });
    expect(res.status, res.text).toBe(204);
    expect(server.entries().map((entry) => entry.clientError)).toMatchObject([{ errorId: "ERR-REAL1", path: "/portal/:id" }]);
  });

  it.each(["/api/clients", "/api/v1/clients"])("the real app still asks for a login on %s", async (route) => {
    const { default: app } = await import("../../artifacts/api-server/src/app");
    expect((await request(app).get(route)).status).toBe(401);
  });
});
