import { describe, expect, it } from "vitest";
import request from "supertest";
import { eq } from "drizzle-orm";
import { db } from "@workspace/db";
import { usersTable } from "@workspace/db/schema";
import app from "../../artifacts/api-server/src/app";
import { bearer, createRoot, createUser } from "./helpers";

// A non-root manager that holds users.manage (team module) and is not a delegated admin.
const makeTeamManager = () =>
  createUser({ systemRole: "MANAGER", role: "MANAGER", allowedModules: ["team"] });

describe("security: users (4.2, 4.6)", () => {
  it("PATCH /users cannot set systemRole/role SUPER_ADMIN without root", async () => {
    const manager = await makeTeamManager();
    const victim = await createUser();
    for (const body of [{ systemRole: "SUPER_ADMIN" }, { role: "SUPER_ADMIN" }, { systemRole: "super_admin" }]) {
      const res = await request(app).patch(`/api/users/${victim.id}`).set(bearer(manager.token)).send(body);
      expect(res.status, JSON.stringify(body)).toBeGreaterThanOrEqual(400);
    }
    const [row] = await db.select().from(usersTable).where(eq(usersTable.id, victim.id));
    expect(row.systemRole).toBe("EDITOR");
    expect(row.role).not.toBe("SUPER_ADMIN");
  });

  it("a manager cannot promote themself to SUPER_ADMIN", async () => {
    const manager = await makeTeamManager();
    const res = await request(app).patch(`/api/users/${manager.id}`).set(bearer(manager.token)).send({ systemRole: "SUPER_ADMIN" });
    expect(res.status).toBeGreaterThanOrEqual(400);
    const [row] = await db.select().from(usersTable).where(eq(usersTable.id, manager.id));
    expect(row.systemRole).toBe("MANAGER");
  });

  it("a non-root cannot create a SUPER_ADMIN", async () => {
    const manager = await makeTeamManager();
    const res = await request(app).post("/api/users").set(bearer(manager.token)).send({
      name: "Sneaky", email: `sneaky-${Date.now()}@agencyos.test`, password: "Sup3r-Secret-1!", systemRole: "SUPER_ADMIN",
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
  });

  it("a non-root cannot delete (or deactivate/edit) a root", async () => {
    const manager = await makeTeamManager();
    const root = await createRoot();
    const del = await request(app).delete(`/api/users/${root.id}`).set(bearer(manager.token));
    expect(del.status).toBe(403);
    const patch = await request(app).patch(`/api/users/${root.id}`).set(bearer(manager.token)).send({ isActive: false });
    expect(patch.status).toBe(403);
    const [row] = await db.select().from(usersTable).where(eq(usersTable.id, root.id));
    expect(row.isActive).toBe(true);
    expect(row.deletedAt).toBeNull();
  });

  it("a root deleting a user soft-deletes (row kept, deactivated, deletedAt set)", async () => {
    const root = await createRoot();
    const target = await createUser();
    const res = await request(app).delete(`/api/users/${target.id}`).set(bearer(root.token));
    expect(res.status).toBe(204);
    const [row] = await db.select().from(usersTable).where(eq(usersTable.id, target.id));
    expect(row).toBeTruthy();
    expect(row.isActive).toBe(false);
    expect(row.deletedAt).not.toBeNull();
    // Their old token no longer works.
    const me = await request(app).get("/api/auth/me").set(bearer(target.token));
    expect(me.status).toBe(401);
  });

  it("root-only fields (allowedModules) are ignored/forbidden for non-root PATCH", async () => {
    const manager = await makeTeamManager();
    const victim = await createUser();
    const res = await request(app).patch(`/api/users/${victim.id}`).set(bearer(manager.token)).send({ allowedModules: ["finance"] });
    expect(res.status).toBe(403);
    const [row] = await db.select().from(usersTable).where(eq(usersTable.id, victim.id));
    expect(row.allowedModules).toEqual([]);
  });
});
