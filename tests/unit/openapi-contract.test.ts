// DB-free contract check for lib/api-spec/openapi.yaml: the spec must parse cleanly, resolve its own $refs and
// describe only operations the Express server really registers. Run: npx vitest run --config vitest.unit.config.ts tests/unit/openapi-contract.test.ts
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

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

/**
 * One `method path` per route registration, using only the FIRST path of an array registration (the rest are
 * aliases, named in the operation descriptions), and including the routers mounted outside routes/index.ts:
 * the public router (/public), the cron trigger and the readiness probe.
 */
function scanPrimaryRoutes(): Set<string> {
  const indexSrc = fs.readFileSync(path.join(ROUTES_DIR, "index.ts"), "utf8");
  const imports = new Map<string, string>();
  for (const m of indexSrc.matchAll(/import (\w+) from "(\.\/[\w-]+|\.\.\/modules\/[\w/]+)"/g)) imports.set(m[1], m[2]);
  const mounts: { prefix: string; file: string }[] = [{ prefix: "/public", file: path.join(ROUTES_DIR, "publicCalendar.ts") }];
  for (const m of indexSrc.matchAll(/router\.use\(\s*(?:"([^"]+)"\s*,\s*)?(\w+)\s*\)/g)) {
    const spec = imports.get(m[2]);
    if (spec) mounts.push({ prefix: m[1] ?? "", file: path.resolve(ROUTES_DIR, spec + ".ts") });
  }
  const found = new Set<string>();
  for (const { prefix, file } of mounts) {
    const src = fs.readFileSync(file, "utf8");
    for (const m of src.matchAll(/\brouter\.(get|post|put|patch|delete)\(\s*(\[[^\]]*\]|"[^"]*"|`[^`]*`|'[^']*')/g)) {
      const first = firstArgPaths(m[2])[0];
      if (first !== undefined) found.add(`${m[1]} ${toSpecPath(joinPath(prefix, first))}`);
    }
  }
  // routes/index.ts: router.route("/daily-ops/cron").get(...).post(...)
  for (const m of indexSrc.matchAll(/router\.route\(\s*"([^"]+)"\s*\)([^;]*);/g)) {
    for (const mm of m[2].matchAll(/\.(get|post|put|patch|delete)\(/g)) found.add(`${mm[1]} ${toSpecPath(m[1])}`);
  }
  found.add("get /readyz"); // answered in app.ts
  // the content router is mounted at /content-posts (primary, in the spec) and /content (alias)
  return new Set([...found].map((r) => r.replace(" /content/", " /content-posts/").replace(/ \/content$/, " /content-posts")));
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
    const server = new Set([...scanServerRoutes(), ...scanPrimaryRoutes()]);
    const phantoms = specOps
      .filter(({ method, path: p }) => !server.has(`${method} ${p}`))
      .map(({ method, path: p, op }) => `${method.toUpperCase()} /api${p} (${op.operationId})`);
    expect(phantoms, `Spec operations with no matching server route:\n${phantoms.join("\n")}`).toEqual([]);
  });

  it("describes EVERY route the server registers (aliases are named in descriptions)", () => {
    const have = new Set(specOps.map(({ method, path: p }) => `${method} ${p}`));
    const server = scanPrimaryRoutes();
    expect(server.size).toBeGreaterThan(250);
    const missing = [...server].filter((r) => !have.has(r)).sort();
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
    // /public router (client calendar, portal, proposals) are the only operations without a bearer token.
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
});
