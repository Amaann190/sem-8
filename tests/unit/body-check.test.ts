// The recorder of request bodies and the checker that compares them with the generated schemas:
// scripts/body-record.mjs and scripts/body-check.mjs. No database: the recorder is tried on a small server of its own.
// Run: npx vitest run --config vitest.unit.config.ts tests/unit/body-check.test.ts
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { z } from "zod";
import { buildReport, checkBody, checkOperation, formatReport, loadOperations, loadSchemas, matchOperation, specAddress, unlistedKeys } from "../../scripts/body-check.mjs";
import { collectRoutes } from "../helpers/route-walker";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const RECORDER = path.join(ROOT, "scripts/body-record.mjs");
const CHECKER = path.join(ROOT, "scripts/body-check.mjs");

let folder: string;
beforeAll(() => void (folder = mkdtempSync(path.join(tmpdir(), "body-check-"))));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

/** Runs node with its own recording settings, also when this test run is being recorded itself. */
function runNode(args: string[], env: Record<string, string> = {}): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(process.execPath, args, { cwd: ROOT, env: { ...process.env, NODE_OPTIONS: "", BODY_RECORD_FILE: "", ...env } }, (error, stdout, stderr) => {
      resolve({ code: error ? Number(error.code ?? 1) : 0, stdout, stderr });
    });
  });
}

// ───────── a small API: its spec, its schemas and a recording ─────────

const jsonBody = "requestBody: { content: { application/json: {} } }";
const operations = loadOperations(`
paths:
  /tasks:
    get: { operationId: listTasks }
    post: { operationId: createTask, ${jsonBody} }
  /tasks/{id}:
    patch: { operationId: updateTask, ${jsonBody} }
  /tasks/bulk:
    patch: { operationId: updateTasks, ${jsonBody} }
  /content-posts/{id}/approve:
    post: { operationId: approvePost, ${jsonBody} }
  /auth/change-password:
    post: { operationId: changePassword, ${jsonBody} }
  /attendance/check-in:
    post: { operationId: checkIn }
  /uploads:
    post: { operationId: uploadFile, requestBody: { content: { multipart/form-data: {} } } }
`);
const schemas = {
  CreateTaskBody: z.object({ title: z.string(), hours: z.number().nullish(), rows: z.array(z.object({ name: z.string() })).optional() }),
  UpdateTaskBody: z.object({ title: z.string().optional() }),
  UpdateTasksBody: z.object({ ids: z.array(z.string()) }),
  ApprovePostBody: z.object({ version: z.number().optional() }),
  ChangePasswordBody: z.object({ newPassword: z.string() }),
};

type Sent = { m?: string; u: string; b?: unknown; s?: number; c?: string; x?: string; f?: string };
const line = ({ m = "POST", s = 200, f = "a.test.ts", ...rest }: Sent) => JSON.stringify({ m, s, f, ...rest });
const reportOf = (...sent: Sent[]) => buildReport(sent.map(line), operations, schemas);

describe("the report", () => {
  it("(a) lists what the server accepted and the schema refuses, once per operation", () => {
    const report = reportOf(
      { u: "/api/tasks", s: 201, b: { title: "SECRET-VALUE", hours: "12", rows: [{ name: 1 }, { name: null }] } },
      { u: "/api/tasks", s: 201, b: { hours: "12" }, f: "demo-seed.mjs" },
      { u: "/api/tasks", s: 201, b: { title: "fine", hours: null } },
    );
    expect(report.a).toEqual([{
      operationId: "createTask", method: "POST", path: "/tasks", schemaName: "CreateTaskBody", count: 2, statuses: { 201: 2 },
      from: { "a.test.ts": 1, "demo-seed.mjs": 1 },
      issues: {
        "hours: invalid_type, expected number, got string": 2,
        "rows[].name: invalid_type, expected string, got number": 1,
        "rows[].name: invalid_type, expected string, got null": 1,
        "title: invalid_type, expected string, got nothing": 1,
      },
    }]);
    expect([report.b, report.c, report.d, report.f]).toEqual([[], [], [], []]);
    expect(report.totals).toMatchObject({ requests: 3, checked: 3, operationsRecorded: 1, operationsWithJsonBody: 5 });
  });

  it("(b) and (c) keep requests that were refused already apart from (a)", () => {
    const report = reportOf(
      { u: "/api/tasks", s: 403, b: {} },
      { u: "/api/tasks", s: 409, b: {} },
      { u: "/api/tasks", s: 500 },
      { u: "/api/tasks", s: 400, c: "BAD_REQUEST", b: { title: 1 } },
      { u: "/api/tasks", s: 404, b: { title: "the schema accepts this one" } },
    );
    expect(report.a).toEqual([]);
    expect(report.b).toMatchObject([{ operationId: "createTask", count: 3, statuses: { 403: 1, 409: 1, 500: 1 } }]);
    expect(report.c).toMatchObject([{ operationId: "createTask", count: 1, statuses: { 400: 1 } }]);
    expect(report.f).toEqual([]);
  });

  it("(d) lists keys the schema does not know, nested ones too, only for accepted requests", () => {
    const report = reportOf(
      { u: "/api/tasks", s: 201, b: { title: "x", extra: 1, rows: [{ name: "x", id: "1" }, { name: "y", id: "2" }] } },
      { u: "/api/tasks", s: 201, b: { title: "x", extra: 2 } },
      { u: "/api/tasks", s: 403, b: { title: "x", refused: 1 } },
    );
    expect(report.d).toMatchObject([{ operationId: "createTask", count: 2, keys: { extra: 2, "rows[].id": 1 } }]);
  });

  it("(e) lists operations with a JSON body that were never called, and apart from them those that were never accepted", () => {
    const report = reportOf({ u: "/api/tasks", s: 201, b: { title: "x" } }, { m: "PATCH", u: "/api/tasks/7", s: 404, b: {} });
    expect(report.e.map((row: { operationId: string }) => row.operationId)).toEqual(["changePassword", "approvePost", "updateTasks"]);
    expect(report.neverAccepted).toMatchObject([{ operationId: "updateTask", statuses: { 404: 1 } }]);
  });

  it("(f) lists answers with the code VALIDATION_ERROR, and says when the schema was not the reason", () => {
    const report = reportOf(
      { u: "/api/tasks", s: 400, c: "VALIDATION_ERROR", b: { title: 1 } },
      { u: "/api/content/7/approve", s: 400, c: "VALIDATION_ERROR", b: { version: 1.5 } },
    );
    expect(report.f.map((row: { operationId: string; issues: object }) => [row.operationId, Object.keys(row.issues)])).toEqual([
      ["approvePost", ["the schema accepts this body; a check in the handler refused it"]],
      ["createTask", ["title: invalid_type, expected string, got number"]],
    ]);
    expect(report.c).toMatchObject([{ operationId: "createTask" }]);
  });

  it("counts or lists everything it could not check", () => {
    const report = buildReport([
      line({ u: "/api/nowhere/3f2b8c1e-5d47-4a90-9b6e-0c1d2e3f4a5b?token=abc", s: 404, b: {} }),
      line({ u: "/api/tasks", x: "Converting circular structure to JSON" }),
      line({ u: "/api/attendance/check-in", b: { location: "x" } }),
      line({ u: "/api/attendance/check-in" }),
      line({ u: "/api/uploads", b: { note: "x" } }),
      '{"m":"POST","u":"/api/ta',
      "",
    ], operations, schemas);
    expect(report.totals).toMatchObject({ requests: 5, checked: 0, withoutJsonBody: 3, brokenLines: 1 });
    expect(report.unmatched).toMatchObject([{ method: "POST", path: "/nowhere/:id", count: 1 }]);
    expect(report.unreadable).toMatchObject([{ operationId: "createTask", reason: "Converting circular structure to JSON" }]);
    expect(report.undeclared).toMatchObject([{ operationId: "checkIn", count: 1, keys: { location: 1 } }]);
  });

  it("prints every group, and no value that was sent", () => {
    const text = formatReport(reportOf(
      { u: "/api/tasks", s: 201, b: { title: "SECRET-VALUE", hours: "SECRET-VALUE", extra: "SECRET-VALUE" } },
      { u: "/api/nowhere", s: 404, b: { x: "SECRET-VALUE" } },
    ));
    for (const group of ["(a) ", "(b) ", "(c) ", "(d) ", "(e) ", "(f) "]) expect(text).toContain(`\n${group}`);
    expect(text).toContain("POST /tasks  createTask  [201 x1]");
    expect(text).toContain("hours: invalid_type, expected number, got string  x1");
    expect(text).toContain("from a.test.ts x1");
    expect(text).toContain("POST /nowhere  [404 x1]");
    expect(text).not.toContain("SECRET-VALUE");
  });

  it("stops when the generated code lacks the schema of an operation", () => {
    expect(() => buildReport([line({ u: "/api/tasks", b: {} })], operations, {})).toThrow(/CreateTaskBody is not in the generated code.*npm run codegen/);
  });
});

describe("one body against one schema", () => {
  it("treats a missing body as {}, as the validator does", () => {
    expect(checkBody(schemas.UpdateTaskBody, undefined)).toEqual({ ok: true, issues: [], unlisted: [] });
    expect(checkBody(schemas.ChangePasswordBody, undefined).issues).toEqual([{ path: "newPassword", code: "invalid_type", expected: "string", got: "nothing" }]);
    expect(checkBody(schemas.UpdateTaskBody, []).issues).toEqual([{ path: "(body)", code: "invalid_type", expected: "object", got: "array" }]);
  });

  it("names the types a union and an enum expect", () => {
    const schema = z.object({ flag: z.union([z.string(), z.boolean(), z.null()]).optional(), decision: z.enum(["APPROVED", "REJECTED"]) });
    expect(checkBody(schema, { flag: 3, decision: "maybe" }).issues).toEqual([
      { path: "flag", code: "invalid_union", expected: "string or boolean or null", got: "number" },
      { path: "decision", code: "invalid_value", expected: "APPROVED or REJECTED", got: "string" },
    ]);
  });

  it("knows a key when any branch lists it, and leaves free-form values alone", () => {
    const schema = z.object({
      both: z.object({ a: z.object({ x: z.string() }) }).and(z.object({ b: z.string() })).nullish(),
      either: z.union([z.object({ c: z.string() }), z.object({ d: z.string() })]).optional(),
      free: z.unknown(),
      byName: z.record(z.string(), z.object({ e: z.string() })).optional(),
      open: z.object({ f: z.string() }).catchall(z.unknown()).optional(),
    });
    const value = {
      both: { a: { x: "", y: "" }, b: "", c: "" }, either: { d: "", z: "" }, free: { anything: { at: "all" } },
      byName: { first: { e: "", g: "" }, second: { g: "" } }, open: { f: "", h: "" },
    };
    expect(unlistedKeys(schema, value)).toEqual(["both.a.y", "both.c", "either.z", "byName.*.g", "open.h"]);
  });

  it("answers for an operation by its id", () => {
    expect(checkOperation("createTask", { title: "x", extra: 1 }, operations, schemas)).toEqual({ ok: true, issues: [], unlisted: ["extra"] });
    expect(() => checkOperation("listTasks", {}, operations, schemas)).toThrow(/no POST, PUT or PATCH operation "listTasks"/);
    expect(() => checkOperation("checkIn", {}, operations, schemas)).toThrow(/checkIn has no JSON body/);
  });
});

describe("address to operation", () => {
  const find = (method: string, url: string) => matchOperation(operations, method, url)?.operationId;

  it("ignores /api, /api/v1, the query, a slash at the end and the case, and prefers the path with fewer parameters", () => {
    for (const url of ["/api/tasks", "/api/v1/tasks", "/tasks/", "/api/Tasks?x=1"]) expect(find("POST", url), url).toBe("createTask");
    expect(find("PATCH", "/api/tasks/bulk")).toBe("updateTasks");
    expect(find("PATCH", "/api/tasks/7")).toBe("updateTask");
    expect(find("PUT", "/api/tasks/7")).toBeUndefined();
    expect(find("PATCH", "/api/tasks/7/more")).toBeUndefined();
  });

  it.each([
    ["/api/content/7/approve", "/content-posts/7/approve"],
    ["/api/v1/content", "/content-posts"],
    ["/api/content/script-template", "/content-posts/ai-script-generate"],
    ["/api/content-posts/script-template", "/content-posts/ai-script-generate"],
    ["/api/change-password", "/auth/change-password"],
    ["/api/attendance/break-start", "/attendance/start-break"],
    ["/api/attendance/break-end", "/attendance/end-break"],
    ["/api/public/content/tok/approve/7", "/public/calendar/tok/approve/7"],
    ["/public/content-calendar/tok/ideas", "/public/calendar/tok/ideas"],
    ["/api/public/proposals/tok/sign", "/public/proposals/tok/accept"],
    ["/api/contents", "/contents"],
  ])("%s is %s in the spec", (url, address) => {
    expect(specAddress(url)).toBe(address);
  });
});

describe("the real API", () => {
  const realOperations = loadOperations();
  let realSchemas: Record<string, any>;
  beforeAll(async () => void (realSchemas = await loadSchemas()));

  it("finds the operation of every POST, PUT and PATCH address the server has", async () => {
    const { default: app } = await import("../../artifacts/api-server/src/app");
    const shape = (address: string) => address.replace(/\{\w+\}|:\w+/g, ":");
    const addresses = collectRoutes(app).routes
      .filter((route) => ["POST", "PUT", "PATCH"].includes(route.method))
      .flatMap((route) => [route.path, ...route.aliases].map((address) => ({ method: route.method, address })));
    expect(addresses.length).toBeGreaterThan(300);
    const wrong = addresses.filter(({ method, address }) => {
      const operation = matchOperation(realOperations, method, address);
      return !operation || shape(operation.path) !== shape(specAddress(address));
    });
    expect(wrong, "add a second name of a route to ALIASES in scripts/body-check.mjs").toEqual([]);
  }, 180_000); // importing the whole app is slow on a busy machine

  it("understands the schema of every operation with a JSON body", () => {
    const fullBody = (schema: any): unknown => {
      const { type, ...def } = schema.def;
      switch (type) {
        case "optional": case "nullable": return fullBody(def.innerType);
        case "object": return Object.fromEntries(Object.entries(def.shape).map(([key, inner]) => [key, fullBody(inner)]));
        case "intersection": return { ...(fullBody(def.left) as object), ...(fullBody(def.right) as object) };
        case "array": return [fullBody(def.element)];
        case "record": return { any: fullBody(def.valueType) };
        case "union": return fullBody(def.options[0]);
        case "enum": return Object.values(def.entries)[0];
        case "string": return "x";
        case "number": return 1;
        case "boolean": return true;
        case "null": return null;
        case "unknown": return { free: true };
        default: throw new Error(`this test and body-check.mjs do not know the zod type "${type}"`);
      }
    };
    const withBody = realOperations.filter((operation: { body: string }) => operation.body === "json");
    expect(withBody.length).toBeGreaterThan(130);
    for (const { operationId, schemaName } of withBody) {
      expect(realSchemas[schemaName], `${schemaName} is missing: run npm run codegen`).toBeDefined();
      const body = fullBody(realSchemas[schemaName]) as object;
      expect(checkOperation(operationId, { ...body, notInTheSpec: 1 }, realOperations, realSchemas), operationId).toEqual({ ok: true, issues: [], unlisted: ["notInTheSpec"] });
    }
  });

  it("runs from the command line: report, JSON file, one operation and exit codes", async () => {
    const recording = path.join(folder, "one.jsonl");
    const json = path.join(folder, "report.json");
    writeFileSync(recording, `${line({ u: "/api/v1/tasks", s: 201, b: { title: 5 } })}\n`);
    const refused = await runNode([CHECKER, recording, "--json", json]);
    expect(refused.stderr).toBe("");
    expect(refused.stdout).toContain("title: invalid_type, expected string, got number  x1");
    expect(refused.code).toBe(1);
    expect(JSON.parse(readFileSync(json, "utf8"))).toMatchObject({ totals: { requests: 1 }, a: [{ operationId: "createTask" }], b: [] });

    writeFileSync(recording, `${line({ u: "/api/tasks", s: 403, b: { title: 5 } })}\n`);
    expect((await runNode([CHECKER, recording])).code).toBe(0);
    writeFileSync(recording, "");
    expect(await runNode([CHECKER, recording])).toMatchObject({ code: 2, stderr: expect.stringContaining("the recording is empty") });

    const body = path.join(folder, "body.json");
    writeFileSync(body, JSON.stringify({ title: "x", notInTheSpec: 1 }));
    const one = await runNode([CHECKER, "--operation", "createTask", body]);
    expect(one.code, one.stderr).toBe(0);
    expect(JSON.parse(one.stdout)).toEqual({ ok: true, issues: [], unlisted: ["notInTheSpec"] });
  }, 60_000);
});

describe("the recorder", () => {
  const server = (calls: string) => `
    const express = require("express");
    const app = express();
    app.use(express.json());
    app.all("/ok", (req, res) => res.status(201).json({ ok: true }));
    app.post("/refused", (req, res) => res.status(400).json({ error: { code: "VALIDATION_ERROR", message: "ANSWER-TEXT" } }));
    app.post("/plain", (req, res) => res.status(400).send("not JSON"));
    app.post("/circular", (req, res) => { req.body.self = req.body; res.json({}); });
    app.post("/bigint", (req, res) => { req.body = { n: 1n }; res.json({}); });
    const running = app.listen(0, "127.0.0.1", async () => {
      const send = async (path, body, method = "POST", type = "application/json") => {
        const answer = await fetch("http://127.0.0.1:" + running.address().port + path, {
          method, headers: { "content-type": type }, body: body && JSON.stringify(body),
        });
        await answer.text();
        console.log(answer.status);
      };
      ${calls}
      running.close();
    });`;
  // As documented in the script: through NODE_OPTIONS, with %20 for a space in the path of the repo.
  const record = (file: string, calls: string) =>
    runNode(["--eval", server(calls)], { NODE_OPTIONS: `--import ${pathToFileURL(RECORDER).href}`, BODY_RECORD_FILE: file });
  const linesOf = (file: string) => readFileSync(file, "utf8").split("\n").filter(Boolean).map((text) => JSON.parse(text));

  it("writes method, address, status, body and the code of a 400 answer, and hides passwords", async () => {
    const file = path.join(folder, "new-folder", "bodies.jsonl");
    const { stdout, stderr } = await record(file, `
      await send("/ok?x=1", { email: "a@b.test", password: "PASSWORD-1", nested: { shareToken: "TOKEN-1", tokenCount: 3 } }, "PUT");
      await send("/ok", undefined, "PATCH");
      await send("/ok", { not: "parsed" }, "POST", "text/plain");
      await send("/ok", undefined, "GET");
      await send("/refused", { a: null });
      await send("/plain", {});`);
    expect(stderr).toBe("");
    expect(stdout.trim().split(/\s+/)).toEqual(["201", "201", "201", "201", "400", "400"]);
    expect(linesOf(file)).toEqual([
      { m: "PUT", u: "/ok?x=1", s: 201, b: { email: "a@b.test", password: "**********", nested: { shareToken: "*******", tokenCount: 3 } } },
      { m: "PATCH", u: "/ok", s: 201, b: {} }, // Express makes {} of an empty body
      { m: "POST", u: "/ok", s: 201 },
      { m: "POST", u: "/refused", s: 400, c: "VALIDATION_ERROR", b: { a: null } },
      { m: "POST", u: "/plain", s: 400, b: {} },
    ]);
    expect(readFileSync(file, "utf8")).not.toContain("ANSWER-TEXT");
  }, 60_000);

  it("records a body that cannot be written as JSON as such, and the server goes on", async () => {
    const file = path.join(folder, "odd.jsonl");
    const { stdout, stderr } = await record(file, `
      await send("/circular", { a: 1 });
      await send("/bigint", { a: 1 });
      await send("/ok", { a: 1 });`);
    expect(stderr).toBe("");
    expect(stdout.trim().split(/\s+/)).toEqual(["200", "200", "201"]);
    expect(linesOf(file)).toEqual([
      { m: "POST", u: "/circular", s: 200, x: expect.stringContaining("circular") },
      { m: "POST", u: "/bigint", s: 200, x: expect.stringContaining("BigInt") },
      { m: "POST", u: "/ok", s: 201, b: { a: 1 } },
    ]);
  }, 60_000);

  it("keeps every line whole when several processes write to one file", async () => {
    const file = path.join(folder, "shared.jsonl");
    const calls = (name: string) => `await Promise.all(Array.from({ length: 60 }, (_, i) => send("/ok", { from: "${name}", i, text: "x".repeat(20000) })));`;
    await Promise.all(["one", "two", "three"].map((name) => record(file, calls(name))));
    const lines = linesOf(file);
    expect(lines).toHaveLength(180);
    expect(new Set(lines.map((entry) => `${entry.b.from} ${entry.b.i} ${entry.b.text.length}`)).size).toBe(180);
  }, 60_000);

  it("never breaks the server when it cannot write, and does nothing without BODY_RECORD_FILE", async () => {
    const twice = `await send("/ok", { a: 1 }); await send("/ok", { a: 1 });`;
    const blocked = await record(folder, twice); // a folder cannot be written as a file
    expect(blocked.stdout.trim().split(/\s+/)).toEqual(["201", "201"]);
    expect(blocked.stderr.match(/\[body-record\] cannot record to/g)).toHaveLength(1);
    const off = await record("", twice);
    expect(off).toEqual({ code: 0, stdout: "201\n201\n", stderr: "" });
  }, 60_000);
});
