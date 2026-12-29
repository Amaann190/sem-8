// Converting a lead also creates the client's portal link: recorded in the audit log, and shown only to client managers.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { eq, inArray } from "drizzle-orm";
import { db } from "@workspace/db";
import { auditLogsTable, clientsTable, leadsTable, usersTable } from "@workspace/db/schema";
import app from "../../artifacts/api-server/src/app";
import { API_ORIGIN_HEADERS, bearer, createRoot, createUser, type SeededUser } from "../security/helpers";

let root: SeededUser;
let seller: SeededUser;
const leadIds: string[] = [];
const clientIds: string[] = [];

beforeAll(async () => {
  root = await createRoot();
  seller = await createUser({ systemRole: "EMPLOYEE", allowedModules: ["sales"], name: "Portal Seller" });
});

afterAll(async () => {
  if (leadIds.length) await db.delete(leadsTable).where(inArray(leadsTable.id, leadIds));
  if (clientIds.length) await db.delete(clientsTable).where(inArray(clientsTable.id, clientIds));
  await db.delete(auditLogsTable).where(inArray(auditLogsTable.adminUserId, [root.id, seller.id]));
  await db.delete(usersTable).where(inArray(usersTable.id, [root.id, seller.id])).catch(() => {});
});

async function convert(user: SeededUser) {
  const post = (url: string, body: object) => request(app).post(url).set(bearer(user.token)).set(API_ORIGIN_HEADERS).send(body);
  const lead = await post("/api/leads", { title: "Portal lead", companyName: `Portal Co ${crypto.randomUUID().slice(0, 8)}`, value: 1000 });
  expect(lead.status, JSON.stringify(lead.body)).toBe(201);
  leadIds.push(lead.body.id);
  const res = await post(`/api/leads/${lead.body.id}/convert`, { createProject: false });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  clientIds.push(res.body.client.id);
  const [stored] = await db.select().from(clientsTable).where(eq(clientsTable.id, res.body.client.id));
  const audit = (await db.select().from(auditLogsTable).where(eq(auditLogsTable.adminUserId, user.id)))
    .filter((r) => r.action.startsWith("PORTAL_LINK") && r.details?.includes(stored.id));
  return { client: res.body.client, stored, audit };
}

describe("lead conversion and the portal link", () => {
  it("keeps the token from someone who may not manage clients, and records the link", async () => {
    const { client, stored, audit } = await convert(seller);
    expect(client.companyName).toBe(stored.companyName);
    expect(client).not.toHaveProperty("portalToken");
    expect(client).not.toHaveProperty("portalTokenExpiresAt");
    expect(stored.portalToken).toBeTruthy();
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ action: "PORTAL_LINK_CREATED", adminUserName: "Portal Seller", targetUserName: `Client: ${stored.companyName}` });
    expect(JSON.stringify(audit)).not.toContain(stored.portalToken);
  });

  it("still gives a Super Admin the token", async () => {
    const { client, stored, audit } = await convert(root);
    expect(client.portalToken).toBe(stored.portalToken);
    expect(client.portalTokenExpiresAt).toBe(stored.portalTokenExpiresAt!.toISOString());
    expect(audit).toHaveLength(1);
  });
});
