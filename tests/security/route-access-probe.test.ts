// Calls the routes of the route access table and checks that the refusals really happen. That the table matches the
// guards in the code is checked without a database in tests/unit/route-access.test.ts.
import crypto from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { eq, inArray } from "drizzle-orm";
import { db } from "@workspace/db";
import { permissionsTable, userPermissionOverridesTable, usersTable } from "@workspace/db/schema";
import { DEFAULT_EMPLOYEE_PERMISSIONS } from "@workspace/permissions";
import app from "../../artifacts/api-server/src/app";
import { ROUTE_ACCESS, type RouteAccess, type RouteNeed } from "../../artifacts/api-server/src/authz/routeTable";
import { getTestAdmin } from "../test-helper";
import { bearer, createUser, type SeededUser } from "./helpers";

type Method = "get" | "post" | "put" | "patch" | "delete";

const LINES = Object.entries(ROUTE_ACCESS);
const LOOP_TIMEOUT = 180_000;

/** What the bare employee lacks on this line. It passes none of the role checks. Empty: this account may use the route. */
function missingNeeds(line: RouteAccess): RouteNeed[] {
  if ("access" in line) return [];
  return line.needs.filter((need) => {
    if (typeof need !== "string" && "check" in need) return true;
    return !(typeof need === "string" ? [need] : need.any).some((permission) => DEFAULT_EMPLOYEE_PERMISSIONS.includes(permission));
  });
}

/** Calls "METHOD /path/:param" with a random id for each parameter and, for a write, an empty body. */
async function call(key: string, token?: string) {
  const [method, address] = key.split(" ");
  const url = `/api${address.replace(/:\w+/g, () => crypto.randomUUID())}`;
  const req = request(app)[method.toLowerCase() as Method](url).set(token ? bearer(token) : {});
  return method === "GET" ? req : req.send({});
}

const messageOf = (res: { body: { error?: { message?: string } } }) => String(res.body?.error?.message ?? "");

let employee: SeededUser;
const userIds: string[] = [];
let addedPermissionId: string | undefined;

async function newUser() {
  const user = await createUser({ systemRole: "EDITOR", allowedModules: [], name: "Route Probe User" });
  userIds.push(user.id);
  return user;
}

beforeAll(async () => {
  // When a guard is missing, the handler behind it runs. It must not reach an outside service (Telegram, WhatsApp, AI).
  vi.stubGlobal("fetch", async () => { throw new Error("no outside calls in this test"); });
  employee = await newUser();
});

afterAll(async () => {
  vi.unstubAllGlobals();
  if (userIds.length) await db.delete(usersTable).where(inArray(usersTable.id, userIds)); // their overrides go with them
  if (addedPermissionId) await db.delete(permissionsTable).where(eq(permissionsTable.id, addedPermissionId));
});

describe("route access table: the refusals happen", () => {
  it("answers 401 without sign-in on every route that is not public", async () => {
    const keys = LINES.filter(([, line]) => !("access" in line && line.access === "public")).map(([key]) => key);
    expect(keys.length).toBeGreaterThan(300);
    const wrong: string[] = [];
    for (const key of keys) {
      const res = await call(key);
      if (res.status !== 401) wrong.push(`${key}: ${res.status} ${messageOf(res)}`);
    }
    expect(wrong, `routes that did not answer 401 without sign-in:\n${wrong.join("\n")}\n`).toEqual([]);
  }, LOOP_TIMEOUT);

  // Only lines this account may NOT use are called: the others, such as DELETE /notifications/clear-all, would really run.
  it("answers 403 to an employee without modules on every route that needs more", async () => {
    const lines = LINES.map(([key, line]) => ({ key, missing: missingNeeds(line) })).filter(({ missing }) => missing.length > 0);
    expect(lines.length).toBeGreaterThan(200);
    const wrong: string[] = [];
    for (const { key, missing } of lines) {
      const res = await call(key, employee.token);
      const message = messageOf(res);
      // Many handlers refuse with 403 too. Where only permissions are missing, the text must name one of them, so the guard answered.
      const byGuard = missing.some((need) => typeof need !== "string" && "check" in need)
        || (message.startsWith("Forbidden: Missing required permission")
          && missing.some((need) => (typeof need === "string" ? [need] : "any" in need ? need.any : []).every((permission) => message.includes(permission))));
      if (res.status !== 403 || !byGuard) wrong.push(`${key}: ${res.status} ${message}`);
    }
    expect(wrong, `routes that did not refuse the employee with 403 from the guard:\n${wrong.join("\n")}\n`).toEqual([]);
  }, LOOP_TIMEOUT);

  it("answers 403, not 404, to an employee on an unknown /ai-ops address", async () => {
    const { token: adminToken } = await getTestAdmin();
    expect((await call("GET /ai-ops/no-such-route")).status).toBe(401);
    expect((await call("GET /ai-ops/no-such-route", employee.token)).status).toBe(403);
    expect((await call("GET /ai-ops/no-such-route", adminToken)).status).toBe(404);
  });

  it("lets accounts through that meet the needs", async () => {
    const { token: adminToken } = await getTestAdmin();
    // Not GET /ai-ops/status: it contacts the AI server.
    expect((await call("GET /ai-ops/rules", adminToken)).status).toBe(200);
    expect((await call("GET /notifications", employee.token)).status).toBe(200);
  });
});

describe("rules inside handlers, behind a permission the caller has", () => {
  it("only a task manager sends the daily tasks briefing", async () => {
    const res = await call("POST /tasks/notify-daily-summary", employee.token);
    expect([res.status, messageOf(res)]).toEqual([403, "Forbidden: Only managers can send the daily tasks briefing"]);
  });

  it("an employee cannot open another person's payslip", async () => {
    const { id: adminId } = await getTestAdmin();
    for (const page of ["payslip", "payslip-pdf"]) {
      const res = await call(`GET /payroll/${adminId}/${page}`, employee.token);
      expect([res.status, messageOf(res)], page).toEqual([403, "Forbidden: You can only view your own payslip"]);
    }
  });

  it("projects.view without the Projects module does not decide project requests", async () => {
    const viewer = await newUser();
    const code = "projects.view";
    const [added] = await db.insert(permissionsTable).values({ code, name: code, module: "projects", action: "view" })
      .onConflictDoNothing({ target: permissionsTable.code }).returning({ id: permissionsTable.id });
    addedPermissionId = added?.id;
    const [permission] = await db.select({ id: permissionsTable.id }).from(permissionsTable).where(eq(permissionsTable.code, code));
    await db.insert(userPermissionOverridesTable).values({ userId: viewer.id, permissionId: permission.id, effect: "ALLOW" });

    // A valid body: the body is checked before this rule, which sits inside the handler.
    const res = await request(app).patch(`/api/projects/requests/${crypto.randomUUID()}/status`).set(bearer(viewer.token)).send({ status: "APPROVED" });
    expect([res.status, messageOf(res)]).toEqual([403, "Forbidden: Only administrators can approve or reject project requests"]);
  });
});
