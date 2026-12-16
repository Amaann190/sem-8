import request from "supertest";
import crypto from "crypto";
import { describe, expect, it } from "vitest";
import { db } from "@workspace/db";
import { clientsTable, invoicesTable, permissionsTable, userPermissionOverridesTable, usersTable } from "@workspace/db/schema";
import { eq } from "drizzle-orm";
import app from "../../artifacts/api-server/src/app";
import { mapPgError } from "../../artifacts/api-server/src/middleware/errorHandler";
import { resolveUserRbacPermissions } from "../../artifacts/api-server/src/services/rbacService";
import { bearer, createRoot, createUser } from "../security/helpers";

async function caught(fn: () => Promise<unknown>): Promise<unknown> {
  try {
    await fn();
  } catch (e) {
    return e;
  }
  throw new Error("expected the statement to fail");
}

describe("Phase 5: error shape, Postgres error mapping, request validation", () => {
  it("login with a missing field answers 400 with the friendly message and the standard shape", async () => {
    const res = await request(app).post("/api/auth/login").send({ email: "a@b.co" });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION_ERROR");
    expect(res.body.error.message).toMatch(/email and password are required/i);
    expect(res.body.message).toBe(res.body.error.message);
  });

  it("an unauthenticated call has the standard error shape (legacy 401 body rewritten)", async () => {
    const res = await request(app).get("/api/clients");
    expect(res.status).toBe(401);
    expect(res.body.error).toMatchObject({ code: "UNAUTHORIZED" });
    expect(typeof res.body.error.message).toBe("string");
    expect(res.body.message).toBe(res.body.error.message);
  });

  it("a body of the wrong type is a 400 VALIDATION_ERROR naming the field", async () => {
    const root = await createRoot();
    const res = await request(app).post("/api/clients").set(bearer(root.token)).send({ companyName: 12345 });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION_ERROR");
    expect(res.body.error.field).toBe("companyName");
    expect(res.body.error.details[0].path).toBe("companyName");
  });

  it("a valid body with extra keys still passes validation (the body is checked, not stripped)", async () => {
    const root = await createRoot();
    const res = await request(app)
      .post("/api/clients")
      .set(bearer(root.token))
      .send({ companyName: `Phase5 Client ${crypto.randomBytes(3).toString("hex")}`, someUnlistedKey: 1 });
    expect([200, 201]).toContain(res.status);
  });

  it("maps real Postgres constraint errors without leaking SQL", async () => {
    const root = await createRoot();
    // unique violation
    const dup = await caught(() =>
      db.insert(usersTable).values({ name: "dup", email: root.email, password: "x", systemRole: "EDITOR", role: "EDITOR" }),
    );
    const u = mapPgError(dup);
    expect(u).toMatchObject({ status: 409, code: "ALREADY_EXISTS", message: "Already exists" });

    // foreign key, insert side: an invoice for a client that does not exist
    const missing = await caught(() =>
      db.insert(invoicesTable).values({ clientId: crypto.randomUUID(), number: `FK-${crypto.randomBytes(3).toString("hex")}` } as any),
    );
    expect(mapPgError(missing)).toMatchObject({ status: 400, code: "INVALID_REFERENCE" });

    // foreign key, delete side: a client that still has an invoice
    const [client] = await db.insert(clientsTable).values({ companyName: `FK client ${crypto.randomBytes(3).toString("hex")}` }).returning({ id: clientsTable.id });
    await db.insert(invoicesTable).values({ clientId: client.id, number: `FK-${crypto.randomBytes(3).toString("hex")}` } as any);
    const inUse = await caught(() => db.delete(clientsTable).where(eq(clientsTable.id, client.id)));
    expect(mapPgError(inUse)).toMatchObject({ status: 409, code: "IN_USE", message: "This record is still used by other records" });
  }, 60000);

  it("legacy RBAC grant spellings are mapped to the canonical key on read", async () => {
    const user = await createUser({ systemRole: "EDITOR" });
    const code = `leaves.approve`;
    let [perm] = await db.select().from(permissionsTable).where(eq(permissionsTable.code, code));
    if (!perm) {
      [perm] = await db
        .insert(permissionsTable)
        .values({ code, name: "legacy leaves approve", module: "leaves", action: "approve", description: "legacy spelling" })
        .returning();
    }
    await db.insert(userPermissionOverridesTable).values({ userId: user.id, permissionId: perm.id, scope: "ORG", effect: "ALLOW" });
    const rbac = await resolveUserRbacPermissions(user.id);
    expect(rbac.granted.has("leave.approve")).toBe(true);
    expect(rbac.granted.has("leaves.approve")).toBe(false);
  });

  it("the role matrix lists every registry permission", async () => {
    const root = await createRoot();
    const res = await request(app).get("/api/roles/matrix").set(bearer(root.token));
    expect(res.status).toBe(200);
    const codes = new Set(res.body.permissions.map((p: any) => p.code));
    for (const key of ["meetings.view", "time.log", "attachments.upload", "proposals.view", "expenses.manage", "payroll.manage", "reports.approve", "attendance.record", "leave.approve", "purchase_orders.edit"]) {
      expect(codes.has(key), key).toBe(true);
    }
    expect(res.body.registry.permissions).toContain("attendance.record");
  });
});
