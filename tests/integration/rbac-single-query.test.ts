// A user's RBAC roles, role permissions and personal overrides, as resolveUserRbacPermissions() returns them.
// "pin:" tests describe the behaviour from before the lookup became one query; "new:" tests cover the query count.
import crypto from "crypto";
import express from "express";
import request from "supertest";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { db, pool } from "@workspace/db";
import {
  permissionsTable,
  rolePermissionsTable,
  rolesTable,
  userPermissionOverridesTable,
  userRolesTable,
  usersTable,
} from "@workspace/db/schema";
import { eq, inArray } from "drizzle-orm";
import { requirePermission } from "../../artifacts/api-server/src/middleware/auth";
import { resolveUserRbacPermissions } from "../../artifacts/api-server/src/services/rbacService";
import { createUser } from "../security/helpers";

const tag = crypto.randomBytes(4).toString("hex");
const userIds: string[] = [];
const roleIds: string[] = [];
const permissionIds: string[] = [];
let counter = 0;

async function newUser(opts: Parameters<typeof createUser>[0] = {}) {
  const user = await createUser({ systemRole: "EDITOR", allowedModules: ["dashboard"], ...opts });
  userIds.push(user.id);
  return user;
}

/** A permission code no other test uses. Codes are unique, so an existing row (for a real key) is reused and kept. */
async function permission(code = `rsq${tag}.p${++counter}`): Promise<{ id: string; code: string }> {
  const [existing] = await db.select({ id: permissionsTable.id }).from(permissionsTable).where(eq(permissionsTable.code, code));
  if (existing) return { id: existing.id, code };
  const [row] = await db.insert(permissionsTable).values({ code, name: code }).returning({ id: permissionsTable.id });
  permissionIds.push(row.id);
  return { id: row.id, code };
}

async function newRole(permissions: Array<{ id: string; scope?: string }> = [], extra: { deletedAt?: Date } = {}) {
  const [role] = await db
    .insert(rolesTable)
    .values({ name: `RSQ_${tag}_${++counter}`, ...extra })
    .returning({ id: rolesTable.id, name: rolesTable.name });
  roleIds.push(role.id);
  if (permissions.length > 0) {
    await db.insert(rolePermissionsTable).values(permissions.map((p) => ({ roleId: role.id, permissionId: p.id, scope: p.scope })));
  }
  return role;
}

const assign = (userId: string, ...roles: Array<{ id: string }>) =>
  db.insert(userRolesTable).values(roles.map((r) => ({ userId, roleId: r.id })));

const override = (userId: string, permissionId: string, effect?: string, scope?: string) =>
  db.insert(userPermissionOverridesTable).values({ userId, permissionId, effect, scope });

/** The result with sets as sorted lists, so one toEqual covers everything the function returns. */
async function resolved(userId: string) {
  const rbac = await resolveUserRbacPermissions(userId);
  expect(Object.keys(rbac).sort()).toEqual(["denied", "granted", "roleNames", "scopes"]);
  return {
    roleNames: [...rbac.roleNames].sort(),
    granted: [...rbac.granted].sort(),
    denied: [...rbac.denied].sort(),
    scopes: rbac.scopes,
  };
}

/** A one-route app behind the real permission middleware. */
function guarded(userId: string) {
  const app = express();
  app.use((req, _res, next) => {
    (req as unknown as { userId: string }).userId = userId;
    next();
  });
  app.get("/", requirePermission("invoices.view"), (_req, res) => {
    res.json({ ok: true });
  });
  return app;
}

type Query = (...args: unknown[]) => unknown;
const queryText = (arg: unknown): string => (typeof arg === "string" ? arg : String((arg as { text?: unknown }).text));

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  if (userIds.length > 0) await db.delete(usersTable).where(inArray(usersTable.id, userIds));
  if (roleIds.length > 0) await db.delete(rolesTable).where(inArray(rolesTable.id, roleIds));
  if (permissionIds.length > 0) await db.delete(permissionsTable).where(inArray(permissionsTable.id, permissionIds));
});

describe("resolveUserRbacPermissions: roles", () => {
  it("pin: a user without roles or overrides, and an unknown user, get an empty result", async () => {
    const empty = { roleNames: [], granted: [], denied: [], scopes: {} };
    // A role with a permission exists but belongs to someone else.
    const other = await newUser();
    const p = await permission();
    await assign(other.id, await newRole([p]));
    await override(other.id, (await permission()).id, "DENY");

    expect(await resolved((await newUser()).id)).toEqual(empty);
    expect(await resolved(crypto.randomUUID())).toEqual(empty);
  });

  it("pin: a role without permissions is still named and grants nothing", async () => {
    const user = await newUser();
    const role = await newRole();
    await assign(user.id, role);
    expect(await resolved(user.id)).toEqual({ roleNames: [role.name], granted: [], denied: [], scopes: {} });
  });

  it("pin: two roles with several permissions are each named once and their permissions add up", async () => {
    const user = await newUser();
    const [a, b, shared] = [await permission(), await permission(), await permission()];
    const first = await newRole([{ ...a, scope: "OWN" }, { ...shared, scope: "TEAM" }]);
    const second = await newRole([{ ...b, scope: "ASSIGNED" }, { ...shared, scope: "TEAM" }]);
    const bare = await newRole();
    await newRole([await permission()]); // not assigned
    await assign(user.id, first, second, bare);
    expect(await resolved(user.id)).toEqual({
      roleNames: [first.name, second.name, bare.name].sort(),
      granted: [a.code, b.code, shared.code].sort(),
      denied: [],
      scopes: { [a.code]: "OWN", [b.code]: "ASSIGNED", [shared.code]: "TEAM" },
    });
  });

  it("pin: an empty scope means ORG, for a role permission and for an override", async () => {
    const user = await newUser();
    const [a, b, c] = [await permission(), await permission(), await permission()];
    await assign(user.id, await newRole([{ ...a, scope: "" }, b]));
    await override(user.id, c.id, "ALLOW", "");
    expect((await resolved(user.id)).scopes).toEqual({ [a.code]: "ORG", [b.code]: "ORG", [c.code]: "ORG" });
  });

  it("pin: deleted_at on a role or a permission is not looked at", async () => {
    const user = await newUser();
    const [a, b] = [await permission(), await permission()];
    await db.update(permissionsTable).set({ deletedAt: new Date() }).where(inArray(permissionsTable.id, [a.id, b.id]));
    const role = await newRole([a], { deletedAt: new Date() });
    await assign(user.id, role);
    await override(user.id, b.id, "ALLOW");
    const rbac = await resolved(user.id);
    expect(rbac.roleNames).toEqual([role.name]);
    expect(rbac.granted).toEqual([a.code, b.code].sort());
  });

  it("pin: a permission whose code is empty text is kept, not treated as missing", async () => {
    const user = await newUser();
    const blank = await permission("");
    await assign(user.id, await newRole([{ ...blank, scope: "OWN" }]));
    expect(await resolved(user.id)).toMatchObject({ granted: [""], scopes: { "": "OWN" } });
  });
});

describe("resolveUserRbacPermissions: overrides", () => {
  it("pin: ALLOW without a role grants with its scope", async () => {
    const user = await newUser();
    const p = await permission();
    await override(user.id, p.id, "ALLOW", "DEPARTMENT");
    expect(await resolved(user.id)).toEqual({ roleNames: [], granted: [p.code], denied: [], scopes: { [p.code]: "DEPARTMENT" } });
  });

  it("pin: the scope of an ALLOW override replaces the scope of the role", async () => {
    const user = await newUser();
    const p = await permission();
    // The override is stored first: the result must not follow the order in which rows were written.
    await override(user.id, p.id, "ALLOW", "OWN");
    await assign(user.id, await newRole([{ ...p, scope: "TEAM" }]));
    expect(await resolved(user.id)).toMatchObject({ granted: [p.code], denied: [], scopes: { [p.code]: "OWN" } });
  });

  it("pin: DENY removes what any role grants, and the role's scope entry stays", async () => {
    const user = await newUser();
    const [denied, kept] = [await permission(), await permission()];
    await override(user.id, denied.id, "DENY", "OWN");
    const roles = [await newRole([{ ...denied, scope: "TEAM" }, kept]), await newRole([{ ...denied, scope: "TEAM" }])];
    await assign(user.id, ...roles);
    expect(await resolved(user.id)).toEqual({
      roleNames: roles.map((r) => r.name).sort(),
      granted: [kept.code],
      denied: [denied.code],
      scopes: { [denied.code]: "TEAM", [kept.code]: "ORG" },
    });
  });

  it("pin: DENY without a grant is reported as denied and adds no scope", async () => {
    const user = await newUser();
    const p = await permission();
    await override(user.id, p.id, "DENY", "OWN");
    expect(await resolved(user.id)).toEqual({ roleNames: [], granted: [], denied: [p.code], scopes: {} });
  });

  it("pin: only the exact text DENY denies; any other effect grants", async () => {
    const user = await newUser();
    const p = await permission();
    await override(user.id, p.id, "deny");
    expect(await resolved(user.id)).toMatchObject({ granted: [p.code], denied: [] });
  });
});

describe("resolveUserRbacPermissions: old spellings", () => {
  it("pin: a role grant in the old spelling is returned under the current key", async () => {
    const user = await newUser();
    await assign(user.id, await newRole([{ ...(await permission("purchaseOrders.edit")), scope: "OWN" }]));
    expect(await resolved(user.id)).toMatchObject({ granted: ["purchase_orders.edit"], scopes: { "purchase_orders.edit": "OWN" } });
  });

  it("pin: a DENY in either spelling removes a role grant in the other", async () => {
    const [current, old] = [await permission("leave.approve"), await permission("leaves.approve")];
    for (const [grant, deny] of [[current, old], [old, current]]) {
      const user = await newUser();
      await assign(user.id, await newRole([grant]));
      await override(user.id, deny.id, "DENY");
      expect(await resolved(user.id)).toMatchObject({ granted: [], denied: ["leave.approve"] });
    }
  });

  it("pin: ALLOW and DENY for two spellings of one key: the key is always in denied, so the request is refused", async () => {
    const [current, old] = [await permission("invoices.view"), await permission("invoices.view ")];
    for (const [allow, deny] of [[current, old], [old, current]]) {
      const user = await newUser();
      await override(user.id, allow.id, "ALLOW");
      await override(user.id, deny.id, "DENY");
      expect((await resolved(user.id)).denied).toEqual(["invoices.view"]);
      expect((await request(guarded(user.id)).get("/")).status).toBe(403);
    }
  });
});

describe("the permission middleware on top of it", () => {
  it("pin: a role grant opens the route, a DENY closes it again, a module grant can be denied too", async () => {
    const p = await permission("invoices.view");
    const user = await newUser();
    expect((await request(guarded(user.id)).get("/")).status).toBe(403);
    await assign(user.id, await newRole([p]));
    expect((await request(guarded(user.id)).get("/")).status).toBe(200);
    await override(user.id, p.id, "DENY");
    expect((await request(guarded(user.id)).get("/")).status).toBe(403);

    const byModule = await newUser({ allowedModules: ["invoices"] });
    expect((await request(guarded(byModule.id)).get("/")).status).toBe(200);
    await override(byModule.id, p.id, "DENY");
    expect((await request(guarded(byModule.id)).get("/")).status).toBe(403);
  });

  it.each(["user_roles", "user_permission_overrides"])(
    "pin: when the read of %s fails, the function throws and the request is refused with 503",
    async (table) => {
      // The module alone would open the route, so anything but 503 means the failure was swallowed.
      const user = await newUser({ allowedModules: ["invoices"] });
      const original = pool.query.bind(pool) as unknown as Query;
      vi.spyOn(pool as unknown as { query: Query }, "query").mockImplementation((...args) =>
        queryText(args[0]).includes(`"${table}"`) ? Promise.reject(new Error("simulated outage")) : original(...args),
      );
      await expect(resolveUserRbacPermissions(user.id)).rejects.toThrow();
      expect((await request(guarded(user.id)).get("/")).status).toBe(503);
    },
  );
});

describe("one query", () => {
  /** The SQL text of every pool.query call made while `run` runs. */
  async function queriesOf(run: () => Promise<unknown>): Promise<string[]> {
    const spy = vi.spyOn(pool as unknown as { query: Query }, "query");
    await run();
    const texts = spy.mock.calls.map((call) => queryText(call[0]));
    spy.mockRestore();
    return texts;
  }

  it("new: a lookup is exactly one query, with and without roles and overrides", async () => {
    const plain = await newUser();
    const busy = await newUser();
    const [a, b] = [await permission(), await permission()];
    await assign(busy.id, await newRole([a, b]), await newRole());
    await override(busy.id, b.id, "DENY");
    for (const user of [plain, busy]) {
      expect(await queriesOf(() => resolveUserRbacPermissions(user.id))).toHaveLength(1);
    }
    expect(await resolved(busy.id)).toMatchObject({ granted: [a.code], denied: [b.code] });
  });

  it("new: a guarded request reads the RBAC tables once and the user once", async () => {
    const user = await newUser({ allowedModules: ["invoices"] });
    const texts = await queriesOf(() => request(guarded(user.id)).get("/").expect(200));
    expect(texts).toHaveLength(2);
    expect(texts.filter((text) => text.includes('"user_roles"'))).toHaveLength(1);
  });

  it("new: when two roles give one permission different scopes, the role with the higher id decides", async () => {
    const user = await newUser();
    const p = await permission();
    const [low, high] = [await newRole(), await newRole()].sort((x, y) => (x.id < y.id ? -1 : 1));
    // Written in the opposite order, so the answer cannot come from the order of insertion.
    await db.insert(rolePermissionsTable).values({ roleId: high.id, permissionId: p.id, scope: "OWN" });
    await db.insert(rolePermissionsTable).values({ roleId: low.id, permissionId: p.id, scope: "TEAM" });
    await assign(user.id, high);
    await assign(user.id, low);
    expect((await resolved(user.id)).scopes).toEqual({ [p.code]: "OWN" });
  });
});
