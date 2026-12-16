import { describe, expect, it } from "vitest";
import request from "supertest";
import { eq } from "drizzle-orm";
import { db } from "@workspace/db";
import { usersTable, rolesTable } from "@workspace/db/schema";
import app from "../../artifacts/api-server/src/app";
import { ensureRbacSeeded } from "../../artifacts/api-server/src/services/rbacService";
import { bearer, createRoot, createUser } from "./helpers";

// A non-root manager that holds users.manage (team module) and is not a delegated admin.
const makeTeamManager = () =>
  createUser({ systemRole: "MANAGER", role: "MANAGER", allowedModules: ["team"] });

const newUserBody = (extra: Record<string, unknown>) => ({
  name: "Escalation Probe",
  email: `probe-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@agencyos.test`,
  password: "Sup3r-Secret-1!",
  ...extra,
});

describe("security: users.manage holders cannot mint or promote manager-class roles", () => {
  const elevated = ["FOUNDER", "CEO", "DIRECTOR", "ADMIN", "MANAGER", "HR", "COO", "ACCOUNT_MANAGER", "founder", "Project Manager", "OWNER"];

  it.each(elevated)("non-root cannot create a user with role %s (systemRole or role alias)", async (roleName) => {
    const manager = await makeTeamManager();
    for (const key of ["systemRole", "role"]) {
      const res = await request(app).post("/api/users").set(bearer(manager.token)).send(newUserBody({ [key]: roleName }));
      expect(res.status, `${key}=${roleName}`).toBe(403);
    }
  });

  it("non-root can still create an ordinary staff account, and the default role is not manager-class", async () => {
    const manager = await makeTeamManager();
    const staff = await request(app).post("/api/users").set(bearer(manager.token)).send(newUserBody({ systemRole: "VIDEO_EDITOR" }));
    expect(staff.status).toBe(201);
    expect(staff.body.systemRole).toBe("VIDEO_EDITOR");

    const noRole = await request(app).post("/api/users").set(bearer(manager.token)).send(newUserBody({}));
    expect(noRole.status).toBe(201);
    expect(noRole.body.systemRole).toBe("TEAM_MEMBER");
  });

  it.each(["FOUNDER", "CEO", "DIRECTOR", "ADMIN", "super_admin"])("non-root cannot PATCH a user to %s", async (roleName) => {
    const manager = await makeTeamManager();
    const victim = await createUser();
    for (const key of ["systemRole", "role"]) {
      const res = await request(app).patch(`/api/users/${victim.id}`).set(bearer(manager.token)).send({ [key]: roleName });
      expect(res.status, `${key}=${roleName}`).toBe(403);
    }
    const [row] = await db.select().from(usersTable).where(eq(usersTable.id, victim.id));
    expect(row.systemRole).toBe("EDITOR");
  });

  it("non-root can still change a user to an ordinary role", async () => {
    const manager = await makeTeamManager();
    const victim = await createUser();
    const res = await request(app).patch(`/api/users/${victim.id}`).set(bearer(manager.token)).send({ systemRole: "COPYWRITER" });
    expect(res.status).toBe(200);
  });

  it("a root can create and promote to manager-class roles", async () => {
    const root = await createRoot();
    const created = await request(app).post("/api/users").set(bearer(root.token)).send(newUserBody({ systemRole: "FOUNDER" }));
    expect(created.status).toBe(201);
    expect(created.body.systemRole).toBe("FOUNDER");
    const victim = await createUser();
    const promoted = await request(app).patch(`/api/users/${victim.id}`).set(bearer(root.token)).send({ systemRole: "DIRECTOR" });
    expect(promoted.status).toBe(200);
  });
});

describe("security: roles endpoints (manager-level RBAC roles are root-only)", () => {
  it("non-root cannot create a manager-level role; can create an ordinary one", async () => {
    const manager = await makeTeamManager();
    const bad = await request(app).post("/api/roles").set(bearer(manager.token)).send({ name: "Founder" });
    expect(bad.status).toBe(403);
    const ok = await request(app).post("/api/roles").set(bearer(manager.token)).send({ name: `Sound Mixer ${Date.now()}` });
    expect(ok.status).toBe(201);
  });

  it("a delegated admin cannot newly assign OWNER / ADMINISTRATOR / *_MANAGER roles, but can assign ordinary ones; root can assign any", async () => {
    await ensureRbacSeeded();
    const roles = await db.select({ id: rolesTable.id, name: rolesTable.name }).from(rolesTable);
    const idOf = (name: string) => roles.find((r) => r.name === name)!.id;

    const delegated = await createUser({ systemRole: "MANAGER", role: "MANAGER", allowedModules: ["team"] });
    await db.update(usersTable).set({ isDelegatedAdmin: true }).where(eq(usersTable.id, delegated.id));
    const target = await createUser();

    for (const name of ["OWNER", "ADMINISTRATOR", "HR_MANAGER", "DEPARTMENT_HEAD"]) {
      const res = await request(app)
        .put(`/api/roles/users/${target.id}`)
        .set(bearer(delegated.token))
        .send({ roleIds: [idOf(name)] });
      expect(res.status, name).toBe(403);
    }

    const ordinary = await request(app)
      .put(`/api/roles/users/${target.id}`)
      .set(bearer(delegated.token))
      .send({ roleIds: [idOf("COPYWRITER")] });
    expect(ordinary.status).toBe(200);

    const root = await createRoot();
    const asRoot = await request(app)
      .put(`/api/roles/users/${target.id}`)
      .set(bearer(root.token))
      .send({ roleIds: [idOf("OWNER")] });
    expect(asRoot.status).toBe(200);
  });
});
