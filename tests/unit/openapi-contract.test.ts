// DB-free contract check for lib/api-spec/openapi.yaml: the spec must parse cleanly, resolve its own $refs and
// describe only operations the Express server really registers, and every route with a JSON body must check it with the
// schema generated for it. Run: npx vitest run --config vitest.unit.config.ts tests/unit/openapi-contract.test.ts
import { beforeAll, describe, expect, it } from "vitest";
import express, { Router, type RequestHandler } from "express";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { z } from "zod";
import * as generatedSchemas from "@workspace/api-zod";
import { tagGuard, type GuardMeta } from "../../artifacts/api-server/src/middleware/guardMeta";
import { validateBody } from "../../artifacts/api-server/src/middleware/validate";
import { collectRoutes, type WalkedRoute } from "../helpers/route-walker";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const SPEC_FILE = path.join(ROOT, "lib/api-spec/openapi.yaml");
const ROUTES_DIR = path.join(ROOT, "artifacts/api-server/src/routes");
const METHODS = ["get", "post", "put", "patch", "delete"] as const;

const specText = fs.readFileSync(SPEC_FILE, "utf8");
// uniqueKeys: true makes the parser throw on a duplicated mapping key (the bug that once broke the file).
const spec: any = parse(specText, { uniqueKeys: true });

type Op = { method: string; path: string; op: any };
const specOps: Op[] = [];
for (const [p, item] of Object.entries<any>(spec.paths ?? {})) {
  for (const method of METHODS) if (item?.[method]) specOps.push({ method, path: p, op: item[method] });
}

// ───────── static scan of the server's route table ─────────
function toSpecPath(p: string): string {
  return p.replace(/:([A-Za-z_]\w*)/g, "{$1}");
}

function joinPath(prefix: string, sub: string): string {
  let out = prefix + (sub === "/" ? "" : sub);
  if (out.length > 1 && out.endsWith("/")) out = out.slice(0, -1);
  return out || "/";
}

/** All string literals of the first argument: "a", `a` or ["a", "b"]. */
function firstArgPaths(arg: string): string[] {
  return [...arg.matchAll(/["'`]([^"'`]*)["'`]/g)].map((m) => m[1]);
}

function scanServerRoutes(): Set<string> {
  const indexSrc = fs.readFileSync(path.join(ROUTES_DIR, "index.ts"), "utf8");
  const imports = new Map<string, string>();
  for (const m of indexSrc.matchAll(/import (\w+) from "(\.\/[\w-]+|\.\.\/modules\/[\w/]+)"/g)) imports.set(m[1], m[2]);

  const mounts: { prefix: string; file: string }[] = [];
  for (const m of indexSrc.matchAll(/router\.use\(\s*(?:"([^"]+)"\s*,\s*)?(\w+)\s*\)/g)) {
    const spec = imports.get(m[2]);
    if (spec) mounts.push({ prefix: m[1] ?? "", file: path.resolve(ROUTES_DIR, spec + ".ts") });
  }
  expect(mounts.length, "mount table of routes/index.ts was not understood").toBeGreaterThan(20);

  const found = new Set<string>();
  for (const { prefix, file } of mounts) {
    if (!fs.existsSync(file)) continue;
    const src = fs.readFileSync(file, "utf8");
    // router.get("/x", ...), router.post(["/a", "/b"], ...)
    for (const m of src.matchAll(/\brouter\.(get|post|put|patch|delete)\(\s*(\[[^\]]*\]|"[^"]*"|`[^`]*`|'[^']*')/g)) {
      for (const sub of firstArgPaths(m[2])) found.add(`${m[1]} ${toSpecPath(joinPath(prefix, sub))}`);
    }
    // router.route("/x").get(...).post(...)
    for (const m of src.matchAll(/\brouter\.route\(\s*"([^"]*)"\s*\)((?:\s*\.(?:get|post|put|patch|delete)\()+)/g)) {
      for (const mm of m[2].matchAll(/\.(get|post|put|patch|delete)\(/g)) found.add(`${mm[1]} ${toSpecPath(joinPath(prefix, m[1]))}`);
    }
  }
  // Health probes are answered once in app.ts (for /api and the /api/v1 alias).
  const appSrc = fs.readFileSync(path.join(ROUTES_DIR, "..", "app.ts"), "utf8");
  for (const m of appSrc.matchAll(/\bapp\.get\(\s*(\[[^\]]*\])/g)) {
    for (const p of firstArgPaths(m[1])) if (p.startsWith("/api/") && !p.startsWith("/api/v1/")) found.add(`get ${toSpecPath(p.slice(4))}`);
  }
  return found;
}

/** The text of the registration that starts at `start`: everything up to the next line that is not indented. */
function registrationText(src: string, start: number): string {
  const lines = src.slice(start).split("\n");
  const end = lines.findIndex((line, i) => i > 0 && /^\S/.test(line));
  return lines.slice(0, end === -1 ? undefined : end).join("\n");
}

/**
 * One `method path` per route registration, with its source text, using only the FIRST path of an array registration (the rest are
 * aliases, named in the operation descriptions), and including the routers mounted outside routes/index.ts:
 * the public router (/public), the cron trigger and the readiness probe.
 */
function scanPrimaryRoutes(): Map<string, string> {
  const indexSrc = fs.readFileSync(path.join(ROUTES_DIR, "index.ts"), "utf8");
  const imports = new Map<string, string>();
  for (const m of indexSrc.matchAll(/import (\w+) from "(\.\/[\w-]+|\.\.\/modules\/[\w/]+)"/g)) imports.set(m[1], m[2]);
  const mounts: { prefix: string; file: string }[] = [{ prefix: "/public", file: path.join(ROUTES_DIR, "publicCalendar.ts") }];
  for (const m of indexSrc.matchAll(/router\.use\(\s*(?:"([^"]+)"\s*,\s*)?(\w+)\s*\)/g)) {
    const spec = imports.get(m[2]);
    if (spec) mounts.push({ prefix: m[1] ?? "", file: path.resolve(ROUTES_DIR, spec + ".ts") });
  }
  const found = new Map<string, string>();
  for (const { prefix, file } of mounts) {
    const src = fs.readFileSync(file, "utf8");
    for (const m of src.matchAll(/\brouter\.(get|post|put|patch|delete)\(\s*(\[[^\]]*\]|"[^"]*"|`[^`]*`|'[^']*')/g)) {
      const first = firstArgPaths(m[2])[0];
      if (first !== undefined) found.set(`${m[1]} ${toSpecPath(joinPath(prefix, first))}`, registrationText(src, m.index));
    }
  }
  // routes/index.ts: router.route("/daily-ops/cron").get(...).post(...)
  for (const m of indexSrc.matchAll(/router\.route\(\s*"([^"]+)"\s*\)([^;]*);/g)) {
    for (const mm of m[2].matchAll(/\.(get|post|put|patch|delete)\(/g)) found.set(`${mm[1]} ${toSpecPath(m[1])}`, m[0]);
  }
  found.set("get /readyz", ""); // answered in app.ts
  // the content router is mounted at /content-posts (primary, in the spec) and /content (alias)
  return new Map([...found].map(([r, text]) => [r.replace(" /content/", " /content-posts/").replace(/ \/content$/, " /content-posts"), text]));
}

function collectRefs(node: unknown, out: string[]): void {
  if (Array.isArray(node)) {
    node.forEach((n) => collectRefs(n, out));
  } else if (node && typeof node === "object") {
    for (const [k, v] of Object.entries(node)) {
      if (k === "$ref" && typeof v === "string") out.push(v);
      else collectRefs(v, out);
    }
  }
}

function resolvePointer(ref: string): unknown {
  if (!ref.startsWith("#/")) return undefined;
  let cur: any = spec;
  for (const part of ref.slice(2).split("/")) {
    cur = cur?.[part.replace(/~1/g, "/").replace(/~0/g, "~")];
    if (cur === undefined) return undefined;
  }
  return cur;
}

describe("openapi.yaml contract", () => {
  it("parses with unique mapping keys and is OpenAPI 3.1 served under /api", () => {
    expect(spec.openapi).toMatch(/^3\.1/);
    expect(spec.servers?.[0]?.url).toBe("/api");
    expect(specOps.length).toBeGreaterThan(100);
  });

  it("has unique operationIds on every operation", () => {
    const seen = new Map<string, string>();
    const problems: string[] = [];
    for (const { method, path: p, op } of specOps) {
      if (!op.operationId) {
        problems.push(`${method.toUpperCase()} ${p} has no operationId`);
        continue;
      }
      const label = `${method.toUpperCase()} ${p}`;
      if (seen.has(op.operationId)) problems.push(`operationId ${op.operationId} used by ${seen.get(op.operationId)} and ${label}`);
      seen.set(op.operationId, label);
    }
    expect(problems, problems.join("\n")).toEqual([]);
  });

  it("resolves every $ref", () => {
    const refs: string[] = [];
    collectRefs(spec, refs);
    expect(refs.length).toBeGreaterThan(100);
    const broken = [...new Set(refs)].filter((r) => resolvePointer(r) === undefined);
    expect(broken, `unresolved $ref: ${broken.join(", ")}`).toEqual([]);
  });

  it("describes only operations the server registers (no phantom operations)", () => {
    const server = new Set([...scanServerRoutes(), ...scanPrimaryRoutes().keys()]);
    const phantoms = specOps
      .filter(({ method, path: p }) => !server.has(`${method} ${p}`))
      .map(({ method, path: p, op }) => `${method.toUpperCase()} /api${p} (${op.operationId})`);
    expect(phantoms, `Spec operations with no matching server route:\n${phantoms.join("\n")}`).toEqual([]);
  });

  it("describes EVERY route the server registers (aliases are named in descriptions)", () => {
    const have = new Set(specOps.map(({ method, path: p }) => `${method} ${p}`));
    const server = scanPrimaryRoutes();
    expect(server.size).toBeGreaterThan(250);
    const missing = [...server.keys()].filter((r) => !have.has(r)).sort();
    expect(missing, `Server routes missing from lib/api-spec/openapi.yaml:\n${missing.join("\n")}`).toEqual([]);
  });

  it("declares every path template parameter and nothing else", () => {
    const problems: string[] = [];
    for (const [p, item] of Object.entries<any>(spec.paths)) {
      const templ = [...p.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
      for (const method of METHODS) {
        const op = item[method];
        if (!op) continue;
        const declared = [...(item.parameters ?? []), ...(op.parameters ?? [])].filter((x: any) => x.in === "path");
        const names = declared.map((x: any) => x.name);
        for (const t of templ) if (!names.includes(t)) problems.push(`${method.toUpperCase()} ${p}: {${t}} is not declared`);
        for (const n of names) if (!templ.includes(n)) problems.push(`${method.toUpperCase()} ${p}: path parameter ${n} is not in the path`);
        for (const x of declared) if (x.required !== true) problems.push(`${method.toUpperCase()} ${p}: path parameter ${x.name} must be required`);
      }
    }
    expect(problems, problems.join("\n")).toEqual([]);
  });

  it("is secured by default, with public operations opting out and no refreshToken in a body", () => {
    expect(spec.components.securitySchemes.bearerAuth).toMatchObject({ type: "http", scheme: "bearer" });
    expect(spec.security).toEqual([{ bearerAuth: [] }]);
    const publicOps = specOps.filter(({ op }) => Array.isArray(op.security) && op.security.length === 0).map(({ op }) => op.operationId);
    // Auth bootstrap, health probes, the cron trigger (own secret), the uploads file server and the token-addressed
    // /public router (client calendar, portal, proposals) are the only operations without a bearer token, plus the
    // crash report of the web app, because the login page and the shared client pages can crash too.
    expect(publicOps.sort()).toEqual([
      "acceptPublicProposal",
      "approvePublicCalendarPost",
      "downloadUploadedFile",
      "getPublicCalendar",
      "getPublicClientPortal",
      "getPublicProposal",
      "healthCheck",
      "login",
      "logout",
      "pinPublicCalendarComment",
      "readinessCheck",
      "refreshSession",
      "register",
      "rejectPublicCalendarPost",
      "reportClientError",
      "requestPublicCalendarChanges",
      "runDailyOpsCronGet",
      "runDailyOpsCronPost",
      "submitPublicCalendarIdea",
    ]);
    expect(spec.components.schemas.AuthResponse.properties.refreshToken).toBeUndefined();
  });

  // The only request enums: the route compares these two with exact, case-sensitive equality.
  const EXACT_MATCH_ENUMS = ["ProjectRequestStatusInput.properties.status", "ApprovalDecisionInput.properties.decision"];

  it("keeps request bodies lenient (no format, no additionalProperties:false, no enums)", () => {
    const problems: string[] = [];
    const seen = new Set<string>();
    const walk = (node: any, where: string) => {
      if (Array.isArray(node)) return node.forEach((n, i) => walk(n, `${where}[${i}]`));
      if (!node || typeof node !== "object") return;
      if (typeof node.$ref === "string") {
        const name = node.$ref.split("/").pop() as string;
        if (seen.has(name)) return;
        seen.add(name);
        return walk(resolvePointer(node.$ref), `${where} -> ${name}`);
      }
      // a property that is merely NAMED "format" (an object) is not a JSON-schema format keyword
      if (typeof node.format === "string") problems.push(`${where}: format ${node.format}`);
      if (node.additionalProperties === false) problems.push(`${where}: additionalProperties:false`);
      if (node.enum !== undefined && !EXACT_MATCH_ENUMS.some((e) => where.endsWith(e))) problems.push(`${where}: enum`);
      for (const [k, v] of Object.entries(node)) if (k !== "description") walk(v, `${where}.${k}`);
    };
    for (const { method, path: p, op } of specOps) {
      const schema = op.requestBody?.content?.["application/json"]?.schema;
      if (schema) {
        seen.clear();
        walk(schema, `${method.toUpperCase()} ${p}`);
      }
    }
    expect(problems, problems.join("\n")).toEqual([]);
  });

  it("gives the entries of a list no type where no login is needed", () => {
    // The check reports every wrong entry, so with typed entries anyone could hold up the server with one long list.
    const typed: string[] = [];
    const walk = (node: any, where: string): void => {
      if (!node || typeof node !== "object") return;
      if (typeof node.$ref === "string") return walk(resolvePointer(node.$ref), where);
      for (const entry of [node.items, node.additionalProperties]) {
        if (entry && typeof entry === "object" && Object.keys(entry).some((key) => key !== "description")) typed.push(where);
      }
      for (const [name, property] of Object.entries(node.properties ?? {})) walk(property, `${where}.${name}`);
      for (const part of [...(node.allOf ?? []), ...(node.anyOf ?? []), ...(node.oneOf ?? [])]) walk(part, where);
    };
    for (const { op } of specOps) {
      if (Array.isArray(op.security) && op.security.length === 0) walk(op.requestBody?.content?.["application/json"]?.schema, op.operationId);
    }
    expect(typed, `Remove the type of the entries in lib/api-spec/openapi.yaml: ${typed.join(", ")}`).toEqual([]);
  });
});

// ───────── every JSON body is checked ─────────

const guardName = (guard: GuardMeta) =>
  guard.kind === "auth" ? "sign-in" : guard.kind === "permission" ? guard.anyOf.join(" or ") : guard.name;

/**
 * Every route whose body check is not the one the spec asks for, each as one readable text. The routes come from the
 * route walker, so this looks at what really runs before the handler, in order, and not at the source text.
 */
function bodyCheckProblems(operations: Op[], routes: WalkedRoute[], schemas: Record<string, unknown>): string[] {
  const operationIds = new Map<string, string>(operations
    .filter(({ op }) => op.requestBody?.content?.["application/json"])
    .map(({ method, path: p, op }) => [`${method.toUpperCase()} ${p.replace(/\{(\w+)\}/g, ":$1")}`, op.operationId]));
  const schemaName = (schema: unknown) => Object.keys(schemas).find((name) => schemas[name] === schema) ?? "a schema of its own";

  const problems = [...operationIds.keys()]
    .filter((key) => !routes.some((route) => route.key === key))
    .map((key) => `${key} has a JSON body in the spec, but the server has no such route.`);
  for (const { key, guards } of routes) {
    const checks = guards.flatMap((guard, position) =>
      guard.kind === "helper" && guard.name === "validateBody" ? [{ position, schema: guard.schema }] : []);
    const operationId = operationIds.get(key);
    if (!operationId) {
      if (checks.length) {
        problems.push(`${key} checks its body with ${schemaName(checks[0].schema)}, but the spec has no JSON body for it. Describe the body in lib/api-spec/openapi.yaml and run "npm run codegen", or remove validateBody.`);
      }
      continue;
    }

    const expected = `${operationId[0].toUpperCase()}${operationId.slice(1)}Body`;
    const line = `validateBody(${expected}),`;
    if (!schemas[expected]) {
      problems.push(`${key}: @workspace/api-zod does not export ${expected}. Run "npm run codegen".`);
    } else if (checks.length === 0) {
      problems.push(`${key} does not check its body. Import ${expected} from "@workspace/api-zod" and write this after the access guards, before the handler:\n  ${line}`);
    } else if (checks.length > 1) {
      problems.push(`${key} checks its body ${checks.length} times, with ${checks.map((check) => schemaName(check.schema)).join(" and ")}. Keep only this one, after the access guards:\n  ${line}`);
    } else {
      const [check] = checks;
      if (check.schema !== schemas[expected]) {
        problems.push(`${key} checks its body with ${schemaName(check.schema)} instead of ${expected}. Write:\n  ${line}`);
      }
      const later = guards.slice(check.position).filter((guard) => guard.kind !== "helper");
      if (later.length) {
        problems.push(`${key} checks its body before an access guard (${later.map(guardName).join(", ")}), so someone without access gets 400 instead of 401 or 403. Move this line after it:\n  ${line}`);
      }
    }
  }
  return problems;
}

describe("every JSON body is checked with the schema of its own operation", () => {
  let routes: WalkedRoute[];
  beforeAll(async () => {
    const { default: app } = await import("../../artifacts/api-server/src/app");
    routes = collectRoutes(app).routes;
  }, 180_000); // importing the whole app is slow on a busy machine

  it("has one validateBody after the last access guard, and none on a route without a JSON body", () => {
    const found = bodyCheckProblems(specOps, routes, generatedSchemas);
    expect(found, `lib/api-spec/openapi.yaml and the body checks of the routes differ:\n${found.join("\n")}\n`).toEqual([]);
  });

  it("leaves out only the two file uploads", () => {
    // multer reads these forms, after every validator would have run. Any other operation with a body must be JSON.
    const notJson = specOps.filter(({ op }) => op.requestBody && !op.requestBody.content?.["application/json"]);
    expect(notJson.map(({ op }) => op.operationId).sort()).toEqual(["uploadAttachment", "uploadFile"]);
    expect(specOps.filter(({ op }) => op.requestBody).length).toBeGreaterThan(130);
  });

  it("only check-in reads a body that the spec does not describe", () => {
    // Such a body is checked by nobody. Check-in is named in docs/api.md and in Record 21 of docs/decisions.md. The
    // scan sees `req.body` in the route itself, not in a function that the route passes `req` to.
    const described = new Set(specOps.filter(({ op }) => op.requestBody).map(({ method, path: p }) => `${method} ${p}`));
    const undescribed = [...scanPrimaryRoutes()].filter(([route, text]) => /\breq\.body\b/.test(text) && !described.has(route)).map(([route]) => route);
    expect(undescribed, `Describe the body of these routes in lib/api-spec/openapi.yaml, run "npm run codegen" and add validateBody:\n${undescribed.join("\n")}`)
      .toEqual(["post /attendance/check-in"]);
  });
});

describe("the rule for body checks itself, on made-up routes", () => {
  const schemas = { CreateThingBody: z.object({ title: z.string() }), UpdateThingBody: z.object({ title: z.string() }) };
  const operation = (method: string, p: string, operationId: string, type?: string): Op =>
    ({ method, path: p, op: { operationId, ...(type && { requestBody: { content: { [type]: {} } } }) } });
  const operations = [
    operation("get", "/things", "listThings"),
    operation("post", "/things", "createThing", "application/json"),
    operation("patch", "/things/{id}", "updateThing", "application/json"),
    operation("post", "/things/{id}/file", "uploadThing", "multipart/form-data"),
  ];

  const pass = (meta: GuardMeta) => tagGuard<RequestHandler>((_req, _res, next) => next(), meta);
  const permission = pass({ kind: "permission", anyOf: ["clients.edit"] });
  const root = pass({ kind: "check", name: "root" });
  const limiter = pass({ kind: "helper", name: "rateLimit" });
  const own = validateBody(schemas.CreateThingBody);
  const answer: RequestHandler = (_req, res) => {
    res.json({ ok: true });
  };

  /** The routes of a small API that is right, except for what is given here to run before the handler. */
  function routesWith(before: { create?: RequestHandler[]; list?: RequestHandler[]; upload?: RequestHandler[] }): WalkedRoute[] {
    const things = Router();
    things.use(pass({ kind: "auth" }));
    things.get("/", ...(before.list ?? []), answer);
    things.post("/", ...(before.create ?? [permission, own]), answer);
    things.patch("/:id", permission, validateBody(schemas.UpdateThingBody), answer);
    things.post("/:id/file", ...(before.upload ?? [permission]), answer);
    const api = Router();
    api.use("/things", things);
    const app = express();
    app.use("/api", api);
    return collectRoutes(app).routes;
  }
  const problemsWith = (before: Parameters<typeof routesWith>[0]) => bodyCheckProblems(operations, routesWith(before), schemas);

  it("reports nothing when every route is right, with a helper before or after the check", () => {
    expect(problemsWith({})).toEqual([]);
    expect(problemsWith({ create: [permission, limiter, own] })).toEqual([]);
    expect(problemsWith({ create: [permission, own, limiter] })).toEqual([]);
  });

  it("reports a missing check and prints the line to write", () => {
    expect(problemsWith({ create: [permission] })).toEqual([
      'POST /things does not check its body. Import CreateThingBody from "@workspace/api-zod" and write this after the access guards, before the handler:\n  validateBody(CreateThingBody),',
    ]);
  });

  it.each<[string, RequestHandler[], string]>([
    ["the schema of another operation, also when it looks the same", [permission, validateBody(schemas.UpdateThingBody)],
      "POST /things checks its body with UpdateThingBody instead of CreateThingBody. Write:"],
    ["a schema written by hand", [permission, validateBody(z.object({ title: z.string() }))],
      "POST /things checks its body with a schema of its own instead of CreateThingBody. Write:"],
    ["a check before the permission guard", [own, permission],
      "POST /things checks its body before an access guard (clients.edit), so someone without access gets 400 instead of 401 or 403. Move this line after it:"],
    ["a check between two access guards", [permission, own, root],
      "POST /things checks its body before an access guard (root), so someone without access gets 400 instead of 401 or 403. Move this line after it:"],
    ["two checks", [permission, own, validateBody(schemas.UpdateThingBody)],
      "POST /things checks its body 2 times, with CreateThingBody and UpdateThingBody. Keep only this one, after the access guards:"],
    ["the same check twice", [permission, own, own],
      "POST /things checks its body 2 times, with CreateThingBody and CreateThingBody. Keep only this one, after the access guards:"],
  ])("reports %s", (_what, create, message) => {
    expect(problemsWith({ create })).toEqual([`${message}\n  validateBody(CreateThingBody),`]);
  });

  it.each([
    ["without a body", "GET /things", { list: [own] }],
    ["that takes a file", "POST /things/:id/file", { upload: [permission, own] }],
  ])("reports a check on a route %s", (_what, key, before) => {
    expect(problemsWith(before)).toEqual([
      `${key} checks its body with CreateThingBody, but the spec has no JSON body for it. Describe the body in lib/api-spec/openapi.yaml and run "npm run codegen", or remove validateBody.`,
    ]);
  });

  it("reports an operation without a route, and a schema that was not generated", () => {
    expect(bodyCheckProblems([...operations, operation("put", "/things/{id}", "replaceThing", "application/json")], routesWith({}), schemas)).toEqual([
      "PUT /things/:id has a JSON body in the spec, but the server has no such route.",
    ]);
    expect(bodyCheckProblems(operations, routesWith({}), { UpdateThingBody: schemas.UpdateThingBody })).toEqual([
      'POST /things: @workspace/api-zod does not export CreateThingBody. Run "npm run codegen".',
    ]);
  });
});

/** The properties and required names of a schema, with its $ref and allOf followed. */
function shapeOf(schema: any): { properties: Record<string, any>; required: string[] } {
  if (!schema) return { properties: {}, required: [] };
  if (schema.$ref) return shapeOf(resolvePointer(schema.$ref));
  const parts = [schema, ...(schema.allOf ?? []).map(shapeOf)];
  return {
    properties: Object.assign({}, ...parts.map((p: any) => p.properties ?? {})),
    required: parts.flatMap((p: any) => p.required ?? []),
  };
}

describe("openapi.yaml describes the Phase 2 flows", () => {
  const operation = (method: string, p: string) => {
    const op = spec.paths[p]?.[method];
    expect(op, `${method.toUpperCase()} ${p} is not in the spec`).toBeDefined();
    return op;
  };
  const bodyOf = (method: string, p: string) => shapeOf(operation(method, p).requestBody?.content?.["application/json"]?.schema);
  const answerOf = (method: string, p: string) => shapeOf(operation(method, p).responses["200"]?.content?.["application/json"]?.schema);

  it("GET /attendance/today: leaveToday always says whether today is a working day", () => {
    const variants: any[] = answerOf("get", "/attendance/today").properties.leaveToday?.anyOf ?? [];
    expect(variants).toContainEqual({ type: "null" });
    const leaveToday = shapeOf(variants.find((v) => v.$ref));
    expect(leaveToday.properties.workingDay).toMatchObject({ type: "boolean" });
    expect(leaveToday.required).toContain("workingDay");
  });

  it("POST /attendance/check-in answers with returnedLeave and can be refused with 400 and 409", () => {
    const answer = answerOf("post", "/attendance/check-in");
    expect(answer.required).toContain("returnedLeave");
    const variants: any[] = answer.properties.returnedLeave?.anyOf ?? [];
    expect(variants).toContainEqual({ type: "null" });
    expect(shapeOf(variants.find((v) => v.$ref)).properties).toHaveProperty("daysReturned");
    expect(Object.keys(operation("post", "/attendance/check-in").responses)).toEqual(expect.arrayContaining(["400", "409"]));
  });

  it.each([
    ["patch", "/content-posts/{id}"],
    ["post", "/content-posts/{id}/internal-approve"],
    ["post", "/content-posts/{id}/client-approve"],
    ["post", "/content-posts/{id}/approve"],
    ["post", "/content-posts/{id}/reject"],
    ["post", "/public/calendar/{shareToken}/approve/{postId}"],
    ["post", "/public/calendar/{shareToken}/reject/{postId}"],
    ["post", "/public/calendar/{shareToken}/request-changes/{postId}"],
  ])("%s %s accepts the version that was opened, does not demand it, and declares 409", (method, p) => {
    const body = bodyOf(method, p);
    expect(body.properties.version).toMatchObject({ type: "integer" });
    expect(body.required).not.toContain("version");
    expect(Object.keys(operation(method, p).responses)).toContain("409");
  });

  it("GET /leaves/{id}/unused says whether today is one of the days", () => {
    const answer = answerOf("get", "/leaves/{id}/unused");
    expect(answer.properties.includesToday).toMatchObject({ type: "boolean" });
    expect(answer.required).toContain("includesToday");
  });

  it.each([
    ["get", "/payroll/{userId}/pay-details"],
    ["patch", "/payroll/{userId}/pay-details"],
    ["get", "/holidays/access"],
    ["delete", "/clients/{id}/portal-token"],
    ["get", "/invoices/ageing"],
    ["get", "/attendance/corrections"],
    ["post", "/attendance/corrections"],
    ["post", "/attendance/corrections/direct"],
    ["post", "/attendance/corrections/{id}/approve"],
    ["post", "/attendance/corrections/{id}/reject"],
    ["post", "/attendance/corrections/{id}/withdraw"],
    ["post", "/leaves/{id}/withdraw"],
    ["get", "/leaves/{id}/unused"],
    ["post", "/leaves/{id}/cancel"],
    ["post", "/leaves/{id}/cut-short"],
  ])("has %s %s", (method, p) => {
    operation(method, p);
  });
});

describe("openapi.yaml describes the Phase 3 routes", () => {
  it("GET /dashboard/setup answers with the six steps and is refused without a login or for the wrong role", () => {
    const op = spec.paths["/dashboard/setup"]?.get;
    expect(op, "GET /dashboard/setup is not in the spec").toBeDefined();
    expect(op.security).toBeUndefined();
    expect(Object.keys(op.responses)).toEqual(expect.arrayContaining(["200", "401", "403"]));
    const answer = shapeOf(op.responses["200"].content["application/json"].schema);
    expect(answer.required.sort()).toEqual(["complete", "doneCount", "steps", "total"]);
    const step = shapeOf(answer.properties.steps.items);
    expect(step.required.sort()).toEqual(["done", "id"]);
    expect(step.properties.id.enum).toEqual(["company", "team", "salary", "holidays", "client", "quotation"]);
  });

  it("POST /client-errors needs only errorId, answers 204 and can be refused with 400 and 429", () => {
    const op = spec.paths["/client-errors"]?.post;
    expect(op, "POST /client-errors is not in the spec").toBeDefined();
    expect(op.security).toEqual([]);
    expect(Object.keys(op.responses).sort()).toEqual(["204", "400", "429"]);
    const body = shapeOf(op.requestBody.content["application/json"].schema);
    expect(body.required).toEqual(["errorId"]);
    expect(Object.keys(body.properties).sort()).toEqual(["componentStack", "errorId", "message", "name", "path", "stack"]);
  });
});

describe("openapi.yaml describes the Phase 4 list parameters", () => {
  const listOf = (p: string) => {
    const op = spec.paths[p]?.get;
    expect(op, `GET ${p} is not in the spec`).toBeDefined();
    return op;
  };

  it.each([
    ["/content-posts", "limit", { type: "integer" }],
    ["/content-posts", "offset", { type: "integer", minimum: 0 }],
    ["/content-posts", "page", { type: "integer" }],
    ["/content-posts", "fields", { type: "string" }],
    ["/content-posts", "queue", { type: "string", enum: ["mine"] }],
    ["/meetings", "from", { type: "string" }],
    ["/meetings", "to", { type: "string" }],
    ["/meetings", "limit", { type: "integer" }],
    ["/meetings", "offset", { type: "integer", minimum: 0 }],
    ["/meetings", "page", { type: "integer" }],
    ["/notifications", "withTotal", { type: "string", enum: ["true", "false"] }],
  ])("new: GET %s has the optional query parameter %s", (p, name, schema) => {
    const param = (listOf(p).parameters ?? []).find((x: any) => x.in === "query" && x.name === name);
    expect(param, `GET ${p} does not declare ${name}`).toBeDefined();
    expect(param.required ?? false).toBe(false);
    expect(param.schema).toEqual(schema);
  });

  it.each(["/content-posts", "/meetings", "/notifications"])("new: GET %s declares X-Total-Count and the 400 answer", (p) => {
    const responses = listOf(p).responses;
    expect(responses["200"].headers?.["X-Total-Count"]?.schema).toEqual({ type: "integer" });
    expect(Object.keys(responses)).toContain("400");
  });

  it("new: GET /content-posts/clients answers with one row per client and can be refused with 401 and 403", () => {
    const op = listOf("/content-posts/clients");
    expect(op.security).toBeUndefined();
    expect(Object.keys(op.responses)).toEqual(expect.arrayContaining(["200", "401", "403"]));
    const answer = op.responses["200"].content["application/json"].schema;
    expect(answer.type).toBe("array");
    const row = shapeOf(answer.items);
    expect([...row.required].sort()).toEqual(["clientCategory", "clientId", "clientName", "clientStatus"]);
    expect(Object.keys(row.properties).sort()).toEqual(["clientCategory", "clientId", "clientName", "clientStatus"]);
    expect(row.properties.clientCategory.type).toEqual(["string", "null"]);
  });
});
