// Regressions from the manual test pass of 2026-12-28: Meetings for employees who hold the module, the audit entry of a
// lead conversion, converting a lead that is already in Won, and the name lists that pickers read.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@workspace/db";
import { auditLogsTable, clientsTable, leadsTable, projectsTable, tasksTable, usersTable } from "@workspace/db/schema";
import app from "../../artifacts/api-server/src/app";
import { API_ORIGIN_HEADERS, bearer, createClient, createRoot, createUser, type SeededUser } from "../security/helpers";

const as = (u: SeededUser) => ({
  get: (url: string) => request(app).get(url).set(bearer(u.token)),
  post: (url: string, body: any = {}) => request(app).post(url).set(bearer(u.token)).set(API_ORIGIN_HEADERS).send(body),
  patch: (url: string, body: any = {}) => request(app).patch(url).set(bearer(u.token)).set(API_ORIGIN_HEADERS).send(body),
});

let root: SeededUser;
let withMeetings: SeededUser;
let withProjects: SeededUser;
let withContent: SeededUser;
let withIdeation: SeededUser;
let plain: SeededUser;
let inactive: SeededUser;
const leadIds: string[] = [];

async function newLead(values: Record<string, unknown> = {}): Promise<any> {
  const res = await as(root).post("/api/leads", { title: "Bug report lead", companyName: "Bug Report Co", value: 1000, ...values });
  expect(res.status).toBe(201);
  leadIds.push(res.body.id);
  return res.body;
}

beforeAll(async () => {
  root = await createRoot();
  withMeetings = await createUser({ systemRole: "EMPLOYEE", allowedModules: ["meetings"], name: "Meetings Employee" });
  withProjects = await createUser({ systemRole: "EMPLOYEE", allowedModules: ["projects"], name: "Projects Employee" });
  withContent = await createUser({ systemRole: "EMPLOYEE", allowedModules: ["content"], name: "Content Employee" });
  withIdeation = await createUser({ systemRole: "EMPLOYEE", allowedModules: ["ideation"], name: "Ideation Employee" });
  plain = await createUser({ systemRole: "EMPLOYEE", allowedModules: [], name: "Plain Employee" });
  inactive = await createUser({ systemRole: "EMPLOYEE", name: "Inactive Employee", isActive: false });
});

afterAll(async () => {
  if (leadIds.length) {
    const rows = await db.select({ clientId: leadsTable.convertedClientId }).from(leadsTable).where(inArray(leadsTable.id, leadIds));
    const clientIds = rows.map((r) => r.clientId).filter((id): id is string => Boolean(id));
    await db.delete(leadsTable).where(inArray(leadsTable.id, leadIds));
    if (clientIds.length) {
      const projects = await db.select({ id: projectsTable.id }).from(projectsTable).where(inArray(projectsTable.clientId, clientIds));
      const projectIds = projects.map((p) => p.id);
      if (projectIds.length) {
        await db.delete(tasksTable).where(inArray(tasksTable.projectId, projectIds));
        await db.delete(projectsTable).where(inArray(projectsTable.id, projectIds));
      }
      await db.delete(clientsTable).where(inArray(clientsTable.id, clientIds));
    }
  }
  const users = [root, withMeetings, withProjects, withContent, withIdeation, plain, inactive].filter(Boolean).map((u) => u.id);
  await db.delete(auditLogsTable).where(inArray(auditLogsTable.adminUserId, users));
  await db.delete(usersTable).where(inArray(usersTable.id, users)).catch(() => {});
});

describe("Meetings module for employees", () => {
  it("an employee who holds the Meetings module can list and create meetings", async () => {
    const list = await as(withMeetings).get("/api/meetings");
    expect(list.status).toBe(200);
    expect(Array.isArray(list.body)).toBe(true);

    const start = new Date(Date.now() + 86400000);
    const created = await as(withMeetings).post("/api/meetings", {
      title: "Employee sync",
      startTime: start.toISOString(),
      endTime: new Date(start.getTime() + 3600000).toISOString(),
    });
    expect(created.status).toBe(201);
    expect((await request(app).delete(`/api/meetings/${created.body.id}`).set(bearer(withMeetings.token)).set(API_ORIGIN_HEADERS)).status).toBeLessThan(300);
  });

  it("an employee without the module is still refused", async () => {
    expect((await as(plain).get("/api/meetings")).status).toBe(403);
  });
});

describe("lead conversion", () => {
  it("writes an audit entry naming who converted which lead", async () => {
    const lead = await newLead({ title: "Audited lead" });
    const res = await as(root).post(`/api/leads/${lead.id}/convert`, { createDocument: "NONE" });
    expect(res.status).toBe(200);

    const rows = await db.select().from(auditLogsTable)
      .where(and(eq(auditLogsTable.action, "CONVERT_LEAD"), eq(auditLogsTable.adminUserId, root.id)));
    const entry = rows.find((r) => JSON.parse(r.details ?? "{}").leadId === lead.id);
    expect(entry).toBeTruthy();
    expect(entry!.adminUserName).toBe("Security Test Root");
    expect(entry!.targetUserName).toBe("Lead: Audited lead");
    expect(JSON.parse(entry!.details!)).toMatchObject({
      clientId: res.body.client.id,
      projectId: res.body.project.id,
      tasksCreated: res.body.tasksCreated,
      documentType: "NONE",
    });
  });

  it("a lead moved to Won by an edit reports no client yet and can still be converted", async () => {
    const lead = await newLead();
    const edited = await as(root).patch(`/api/leads/${lead.id}`, { stage: "WON" });
    expect(edited.status).toBe(200);
    expect(edited.body).toMatchObject({ stage: "WON", convertedClientId: null });

    const converted = await as(root).post(`/api/leads/${lead.id}/convert`, { createDocument: "NONE" });
    expect(converted.status).toBe(200);
    expect(converted.body.tasksCreated).toBeGreaterThan(0);
    const [row] = await db.select().from(leadsTable).where(eq(leadsTable.id, lead.id));
    expect(row.convertedClientId).toBe(converted.body.client.id);
  });
});

describe("name lists for pickers", () => {
  it("gives project, content and ideation employees active colleagues' names, and nothing private", async () => {
    for (const u of [withProjects, withContent, withIdeation]) {
      expect((await as(u).get("/api/users")).status).toBe(403);
      const res = await as(u).get("/api/users/assignees");
      expect(res.status).toBe(200);
      const ids = res.body.map((r: any) => r.id);
      expect(ids).toEqual(expect.arrayContaining([withProjects.id, plain.id]));
      expect(ids).not.toContain(inactive.id);
      for (const r of res.body) expect(Object.keys(r).sort()).toEqual(["id", "name", "systemRole"]);
    }
    expect((await as(plain).get("/api/users/assignees")).status).toBe(403);
  });

  it("client options never show a client the account could not already list", async () => {
    const own = await createClient(withContent.id);
    const other = await createClient(null);
    try {
      const ids = async (u: SeededUser) => {
        const res = await as(u).get("/api/clients/options");
        expect(res.status).toBe(200);
        for (const r of res.body) expect(Object.keys(r).sort()).toEqual(["companyName", "id"]);
        return res.body.map((r: any) => r.id);
      };
      expect(await ids(root)).toEqual(expect.arrayContaining([own, other]));
      // Projects does not grant clients.view: an empty picker, not a 403.
      expect((await as(withProjects).get("/api/clients")).status).toBe(403);
      expect(await ids(withProjects)).toEqual([]);
      // Content grants clients.view for the account's own clients only.
      const listed = (await as(withContent).get("/api/clients")).body.map((r: any) => r.id);
      expect(listed).toEqual([own]);
      expect(await ids(withContent)).toEqual([own]);
    } finally {
      await db.delete(clientsTable).where(inArray(clientsTable.id, [own, other]));
    }
  });
});
