// Every API route has a line in the route access table, every line has a route, and both say the same about who may call it.
// Run: npx vitest run --config vitest.unit.config.ts tests/unit/route-access.test.ts
import { beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import type { Permission } from "@workspace/permissions";
import { ROUTE_ACCESS, type RouteAccess, type RouteNeed } from "../../artifacts/api-server/src/authz/routeTable";
import type { CheckName } from "../../artifacts/api-server/src/middleware/guardMeta";
import { collectRoutes, tableLine, type RouteWalk, type WalkedRoute } from "../helpers/route-walker";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const API_SRC = path.join(ROOT, "artifacts/api-server/src");

type Table = Readonly<Record<string, RouteAccess>>;

const anyOf = (permissions: readonly string[]) =>
  permissions.length === 1 ? permissions[0] : `any of ${[...permissions].sort().join(", ")}`;
const inWords = (rules: string[]) => [...new Set(rules)].sort().join(" + ") || "public";

/** What the table says, in words that can be compared with the guards. The order never matters. */
function tableRules(line: RouteAccess): string {
  if ("access" in line) return line.access;
  const needs: readonly RouteNeed[] = line.needs;
  // The type forbids it too. A route that needs nothing more must say "signed-in" and give a reason.
  if (needs.length === 0) return 'empty needs (write access: "signed-in" and a why)';
  return inWords([
    "signed-in",
    ...needs.map((need) => (typeof need === "string" ? need : "any" in need ? anyOf(need.any) : `check ${need.check}`)),
  ]);
}

/** What the middleware on the route enforces, in the same words. */
function codeRules(route: WalkedRoute): string {
  return inWords(route.guards.flatMap((guard) =>
    guard.kind === "auth" ? ["signed-in"]
    : guard.kind === "permission" ? [anyOf(guard.anyOf)]
    : guard.kind === "check" ? [`check ${guard.name}`]
    : []));
}

/** Every difference between the routes and the table, each as one readable text. */
function differences(routes: WalkedRoute[], table: Table): string[] {
  const keys = new Set(routes.map((route) => route.key));
  return [
    ...routes.flatMap((route) => {
      if (!Object.hasOwn(table, route.key)) {
        return [`${route.key} has no line. Check that this is the guard you meant, then add:\n  ${tableLine(route)}`];
      }
      const [said, found] = [tableRules(table[route.key]), codeRules(route)];
      return said === found ? [] : [`${route.key} differs.\n  table: ${said}\n  code:  ${found}`];
    }),
    ...Object.keys(table).filter((key) => !keys.has(key)).map((key) => `${key} has a line but no route. Remove the line, or put the route back.`),
  ];
}

/** Lines that must give a reason and do not. */
function withoutReason(table: Table): string[] {
  return Object.entries(table).filter(([key, line]) => {
    if (line.why?.trim()) return false;
    if ("access" in line) return true;
    return !key.startsWith("GET ") && line.needs.every((need) =>
      typeof need === "string" ? need.endsWith(".view") : "any" in need && need.any.every((permission) => permission.endsWith(".view")));
  }).map(([key]) => key);
}

let walk: RouteWalk;
beforeAll(async () => {
  const { default: app } = await import("../../artifacts/api-server/src/app");
  walk = collectRoutes(app);
}, 180_000); // importing the whole app is slow on a busy machine

describe("route access table", () => {
  it("has one line for each route, with the guards that are in the code", () => {
    const found = differences(walk.routes, ROUTE_ACCESS);
    expect(found, `artifacts/api-server/src/authz/routeTable.ts and the routes differ:\n${found.join("\n")}\n`).toEqual([]);
  });

  it("gives a reason for public and signed-in routes, and for writes that need only a .view permission", () => {
    const found = withoutReason(ROUTE_ACCESS);
    expect(found, `lines without "why" (name the rule in the handler, or say "no further rule"):\n${found.join("\n")}`).toEqual([]);
  });

  it("has the same public routes as openapi.yaml", () => {
    const spec = parse(fs.readFileSync(path.join(ROOT, "lib/api-spec/openapi.yaml"), "utf8")) as {
      paths: Record<string, Record<string, { security?: unknown[] }>>;
    };
    const inSpec = Object.entries(spec.paths).flatMap(([address, item]) =>
      Object.entries(item)
        .filter(([, operation]) => Array.isArray(operation?.security) && operation.security.length === 0)
        .map(([method]) => `${method.toUpperCase()} ${address.replace(/\{(\w+)\}/g, ":$1")}`));
    // The health route has two names under /api; the spec uses the second.
    const inTable = walk.routes
      .filter((route) => Object.hasOwn(ROUTE_ACCESS, route.key) && tableRules(ROUTE_ACCESS[route.key]) === "public")
      .map((route) => [route.key, ...route.aliases.map((alias) => `${route.method} ${alias.replace(/^\/api(?=\/)/, "")}`)]
        .find((name) => inSpec.includes(name)) ?? route.key);
    expect(inTable.sort()).toEqual(inSpec.sort());
  });

  it("covers the whole API, and no route hides another", () => {
    expect(walk.routes.length).toBeGreaterThan(300);
    // app.ts serves the files before the API router is reached; the second registration never runs.
    expect(walk.shadowed.map((route) => `${route.key} hidden by ${route.shadowedBy}`)).toEqual([
      "GET /uploads/:filename hidden by GET /uploads/:filename",
    ]);
  });

  it("reaches every route under /api/v1 too, except the shared client pages", () => {
    const without = walk.routes.filter((route) => !route.aliases.some((alias) => alias.startsWith("/api/v1/"))).map((route) => route.key);
    expect(without.filter((key) => !/ \/public\//.test(key))).toEqual([]);
  });

  it("is not imported by the running server", () => {
    const importers = (fs.readdirSync(API_SRC, { recursive: true }) as string[])
      .filter((file) => file.endsWith(".ts") && /["'][^"']*\/routeTable(\.js|\.ts)?["']/.test(fs.readFileSync(path.join(API_SRC, file), "utf8")));
    expect(importers).toEqual([]);
  });
});

describe("the comparison itself, with a wrong table", () => {
  // Made-up routes and a table that matches them, so that a real difference fails only the test above that names it.
  const route = (key: string, ...guards: WalkedRoute["guards"]): WalkedRoute => {
    const [method, address] = key.split(" ");
    return { key, method, path: address, guards, aliases: [] };
  };
  const signedIn = { kind: "auth" } as const;
  const permission = (...anyOf: Permission[]) => ({ kind: "permission", anyOf }) as const;
  const check = (name: CheckName) => ({ kind: "check", name }) as const;

  const routes = [
    route("GET /open"),
    route("GET /me", signedIn),
    route("PATCH /clients/:id", signedIn, permission("clients.edit"), { kind: "helper", name: "validate" }),
    route("GET /contracts", signedIn, permission("clients.view"), permission("invoices.view")),
    route("GET /snapshots", signedIn, permission("reports.view", "content.view")),
    route("GET /runs", signedIn, permission("attendance.view"), check("payrollManager")),
    route("GET /rules", signedIn, check("aiManager")),
  ];
  const right: Table = {
    "GET /open": { access: "public", why: "x" },
    "GET /me": { access: "signed-in", why: "x" },
    "PATCH /clients/:id": { needs: ["clients.edit"] },
    "GET /contracts": { needs: ["clients.view", "invoices.view"] },
    "GET /snapshots": { needs: [{ any: ["reports.view", "content.view"] }] },
    "GET /runs": { needs: ["attendance.view", { check: "payrollManager" }] },
    "GET /rules": { needs: [{ check: "aiManager" }] },
  };

  it("reports nothing when both say the same", () => {
    expect(differences(routes, right)).toEqual([]);
  });

  it("reports a route without a line and prints the line to add", () => {
    const { "PATCH /clients/:id": _removed, ...table } = right;
    expect(differences(routes, table)).toEqual([
      'PATCH /clients/:id has no line. Check that this is the guard you meant, then add:\n  "PATCH /clients/:id": { needs: ["clients.edit"] },',
    ]);
  });

  it("reports a line without a route", () => {
    expect(differences(routes, { ...right, "GET /nowhere": { needs: ["clients.view"] } })).toEqual([
      "GET /nowhere has a line but no route. Remove the line, or put the route back.",
    ]);
  });

  it.each<[string, string, RouteAccess]>([
    ["another permission", "PATCH /clients/:id", { needs: ["clients.view"] }],
    ["one permission too few", "GET /contracts", { needs: ["clients.view"] }],
    ["one permission too many", "PATCH /clients/:id", { needs: ["clients.edit", "invoices.view"] }],
    ["all instead of one of several", "GET /snapshots", { needs: ["reports.view", "content.view"] }],
    ["a missing check", "GET /runs", { needs: ["attendance.view"] }],
    ["another check", "GET /runs", { needs: ["attendance.view", { check: "root" }] }],
    ["signed-in instead of a check", "GET /rules", { access: "signed-in", why: "x" }],
    ["public instead of signed-in", "GET /me", { access: "public", why: "x" }],
    ["signed-in instead of public", "GET /open", { access: "signed-in", why: "x" }],
    ["an empty list of needs instead of signed-in", "GET /me", { needs: [] } as unknown as RouteAccess],
  ])("reports %s", (_what, key, line) => {
    const found = differences(routes, { ...right, [key]: line });
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(`${key} differs.`);
  });

  it("does not mind the order", () => {
    expect(differences(routes, {
      ...right,
      "GET /contracts": { needs: ["invoices.view", "clients.view"] },
      "GET /snapshots": { needs: [{ any: ["content.view", "reports.view"] }] },
    })).toEqual([]);
  });

  it("asks for a reason where one is needed, and only there", () => {
    expect(withoutReason({
      "GET /a": { access: "signed-in", why: " " },
      "POST /b": { needs: ["content.view"] },
      "POST /c": { needs: [{ any: ["expenses.view", "invoices.view"] }] },
      "GET /d": { needs: ["content.view"] },
      "POST /e": { needs: ["content.edit"] },
      "POST /f": { needs: ["reports.view", { check: "dailyOpsManager" }] },
    })).toEqual(["GET /a", "POST /b", "POST /c"]);
  });
});
