// Turning a client's portal link off: DELETE /api/clients/:id/portal-token.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { eq, inArray } from "drizzle-orm";
import { db } from "@workspace/db";
import { auditLogsTable, clientsTable, usersTable } from "@workspace/db/schema";
import app from "../../artifacts/api-server/src/app";
import { API_ORIGIN_HEADERS, bearer, createClient, createRoot, createUser, type SeededUser } from "../security/helpers";

let root: SeededUser;
let outsider: SeededUser;
let viewer: SeededUser;
let clientId: string;

const revoke = (user: SeededUser, id: string) =>
  request(app).delete(`/api/clients/${id}/portal-token`).set(bearer(user.token)).set(API_ORIGIN_HEADERS);
const rotate = async () => {
  const res = await request(app).post(`/api/clients/${clientId}/portal-token/rotate`).set(bearer(root.token)).set(API_ORIGIN_HEADERS).send({});
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.portalToken as string;
};
const auditRows = async (id: string) => (await db.select().from(auditLogsTable)).filter((r) => r.action.startsWith("PORTAL_LINK") && r.details?.includes(id));
const rotateAs = (user: SeededUser, id: string) =>
  request(app).post(`/api/clients/${id}/portal-token/rotate`).set(bearer(user.token)).set(API_ORIGIN_HEADERS).send({});
const portal = (token: string) => request(app).get(`/api/public/portal/${token}`);
const stored = async () => (await db.select().from(clientsTable).where(eq(clientsTable.id, clientId)))[0];

beforeAll(async () => {
  root = await createRoot();
  outsider = await createUser({ systemRole: "EMPLOYEE", allowedModules: ["reports"] });
  viewer = await createUser({ systemRole: "EMPLOYEE", allowedModules: ["content"] }); // clients.view only
  clientId = await createClient(viewer.id);
});

afterAll(async () => {
  await db.delete(clientsTable).where(eq(clientsTable.id, clientId));
  await db.delete(auditLogsTable).where(eq(auditLogsTable.adminUserId, root.id));
  await db.delete(usersTable).where(inArray(usersTable.id, [root.id, outsider.id, viewer.id])).catch(() => {});
});

describe("revoking the client portal link", () => {
  it("makes the link answer exactly like an unknown one, and a new link can be created", async () => {
    const token = await rotate();
    expect((await portal(token)).status).toBe(200);

    expect((await revoke(root, clientId)).status).toBe(204);
    expect(await stored()).toMatchObject({ portalToken: null, portalTokenExpiresAt: null });

    const [revoked, unknown] = [await portal(token), await portal("0".repeat(token.length))];
    expect(revoked.status).toBe(404);
    expect([revoked.status, revoked.body]).toEqual([unknown.status, unknown.body]);
    // A cleared token must not be reachable by spelling out the empty value.
    expect((await portal("null")).status).toBe(404);

    const next = await rotate();
    expect(next).not.toBe(token);
    expect((await portal(next)).status).toBe(200);
    expect((await portal(token)).status).toBe(404);
  });

  it("an expired link that is revoked also becomes unknown, and revoking twice is harmless", async () => {
    const token = await rotate();
    await db.update(clientsTable).set({ portalTokenExpiresAt: new Date(Date.now() - 1000) }).where(eq(clientsTable.id, clientId));
    expect((await portal(token)).status).toBe(410);
    expect((await revoke(root, clientId)).status).toBe(204);
    expect((await portal(token)).status).toBe(404);
    expect((await revoke(root, clientId)).status).toBe(204);
  });

  it("is refused without the permission to edit clients, and the link keeps working", async () => {
    const token = await rotate();
    expect((await request(app).delete(`/api/clients/${clientId}/portal-token`).set(API_ORIGIN_HEADERS)).status).toBe(401);
    for (const user of [outsider, viewer]) expect((await revoke(user, clientId)).status).toBe(403);
    expect((await portal(token)).status).toBe(200);
  });

  it("creating a new link is refused without the permission to edit clients, and nothing changes", async () => {
    const token = await rotate();
    const rows = (await auditRows(clientId)).length;
    for (const user of [outsider, viewer]) expect((await rotateAs(user, clientId)).status).toBe(403);
    expect((await stored()).portalToken).toBe(token);
    expect(await auditRows(clientId)).toHaveLength(rows);
  });

  it("editing the client cannot change the link, its expiry or the contract dates", async () => {
    await rotate();
    const before = await stored();
    const rows = (await auditRows(clientId)).length;
    const patch = (body: object) => request(app).patch(`/api/clients/${clientId}`).set(bearer(root.token)).set(API_ORIGIN_HEADERS).send(body);
    const at = "2099-01-01T00:00:00.000Z";
    for (const body of [{ portalTokenExpiresAt: null }, { portalTokenExpiresAt: at }, { statusChangedAt: at, closedAt: at, revivedAt: at }]) {
      const res = await patch(body);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.id).toBe(clientId);
    }
    expect((await patch({ portalTokenExpiresAt: null, notes: "Called today" })).body.notes).toBe("Called today");
    expect(await stored()).toEqual({ ...before, notes: "Called today" });
    expect(await auditRows(clientId)).toHaveLength(rows);
  });

  it("creating and turning off at the same time leaves a whole link or none", async () => {
    const results = await Promise.all([0, 1, 2].flatMap(() => [rotateAs(root, clientId), revoke(root, clientId)]));
    expect(results.map((r) => r.status).filter((s) => s !== 200 && s !== 204)).toEqual([]);
    const { portalToken, portalTokenExpiresAt } = await stored();
    expect(Boolean(portalToken)).toBe(Boolean(portalTokenExpiresAt));
  });

  it("writes an audit row for creating, renewing and turning off, never with the token", async () => {
    await revoke(root, clientId);
    await db.delete(auditLogsTable).where(eq(auditLogsTable.adminUserId, root.id));
    const tokens = [await rotate(), await rotate()];
    expect((await revoke(root, clientId)).status).toBe(204);
    // Refused, or nothing to turn off: no row.
    expect((await revoke(viewer, clientId)).status).toBe(403);
    expect((await revoke(root, clientId)).status).toBe(204);

    const { companyName } = await stored();
    const rows = (await db.select().from(auditLogsTable)).filter((r) => r.details?.includes(clientId));
    expect(rows.map((r) => r.action).sort()).toEqual(["PORTAL_LINK_CREATED", "PORTAL_LINK_RENEWED", "PORTAL_LINK_REVOKED"]);
    for (const row of rows) {
      expect(row).toMatchObject({ adminUserId: root.id, adminUserName: "Security Test Root", targetUserName: `Client: ${companyName}` });
      for (const token of tokens) expect(JSON.stringify(row)).not.toContain(token);
    }
  });

  it("refuses a malformed id, an unknown client and a deleted client", async () => {
    expect((await revoke(root, "not-an-id")).status).toBe(400);
    expect((await revoke(root, crypto.randomUUID())).status).toBe(404);
    const gone = await createClient();
    await db.update(clientsTable).set({ deletedAt: new Date() }).where(eq(clientsTable.id, gone));
    expect((await revoke(root, gone)).status).toBe(404);
    expect((await rotateAs(root, gone)).status).toBe(404);
    expect(await auditRows(gone)).toEqual([]);
    await db.delete(clientsTable).where(eq(clientsTable.id, gone));
  });
});
