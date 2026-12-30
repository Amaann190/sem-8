// Nobody can give out, or take over, access they do not have themselves (docs/decisions.md, Record 38).
// The caller in most tests is an ordinary employee whose only extra is the Team module.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import crypto from "node:crypto";
import request from "supertest";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  permissionsTable, rolePermissionsTable, rolesTable, userPermissionOverridesTable, userRolesTable, usersTable,
} from "@workspace/db/schema";
import app from "../../artifacts/api-server/src/app";
import { ensureRbacSeeded } from "../../artifacts/api-server/src/services/rbacService";
import { ensureStandardRoles } from "../../artifacts/api-server/src/services/userService";
import { API_ORIGIN_HEADERS, bearer, createRoot, createUser, type SeededUser } from "./helpers";

const tag = crypto.randomBytes(3).toString("hex").toUpperCase();
const PAYROLL_ROLE = `BOOKKEEPER_${tag}`; // more than the caller holds
const TASK_ROLE = `TASK_VIEWER_${tag}`; // only what every employee holds
const TEAM_ROLE = `RECRUITER_${tag}`; // users.manage: the caller holds it, but only a Super Admin hands it out
const roleIds = new Map<string, string>();

let root: SeededUser;
let team: SeededUser;

const permissionId = async (code: string) =>
  (await db.select({ id: permissionsTable.id }).from(permissionsTable).where(eq(permissionsTable.code, code)))[0].id;
const setUser = (id: string, values: Partial<typeof usersTable.$inferInsert>) => db.update(usersTable).set(values).where(eq(usersTable.id, id));
const userRow = async (id: string) => (await db.select().from(usersTable).where(eq(usersTable.id, id)))[0];
const giveRole = (userId: string, role: string) => db.insert(userRolesTable).values({ userId, roleId: roleIds.get(role)! });
const rolesOf = async (userId: string) =>
  (await db.select({ id: userRolesTable.roleId }).from(userRolesTable).where(eq(userRolesTable.userId, userId))).map((r) => r.id);
const override = async (userId: string, code: string, effect: "ALLOW" | "DENY") =>
  db.insert(userPermissionOverridesTable).values({ userId, permissionId: await permissionId(code), effect });

const create = (who: SeededUser, body: object) =>
  request(app).post("/api/users").set(bearer(who.token)).send({ name: "Takeover Probe", password: "Sup3r-Secret-1!", ...body });
const edit = (who: SeededUser, id: string, body: object) => request(app).patch(`/api/users/${id}`).set(bearer(who.token)).send(body);
const reset = (who: SeededUser, id: string) =>
  request(app).post(`/api/users/${id}/reset-password`).set(bearer(who.token)).set(API_ORIGIN_HEADERS).send({});
const newEmail = () => `takeover-${crypto.randomBytes(5).toString("hex")}@agencyos.test`;

beforeAll(async () => {
  await ensureRbacSeeded();
  await ensureStandardRoles();
  for (const [name, codes] of [[PAYROLL_ROLE, ["payroll.manage"]], [TASK_ROLE, ["tasks.view"]], [TEAM_ROLE, ["users.manage"]]] as const) {
    const [role] = await db.insert(rolesTable).values({ name }).returning({ id: rolesTable.id });
    roleIds.set(name, role.id);
    for (const code of codes) await db.insert(rolePermissionsTable).values({ roleId: role.id, permissionId: await permissionId(code) });
  }
  root = await createRoot();
  team = await createUser({ allowedModules: ["team"] });
});

afterAll(async () => {
  const ids = [...roleIds.values()];
  await db.delete(userRolesTable).where(inArray(userRolesTable.roleId, ids));
  await db.delete(rolePermissionsTable).where(inArray(rolePermissionsTable.roleId, ids));
  await db.delete(rolesTable).where(inArray(rolesTable.id, ids));
});

describe("security: a role brings its permissions, so giving the role is giving them", () => {
  it.each(["systemRole", "role"])("an account cannot be created with a role that can do more than the caller (%s)", async (key) => {
    const email = newEmail();
    const res = await create(team, { email, [key]: PAYROLL_ROLE.toLowerCase() });
    expect(res.status).toBe(403);
    expect(res.body.error.message).toContain("payroll.manage");
    expect(await db.select().from(usersTable).where(eq(usersTable.email, email))).toEqual([]);
  });

  it("a role within the caller's own access is fine, and a Super Admin can give any role", async () => {
    const plain = await create(team, { email: newEmail(), systemRole: TASK_ROLE });
    expect([plain.status, plain.body.systemRole]).toEqual([201, TASK_ROLE]);
    expect((await create(team, { email: newEmail(), systemRole: "VIDEO_EDITOR" })).status).toBe(201);
    expect((await create(root, { email: newEmail(), systemRole: PAYROLL_ROLE })).status).toBe(201);
  });

  it("the right to manage people is handed out by a Super Admin only, also by someone who holds it", async () => {
    expect((await create(team, { email: newEmail(), systemRole: TEAM_ROLE })).status).toBe(403);
  });

  it("the role that is used when none is named follows the same rule", async () => {
    const [member] = await db.insert(rolesTable).values({ name: "TEAM_MEMBER" }).onConflictDoUpdate({ target: rolesTable.name, set: { name: "TEAM_MEMBER" } }).returning();
    const grant = { roleId: member.id, permissionId: await permissionId("invoices.view") };
    await db.insert(rolePermissionsTable).values(grant);
    try {
      expect((await create(team, { email: newEmail() })).status).toBe(403);
    } finally {
      await db.delete(rolePermissionsTable).where(and(eq(rolePermissionsTable.roleId, grant.roleId), eq(rolePermissionsTable.permissionId, grant.permissionId)));
    }
    expect((await create(team, { email: newEmail() })).status).toBe(201);
  });

  it("an existing account cannot be moved to such a role, unless it has that role already", async () => {
    const target = await createUser();
    for (const key of ["systemRole", "role"]) expect((await edit(team, target.id, { [key]: PAYROLL_ROLE })).status).toBe(403);
    expect((await userRow(target.id)).systemRole).toBe("EDITOR");
    expect(await rolesOf(target.id)).toEqual([]);

    expect((await edit(team, target.id, { systemRole: TASK_ROLE })).status).toBe(200);
    expect(await rolesOf(target.id)).toEqual([roleIds.get(TASK_ROLE)]);

    const holder = await createUser();
    await giveRole(holder.id, PAYROLL_ROLE);
    expect((await edit(team, holder.id, { systemRole: PAYROLL_ROLE })).status).toBe(200);
    expect((await edit(root, target.id, { systemRole: PAYROLL_ROLE })).status).toBe(200);
  });

  it("an edit that leaves the role alone does not bring back a role that a Super Admin took away", async () => {
    const target = await createUser({ systemRole: PAYROLL_ROLE });
    expect((await edit(team, target.id, { name: "Renamed", systemRole: PAYROLL_ROLE })).status).toBe(200);
    expect(await rolesOf(target.id)).toEqual([]);
    expect((await edit(team, team.id, { name: "Renamed too" })).status).toBe(200);
  });
});

describe("security: nobody takes over an account that can do more than they can", () => {
  // Each case is an account with one thing that the caller does not have.
  const stronger: Array<[string, (id: string) => Promise<unknown>]> = [
    ["the Finance module", (id) => setUser(id, { allowedModules: ["finance"], systemRole: "FINANCE_EXECUTIVE", role: "FINANCE_EXECUTIVE" })],
    ["an extra role with payroll rights", (id) => giveRole(id, PAYROLL_ROLE)],
    ["a personal permission", (id) => override(id, "invoices.view", "ALLOW")],
    ["\"view all clients\"", (id) => setUser(id, { viewAllClients: true })],
    // This switch adds no permission key, but lets a person approve overtime (lib/overtimeAccess.ts).
    ["the Attendance module", (id) => setUser(id, { allowedModules: ["attendance"] })],
    // Nor does this one, but it opens the files on other people's leave requests (routes/attachments.ts).
    ["the Leaves module", (id) => setUser(id, { allowedModules: ["leaves"] })],
  ];

  it.each(stronger)("the password of an account with %s cannot be reset, nor its email changed", async (_name, strengthen) => {
    const target = await createUser();
    await strengthen(target.id);
    const before = await userRow(target.id);

    const res = await reset(team, target.id);
    expect(res.status).toBe(403);
    expect(res.body.temporaryPassword).toBeUndefined();
    expect((await edit(team, target.id, { email: newEmail() })).status).toBe(403);

    const after = await userRow(target.id);
    expect([after.password, after.tokenVersion, after.email]).toEqual([before.password, before.tokenVersion, before.email]);
    expect((await request(app).get("/api/auth/me").set(bearer(target.token))).status).toBe(200);

    // Other details can still be corrected, and a Super Admin can do all of it.
    expect((await edit(team, target.id, { department: "Accounts" })).status).toBe(200);
    expect((await edit(root, target.id, { email: newEmail() })).status).toBe(200);
    expect((await reset(root, target.id)).status).toBe(200);
  });

  it("an account within the caller's own access can be reset and gets a new email", async () => {
    const plain = await createUser({ allowedModules: ["dashboard"] });
    expect((await edit(team, plain.id, { email: newEmail() })).status).toBe(200);
    const res = await reset(team, plain.id);
    expect([res.status, typeof res.body.temporaryPassword]).toEqual([200, "string"]);
  });

  it("what counts is what the account may really do: a denied permission is not a right", async () => {
    const target = await createUser();
    await giveRole(target.id, PAYROLL_ROLE);
    await override(target.id, "payroll.manage", "DENY");
    expect((await reset(team, target.id)).status).toBe(200);
  });

  it("someone with the same module can reset the account, and one without it cannot, also as a manager or delegated admin", async () => {
    const finance = async () => createUser({ systemRole: "FINANCE_EXECUTIVE", allowedModules: ["invoices"] });
    const peer = await createUser({ allowedModules: ["team", "finance"] }); // Finance includes Invoices
    const manager = await createUser({ systemRole: "MANAGER", allowedModules: ["team"] });
    const delegated = await createUser({ allowedModules: ["team"] });
    await setUser(delegated.id, { isDelegatedAdmin: true });

    expect((await reset(peer, (await finance()).id)).status).toBe(200);
    expect((await reset(manager, (await finance()).id)).status).toBe(403);
    expect((await reset(delegated, (await finance()).id)).status).toBe(403);
    // A manager works with every project, client and task, so these modules are not beyond them.
    const developer = await createUser({ allowedModules: ["projects", "tasks"] });
    expect((await reset(manager, developer.id)).status).toBe(200);
  });

  it("your own email is still yours to change", async () => {
    const self = await createUser({ allowedModules: ["team", "finance"] });
    expect((await edit(self, self.id, { email: newEmail() })).status).toBe(200);
  });
});
