import { describe, expect, it } from "vitest";
import request from "supertest";
import { eq } from "drizzle-orm";
import { db } from "@workspace/db";
import { activityLogsTable, leadsTable, leadContactsTable, clientCalendarSharesTable } from "@workspace/db/schema";
import app from "../../artifacts/api-server/src/app";
import { bearer, createClient, createUser } from "./helpers";

// Ordinary staff: the content + sales modules give clients.view, content.* and sales.* but NOT all-client access.
const makeStaff = () => createUser({ systemRole: "EDITOR", allowedModules: ["content", "sales"] });

describe("security: IDOR / per-record access (5.1)", () => {
  it("client profitability / lifecycle / contracts are denied for a client the caller is not assigned to", async () => {
    const staff = await makeStaff();
    const foreignClient = await createClient(null);
    for (const path of ["profitability", "lifecycle-history", "contracts"]) {
      const res = await request(app).get(`/api/clients/${foreignClient}/${path}`).set(bearer(staff.token));
      expect(res.status, path).toBe(403);
    }
    // ...but allowed once the client is assigned to them
    const ownClient = await createClient(staff.id);
    const ok = await request(app).get(`/api/clients/${ownClient}/lifecycle-history`).set(bearer(staff.token));
    expect(ok.status).toBeLessThan(300);
  });

  it("monthly-report-pdf requires auth and client access", async () => {
    const staff = await makeStaff();
    const foreignClient = await createClient(null);
    const anon = await request(app).get(`/api/clients/${foreignClient}/monthly-report-pdf`);
    expect(anon.status).toBe(401);
    const denied = await request(app).get(`/api/clients/${foreignClient}/monthly-report-pdf`).set(bearer(staff.token));
    expect(denied.status).toBe(403);
  });

  it("social accounts never return access tokens and are scoped per client", async () => {
    const staff = await makeStaff();
    const foreignClient = await createClient(null);
    const create = await request(app)
      .post("/api/social-accounts")
      .set(bearer(staff.token))
      .send({ clientId: foreignClient, platform: "INSTAGRAM", handle: "x" });
    expect(create.status).toBe(403);
    const list = await request(app).get("/api/social-accounts").set(bearer(staff.token));
    expect(list.status).toBe(200);
    expect(JSON.stringify(list.body)).not.toContain("accessToken");
  });

  it("activity log DELETE is scoped to the client in the URL", async () => {
    const staff = await createUser({ systemRole: "EDITOR", allowedModules: ["clients"] });
    const ownClient = await createClient(staff.id);
    const otherClient = await createClient(null);
    const [log] = await db
      .insert(activityLogsTable)
      .values({ clientId: otherClient, type: "NOTE", title: "keep me" } as any)
      .returning({ id: activityLogsTable.id });
    // Using the caller's own client in the URL must not delete another client's log.
    await request(app).delete(`/api/clients/${ownClient}/activity/${log.id}`).set(bearer(staff.token));
    const [still] = await db.select().from(activityLogsTable).where(eq(activityLogsTable.id, log.id));
    expect(still).toBeTruthy();
  });

  it("content share tokens are hidden from non-managers and shares of other clients cannot be managed", async () => {
    const staff = await makeStaff();
    const foreignClient = await createClient(null);
    const [share] = await db
      .insert(clientCalendarSharesTable)
      .values({ clientId: foreignClient, shareToken: crypto.randomUUID(), isRevoked: "false" } as any)
      .returning();
    const list = await request(app).get("/api/content/shares").set(bearer(staff.token));
    expect(list.status).toBe(200);
    expect(JSON.stringify(list.body)).not.toContain(share.shareToken);
    const regen = await request(app).post(`/api/content/shares/${share.id}/regenerate`).set(bearer(staff.token));
    expect(regen.status).toBe(403);
    const del = await request(app).delete(`/api/content/shares/${share.id}`).set(bearer(staff.token));
    expect(del.status).toBe(403);
  });

  it("lead contacts: delete is scoped to the lead in the URL, unknown leads are 404, no-sales users are refused", async () => {
    // Sales-module users manage the whole sales workspace by design, so the cross-lead IDOR is the
    // contact id being used under a different lead's URL.
    const sales = await makeStaff();
    const [leadA] = await db.insert(leadsTable).values({ title: "Lead A", createdBy: sales.id }).returning({ id: leadsTable.id });
    const [leadB] = await db.insert(leadsTable).values({ title: "Lead B", createdBy: sales.id }).returning({ id: leadsTable.id });
    const [contactOfB] = await db
      .insert(leadContactsTable)
      .values({ leadId: leadB.id, subject: "note on B" })
      .returning({ id: leadContactsTable.id });

    await request(app).delete(`/api/leads/${leadA.id}/contacts/${contactOfB.id}`).set(bearer(sales.token));
    const [still] = await db.select().from(leadContactsTable).where(eq(leadContactsTable.id, contactOfB.id));
    expect(still).toBeTruthy();

    const missing = await request(app).get(`/api/leads/${crypto.randomUUID()}/contacts`).set(bearer(sales.token));
    expect(missing.status).toBe(404);

    const outsider = await createUser({ systemRole: "EDITOR", allowedModules: [] });
    const denied = await request(app).get(`/api/leads/${leadB.id}/contacts`).set(bearer(outsider.token));
    expect(denied.status).toBe(403);
  });

  it("tasks: an employee cannot read, edit or checklist a task they are not assigned to", async () => {
    const a = await makeStaff();
    const b = await makeStaff();
    const { tasksTable } = await import("@workspace/db/schema");
    const [task] = await db.insert(tasksTable).values({ title: "A's task", assigneeId: a.id, status: "TODO" } as any).returning({ id: tasksTable.id });
    expect((await request(app).get(`/api/tasks/${task.id}`).set(bearer(b.token))).status).toBe(404);
    expect((await request(app).patch(`/api/tasks/${task.id}`).set(bearer(b.token)).send({ notes: "x" })).status).toBe(404);
    expect((await request(app).get(`/api/tasks/${task.id}/checklists`).set(bearer(b.token))).status).toBe(404);
    expect((await request(app).get(`/api/tasks/${task.id}`).set(bearer(a.token))).status).toBe(200);
  });
});
