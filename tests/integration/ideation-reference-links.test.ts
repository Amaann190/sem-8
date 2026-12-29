// Reference links of an idea: checked the same way on creation and when added later, and never printed as an unsafe link.
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import request from "supertest";
import { eq } from "drizzle-orm";

const opened = vi.hoisted(() => ({ html: "" }));
vi.mock("../../artifacts/agency-os/src/lib/secure-open", () => ({
  openSandboxedHtml: (html: string) => {
    opened.html = html;
    return true;
  },
}));

import app from "../../artifacts/api-server/src/app";
import { db } from "@workspace/db";
import { clientsTable, contentIdeasTable, ideaReferencesTable } from "@workspace/db/schema";
import { exportMonthlyIdeationPdf } from "../../artifacts/agency-os/src/lib/ideation-export";
import { getTestAdmin } from "../test-helper";

let token = "";
let clientId = "";

beforeAll(async () => {
  token = (await getTestAdmin()).token;
  const [client] = await db.insert(clientsTable).values({ companyName: "Reference Link Client", status: "ACTIVE" }).returning();
  clientId = client.id;
});

afterAll(async () => {
  if (!clientId) return;
  await db.delete(contentIdeasTable).where(eq(contentIdeasTable.clientId, clientId));
  await db.delete(clientsTable).where(eq(clientsTable.id, clientId));
});

const createIdea = (title: string, references?: unknown[]) =>
  request(app).post("/api/ideation/ideas").set("Authorization", `Bearer ${token}`)
    .send({ clientId, month: "2027-02", contentType: "REEL", title, references });

const URL_MESSAGE = "url must be a valid http(s) URL";
const FILE_MESSAGE = "fileUrl must be an uploaded file or http(s) URL";

it.each([
  ["url", "javascript:alert(1)", URL_MESSAGE],
  ["url", "/api/uploads/a.png", URL_MESSAGE],
  ["fileUrl", "javascript:alert(1)", FILE_MESSAGE],
  ["fileUrl", "data:text/html,x", FILE_MESSAGE],
])("refuses %s %s on creation and when added later, with the same message", async (field, value, message) => {
  const title = `Refused ${field} ${value}`;
  // The bad link comes second: every reference is checked, not only the first.
  const onCreate = await createIdea(title, [{ type: "URL", url: "https://example.com/ok" }, { type: "URL", [field]: value }]);
  expect(onCreate.status).toBe(400);
  expect(onCreate.body.error.message).toBe(message);
  expect(await db.select().from(contentIdeasTable).where(eq(contentIdeasTable.title, title))).toHaveLength(0);

  const idea = await createIdea(`Later ${field} ${value}`);
  expect(idea.status).toBe(201);
  const later = await request(app).post(`/api/ideation/ideas/${idea.body.id}/references`)
    .set("Authorization", `Bearer ${token}`).send({ type: "URL", [field]: value });
  expect(later.status).toBe(400);
  expect(later.body.error.message).toBe(message);
});

it("still stores web links, uploaded files and notes on creation", async () => {
  const res = await createIdea("Good references", [
    { type: "INSTAGRAM", url: "https://instagram.com/reel/1" },
    { type: "FILE", fileUrl: "/api/uploads/ref-1.png" },
    { type: "NOTE", url: "", fileUrl: null, notes: "Only a note" },
  ]);
  expect(res.status).toBe(201);
  const rows = await db.select().from(ideaReferencesTable).where(eq(ideaReferencesTable.ideaId, res.body.id));
  expect(rows.map((r) => r.url || r.fileUrl || r.notes).sort()).toEqual(["/api/uploads/ref-1.png", "Only a note", "https://instagram.com/reel/1"]);
});

it("prints an unsafe link that is already in the database as text", async () => {
  const idea = await createIdea("Old row", [{ type: "URL", title: "Good one", url: "https://example.com/good" }]);
  expect(idea.status).toBe(201);
  await db.insert(ideaReferencesTable).values({ ideaId: idea.body.id, type: "URL", url: "javascript:alert('old')" });

  const list = await request(app).get(`/api/ideation/ideas?clientId=${clientId}&month=2027-02`).set("Authorization", `Bearer ${token}`);
  expect(list.status).toBe(200);
  const row = list.body.find((i: any) => i.id === idea.body.id);
  expect(row.references).toHaveLength(2);

  exportMonthlyIdeationPdf({ clientLabel: "Client", month: "2027-02", targets: {}, overview: {}, ideas: [row] } as any);
  expect(opened.html).toContain('<a href="https://example.com/good" target="_blank">URL: Good one</a>');
  expect(opened.html).toMatch(/<div>URL: javascript:alert\([^<]*<\/div>/);
  expect(opened.html).not.toMatch(/href="\s*javascript:/i);
});
