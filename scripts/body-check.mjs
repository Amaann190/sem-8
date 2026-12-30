// Compares request bodies recorded by scripts/body-record.mjs with the schemas generated from openapi.yaml.
// It prints names, types and issue codes, never a value that was sent.
//   node scripts/body-check.mjs <recording> [<recording> ...] [--json <file>]
//       The report. --json also writes it as JSON. Exit code 1 when group (a) is not empty, 2 when it could not run.
//   node scripts/body-check.mjs --operation <operationId> <file with one JSON body, or - for stdin>
//       What the schema of one operation says about one body, as JSON. Exit code 1 when the schema refuses it.
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { parse as parseYaml } from "yaml";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SPEC_FILE = join(ROOT, "lib", "api-spec", "openapi.yaml");
const SCHEMA_FILE = join(ROOT, "lib", "api-zod", "src", "generated", "api.ts");
const WRITE_METHODS = ["post", "put", "patch"];

// ───────── operations and schemas ─────────

/** Every POST, PUT and PATCH operation. `body` is "json", "multipart" or "none" (the spec declares no body). */
export function loadOperations(specText = readFileSync(SPEC_FILE, "utf8")) {
  return Object.entries(parseYaml(specText).paths).flatMap(([path, item]) =>
    WRITE_METHODS.filter((method) => item[method]).map((method) => {
      const { operationId, requestBody } = item[method];
      const content = requestBody?.content ?? {};
      return {
        operationId,
        method: method.toUpperCase(),
        path,
        body: content["application/json"] ? "json" : Object.keys(content).length ? "multipart" : "none",
        schemaName: `${operationId[0].toUpperCase()}${operationId.slice(1)}Body`,
      };
    }));
}

/** The generated zod schemas by name, bundled in memory from the TypeScript source, so they are never out of date. */
export async function loadSchemas() {
  const { build } = await import("esbuild");
  const { outputFiles } = await build({
    entryPoints: [SCHEMA_FILE], bundle: true, write: false, platform: "node", format: "esm", logLevel: "error",
  });
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString("base64")}`);
}

function schemaOf(operation, schemas) {
  const schema = schemas[operation.schemaName];
  if (!schema) throw new Error(`${operation.schemaName} is not in the generated code. Run: npm run codegen`);
  return schema;
}

// ───────── address to operation ─────────

/** Second names of the same route and the name the spec uses (routes registered with an array of paths). */
const ALIASES = [
  [/^\/content(?=\/|$)/i, "/content-posts"],
  [/^\/content-posts\/script-template$/i, "/content-posts/ai-script-generate"],
  [/^\/change-password$/i, "/auth/change-password"],
  [/^\/attendance\/break-(start|end)$/i, "/attendance/$1-break"],
  [/^\/public\/content(?:-calendar)?(?=\/)/i, "/public/calendar"],
  [/^\/public\/proposals\/([^/]+)\/sign$/i, "/public/proposals/$1/accept"],
];

/** The address as the spec writes it: no query, no /api or /api/v1, no slash at the end, the main name of an alias. */
export function specAddress(url) {
  const path = url.split("?")[0].replace(/\/+$/, "").replace(/^\/api(?:\/v1)?(?=\/|$)/i, "");
  return ALIASES.reduce((address, [pattern, name]) => address.replace(pattern, name), path) || "/";
}

const partsOf = (path) => path.split("/").filter(Boolean);
const isParameter = (part) => part.startsWith("{");
const parameterCount = (path) => partsOf(path).filter(isParameter).length;

/** The operation that answers this request, or undefined. Express ignores case; fewer parameters win, as in the routers. */
export function matchOperation(operations, method, url) {
  const parts = partsOf(specAddress(url));
  return operations
    .filter((operation) => {
      const wanted = partsOf(operation.path);
      return operation.method === method && wanted.length === parts.length
        && wanted.every((part, i) => isParameter(part) || part.toLowerCase() === parts[i].toLowerCase());
    })
    .sort((a, b) => parameterCount(a.path) - parameterCount(b.path))[0];
}

/** An address for the list of unmatched requests: ids and tokens become ":id". */
const withoutIds = (url) =>
  specAddress(url).split("/").map((part) => (/^[0-9a-f-]{32,}$/i.test(part) || /^(?=.*\d).{16,}$/.test(part) || /^\d+$/.test(part) ? ":id" : part)).join("/");

// ───────── one body against one schema ─────────

const typeOf = (value) =>
  value === undefined ? "nothing" : value === null ? "null" : Array.isArray(value) ? "array" : typeof value;

/** "items.0.price" becomes "items[].price", so that the same mistake in ten rows is one line. */
function readablePath(path, body) {
  let text = "";
  let value = body;
  for (const part of path) {
    text += Array.isArray(value) ? "[]" : `${text ? "." : ""}${String(part)}`;
    value = value?.[part];
  }
  return { path: text || "(body)", value };
}

function expectedBy(issue) {
  if (issue.errors) return [...new Set(issue.errors.flat().filter((inner) => inner.path.length === 0).map(expectedBy))].join(" or ") || "one of several shapes";
  return issue.expected ?? issue.values?.join(" or ") ?? issue.message;
}

/** The inner parts of a schema that decide which keys it lists: wrappers removed, every branch of a union or an allOf. */
function partsOfSchema(schema) {
  const def = schema.def;
  switch (def.type) {
    case "optional": case "nullable": case "nonoptional": case "default": case "prefault": case "catch": case "readonly":
      return partsOfSchema(def.innerType);
    case "union":
      return def.options.flatMap(partsOfSchema);
    case "intersection":
      return [...partsOfSchema(def.left), ...partsOfSchema(def.right)];
    case "object": case "record": case "array": case "unknown": case "any":
    case "string": case "number": case "boolean": case "null": case "enum": case "literal":
      return [schema];
    default:
      throw new Error(`body-check does not know the zod type "${def.type}". Add it to partsOfSchema().`);
  }
}

/** Keys of `value` that no part of the schema lists, nested ones as "items[].price". A free-form value has none. */
export function unlistedKeys(schema, value) {
  const found = new Set();
  const visit = (schemas, current, path) => {
    if (typeof current !== "object" || current === null) return;
    const parts = schemas.flatMap(partsOfSchema);
    const ofType = (...types) => parts.filter((part) => types.includes(part.def.type));
    if (ofType("unknown", "any").length) return;
    if (Array.isArray(current)) {
      const elements = ofType("array").map((part) => part.def.element);
      if (elements.length) for (const item of current) visit(elements, item, `${path}[]`);
      return;
    }
    const objects = ofType("object");
    const records = ofType("record").map((part) => part.def.valueType);
    if (!objects.length && !records.length) return; // a wrong type, which is an issue and not a key
    for (const [key, inner] of Object.entries(current)) {
      const listed = objects.filter((part) => Object.hasOwn(part.def.shape, key)).map((part) => part.def.shape[key]);
      const name = `${path}${path ? "." : ""}${listed.length || !records.length ? key : "*"}`;
      if (listed.length || records.length) visit([...listed, ...records], inner, name);
      else found.add(name);
    }
  };
  visit([schema], value, "");
  return [...found];
}

/**
 * What a schema says about one body, as the validator sees it (no body counts as {}).
 * `issues`: { path, code, expected, got } with types in place of values. `unlisted`: keys the schema does not know.
 */
export function checkBody(schema, body) {
  const value = body ?? {};
  const result = schema.safeParse(value);
  const issues = result.success ? [] : result.error.issues.map((issue) => {
    const at = readablePath(issue.path, value);
    return { path: at.path, code: issue.code, expected: expectedBy(issue), got: typeOf(at.value) };
  });
  return { ok: result.success, issues, unlisted: unlistedKeys(schema, value) };
}

/** The same for an operation of the spec, by its operationId. `operations` and `schemas` come from the two loaders above. */
export function checkOperation(operationId, body, operations, schemas) {
  const operation = operations.find((candidate) => candidate.operationId === operationId);
  if (!operation) throw new Error(`openapi.yaml has no POST, PUT or PATCH operation "${operationId}".`);
  if (operation.body !== "json") throw new Error(`${operationId} has no JSON body in openapi.yaml.`);
  return checkBody(schemaOf(operation, schemas), body);
}

// ───────── the report ─────────

const isAccepted = (status) => status >= 200 && status < 400;
const bump = (counts, key) => void (counts[key] = (counts[key] ?? 0) + 1);

/** Rows by name, made on first use. */
function table() {
  const rows = new Map();
  return {
    row: (key, start) => rows.get(key) ?? rows.set(key, { ...start, count: 0, statuses: {}, from: {} }).get(key),
    list: () => [...rows.values()].sort((a, b) => `${a.path} ${a.method}`.localeCompare(`${b.path} ${b.method}`)),
  };
}

function add(row, entry) {
  row.count += 1;
  bump(row.statuses, entry.s);
  bump(row.from, entry.f ?? "unknown");
}

/** `lines` are the lines of one or more recordings. Every line ends up in a count, a group or a list. */
export function buildReport(lines, operations, schemas) {
  const totals = { requests: 0, checked: 0, withoutJsonBody: 0, brokenLines: 0 };
  const groups = { a: table(), b: table(), c: table(), d: table(), f: table() };
  const [unmatched, unreadable, undeclared] = [table(), table(), table()];
  const seen = table();

  for (const line of lines) {
    if (!line.trim()) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      totals.brokenLines += 1;
      continue;
    }
    totals.requests += 1;
    const operation = matchOperation(operations, entry.m, entry.u);
    if (!operation) {
      const path = withoutIds(entry.u);
      add(unmatched.row(`${entry.m} ${path}`, { method: entry.m, path }), entry);
      continue;
    }
    const { operationId, method, path, schemaName } = operation;
    const start = { operationId, method, path };
    if (entry.x) {
      add(unreadable.row(operationId, { ...start, reason: entry.x }), entry);
      continue;
    }
    if (operation.body !== "json") {
      totals.withoutJsonBody += 1;
      const keys = operation.body === "none" ? Object.keys(entry.b ?? {}) : [];
      if (keys.length) {
        const row = undeclared.row(operationId, { ...start, keys: {} });
        add(row, entry);
        keys.forEach((key) => bump(row.keys, key));
      }
      continue;
    }

    totals.checked += 1;
    add(seen.row(operationId, start), entry);
    const { ok, issues, unlisted } = checkBody(schemaOf(operation, schemas), entry.b);
    const put = (group, extra) => {
      const row = groups[group].row(operationId, { ...start, schemaName, ...extra });
      add(row, entry);
      return row;
    };
    const putIssues = (group) => {
      const row = put(group, { issues: {} });
      for (const text of new Set(issues.map((i) => `${i.path}: ${i.code}, expected ${i.expected}, got ${i.got}`))) bump(row.issues, text);
      return row;
    };
    if (!ok) putIssues(isAccepted(entry.s) ? "a" : entry.s === 400 ? "c" : "b");
    if (isAccepted(entry.s) && unlisted.length) {
      const row = put("d", { keys: {} });
      unlisted.forEach((key) => bump(row.keys, key));
    }
    if (entry.s === 400 && entry.c === "VALIDATION_ERROR") {
      const row = putIssues("f");
      if (ok) bump(row.issues, "the schema accepts this body; a check in the handler refused it");
    }
  }

  const recorded = new Map(seen.list().map((row) => [row.operationId, row]));
  const neverCalled = operations
    .filter((operation) => operation.body === "json" && !recorded.has(operation.operationId))
    .map(({ operationId, method, path, schemaName }) => ({ operationId, method, path, schemaName }));
  return {
    totals: { ...totals, operationsWithJsonBody: operations.filter((operation) => operation.body === "json").length, operationsRecorded: recorded.size },
    a: groups.a.list(), b: groups.b.list(), c: groups.c.list(), d: groups.d.list(),
    e: neverCalled.sort((x, y) => `${x.path} ${x.method}`.localeCompare(`${y.path} ${y.method}`)),
    f: groups.f.list(),
    // Recorded, but every answer was a refusal, so the recording does not show what a working body looks like.
    neverAccepted: seen.list().filter((row) => !Object.keys(row.statuses).some((status) => isAccepted(Number(status)))),
    unmatched: unmatched.list(),
    unreadable: unreadable.list(),
    undeclared: undeclared.list(),
  };
}

const TITLES = {
  a: "(a) WOULD BREAK: accepted by the server, refused by the schema",
  b: "(b) The answer can change to 400: refused by the schema, answered with another error (a 401 or 403 of a guard stays)",
  c: "(c) Already 400 and refused by the schema: only the message can change",
  d: "(d) Keys the schema does not list, in accepted requests",
  e: "(e) Never recorded",
  f: "(f) Answered 400 VALIDATION_ERROR",
  neverAccepted: "Recorded, but never accepted (no example of a working body)",
  unmatched: "Requests that match no operation",
  unreadable: "Bodies that could not be recorded as JSON, not checked",
  undeclared: "Bodies sent to operations that declare none",
};

export function formatReport(report) {
  const { totals } = report;
  const times = (counts) => Object.entries(counts).map(([name, count]) => `${name} x${count}`).join(", ");
  const out = [
    `${totals.requests} requests: ${totals.checked} checked, to ${totals.operationsRecorded} of the ${totals.operationsWithJsonBody} operations with a JSON body, `
      + `and ${totals.withoutJsonBody} to operations without one`,
    ...(totals.brokenLines ? [`${totals.brokenLines} lines are not JSON and were not checked`] : []),
  ];
  for (const [name, title] of Object.entries(TITLES)) {
    const rows = report[name];
    out.push("", `${title}: ${rows.length || "none"}`);
    for (const row of rows) {
      out.push(`  ${row.method} ${row.path}${row.operationId ? `  ${row.operationId}` : ""}${row.statuses ? `  [${times(row.statuses)}]` : ""}`);
      if (row.reason) out.push(`      ${row.reason}`);
      for (const [text, count] of Object.entries(row.issues ?? {})) out.push(`      ${text}  x${count}`);
      if (row.keys) out.push(`      ${times(row.keys)}`);
      if (row.from && name !== "neverAccepted") out.push(`      from ${times(row.from)}`);
    }
  }
  return out.join("\n");
}

// ───────── command line ─────────

async function main() {
  const { values, positionals } = parseArgs({
    options: { json: { type: "string" }, operation: { type: "string" } },
    allowPositionals: true,
  });
  if (!positionals.length) throw new Error("name a recording, or --operation <operationId> and a file with a JSON body");
  const operations = loadOperations();
  const schemas = await loadSchemas();
  if (values.operation) {
    const body = JSON.parse(readFileSync(positionals[0] === "-" ? 0 : positionals[0], "utf8"));
    const answer = checkOperation(values.operation, body, operations, schemas);
    console.log(JSON.stringify(answer, null, 2));
    return answer.ok ? 0 : 1;
  }
  const report = buildReport(positionals.flatMap((file) => readFileSync(file, "utf8").split("\n")), operations, schemas);
  if (!report.totals.requests) throw new Error("the recording is empty: was body-record.mjs loaded in the process that runs the server?");
  if (values.json) writeFileSync(values.json, `${JSON.stringify(report, null, 2)}\n`);
  console.log(formatReport(report));
  return report.a.length ? 1 : 0;
}

/** True when this file was started with node, false when a test imports it. */
function isStarted() {
  try {
    return realpathSync.native(process.argv[1]) === realpathSync.native(fileURLToPath(import.meta.url));
  } catch {
    return false; // started without a file, such as node --eval
  }
}

if (isStarted()) {
  process.exitCode = await main().catch((err) => {
    console.error(`[body-check] ${err?.message ?? err}`);
    return 2;
  });
}
