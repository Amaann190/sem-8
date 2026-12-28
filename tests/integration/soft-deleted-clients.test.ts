import { beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import app from "../../artifacts/api-server/src/app";
import { getTestAdmin } from "../test-helper";
import { bearer } from "../security/helpers";

let token: string;
const api = {
  get: (url: string) => request(app).get(url).set(bearer(token)),
  post: (url: string, body: any = {}) => request(app).post(url).set(bearer(token)).send(body),
  del: (url: string) => request(app).delete(url).set(bearer(token)),
};

beforeAll(async () => {
  token = (await getTestAdmin()).token;
});

describe("soft-deleted clients disappear from other modules", () => {
  it("a deleted client's project leaves the projects list and the dashboard counts", async () => {
    const client = await api.post("/api/clients", { companyName: `SD Client ${crypto.randomUUID().slice(0, 8)}`, status: "ACTIVE" });
    expect(client.status).toBeLessThan(300);
    const clientId = client.body.id as string;
    const project = await api.post("/api/projects", { name: "SD Project", clientId });
    expect(project.status).toBeLessThan(300);
    const projectId = project.body.id as string;

    const beforeList = await api.get("/api/projects");
    expect(beforeList.body.some((p: any) => p.id === projectId)).toBe(true);
    const beforeStats = await api.get("/api/dashboard/stats");
    expect(beforeStats.status).toBe(200);
    const clientsBefore = beforeStats.body.businessSummary.clients.total;
    const projectsBefore = beforeStats.body.businessSummary.projects.total;

    expect((await api.del(`/api/clients/${clientId}`)).status).toBeLessThan(300);

    const afterList = await api.get("/api/projects");
    expect(afterList.body.some((p: any) => p.id === projectId)).toBe(false);
    expect((await api.get(`/api/projects/${projectId}`)).status).toBe(404);
    const afterStats = await api.get("/api/dashboard/stats");
    expect(afterStats.body.businessSummary.clients.total).toBe(clientsBefore - 1);
    expect(afterStats.body.businessSummary.projects.total).toBe(projectsBefore - 1);
  });

  it("lead convert is transactional, numbers its document from the finance series and cannot run twice", async () => {
    const lead = await api.post("/api/leads", { title: "SD Lead", companyName: `SD Lead Co ${crypto.randomUUID().slice(0, 6)}`, value: 10000 });
    expect(lead.status).toBeLessThan(300);
    const first = await api.post(`/api/leads/${lead.body.id}/convert`, { createDocument: "INVOICE", createProject: false });
    expect(first.status).toBe(200);
    // be-crm#2: the screen offers a proforma, so it is numbered from the proforma series.
    expect(first.body.document.number).toMatch(/^PI-\d+$/);
    expect(first.body.document.total).toBe(11800);
    const again = await api.post(`/api/leads/${lead.body.id}/convert`, { createDocument: "INVOICE" });
    expect(again.status).toBe(409);
  });
});
