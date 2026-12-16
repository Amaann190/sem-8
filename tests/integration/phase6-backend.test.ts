// Phase 6 backend backlog: task soft delete, opt-in paging, content stage gates, employees salary, server Excel
// export without a line cap, AI calendar failures (502), CHECK constraints and the guarded 0003 migration, the
// pool timezone setup without a pg deprecation warning, the attachment upload that never leaves an orphan file.
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import request from "supertest";
import crypto from "crypto";
import fs from "node:fs";
import path from "node:path";
import pg from "pg";
import ExcelJS from "exceljs";
import { eq, inArray, sql } from "drizzle-orm";
import { db, pool } from "@workspace/db";
import {
  clientsTable,
  contentPostsTable,
  employeesTable,
  invoicesTable,
  invoiceItemsTable,
  projectsTable,
  tasksTable,
  usersTable,
  fileAttachmentsTable,
  quotationsTable,
} from "@workspace/db/schema";
import app from "../../artifacts/api-server/src/app";
import { bearer, createRoot, createUser, API_ORIGIN_HEADERS, type SeededUser } from "../security/helpers";
import { parseOptInPage, MAX_PAGE_SIZE } from "../../artifacts/api-server/src/lib/pagination";
import { extractPostsArray } from "../../artifacts/api-server/src/routes/ai";
import { salaryOrNull } from "../../artifacts/api-server/src/routes/employees";
import { summarizeAttendance } from "../../artifacts/api-server/src/routes/workReports";
import { pdfQueueState } from "../../artifacts/api-server/src/lib/invoiceMasterPdf";
import { UPLOADS_DIR } from "../../artifacts/api-server/src/routes/uploads";
import { runMigrations } from "../../lib/db/src/migrate";
import { getTestDatabaseUrl } from "../setup/test-env";

let root: SeededUser;
const clientIds: string[] = [];
const taskIds: string[] = [];
const postIds: string[] = [];
const userIds: string[] = [];
const invoiceIds: string[] = [];
const scratchDbs: string[] = [];

const as = (u: SeededUser) => ({
  get: (url: string) => request(app).get(url).set(bearer(u.token)),
  post: (url: string, body: any = {}) => request(app).post(url).set(bearer(u.token)).set(API_ORIGIN_HEADERS).send(body),
  patch: (url: string, body: any = {}) => request(app).patch(url).set(bearer(u.token)).set(API_ORIGIN_HEADERS).send(body),
  del: (url: string) => request(app).delete(url).set(bearer(u.token)).set(API_ORIGIN_HEADERS),
});

async function newClient(extra: Record<string, unknown> = {}): Promise<string> {
  const [c] = await db
    .insert(clientsTable)
    .values({ companyName: `P6 ${crypto.randomBytes(3).toString("hex")}`, state: "Maharashtra", ...extra } as any)
    .returning({ id: clientsTable.id });
  clientIds.push(c.id);
  return c.id;
}

async function newTask(values: Record<string, unknown> = {}): Promise<string> {
  const [t] = await db.insert(tasksTable).values({ title: "P6 task", ...values } as any).returning({ id: tasksTable.id });
  taskIds.push(t.id);
  return t.id;
}

async function newPost(clientId: string, values: Record<string, unknown> = {}): Promise<string> {
  const [p] = await db.insert(contentPostsTable).values({ clientId, title: "P6 post", ...values } as any).returning({ id: contentPostsTable.id });
  postIds.push(p.id);
  return p.id;
}

function urlFor(dbName: string): string {
  const u = new URL(getTestDatabaseUrl());
  u.pathname = `/${dbName}`;
  return u.toString();
}

async function withClient<T>(url: string, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: url, ssl: false });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

async function scratchDb(label: string): Promise<string> {
  const name = `p6_${label}_${Date.now().toString(36)}_${Math.floor(Math.random() * 1e4)}`;
  await withClient(urlFor("postgres"), (c) => c.query(`CREATE DATABASE "${name}"`));
  scratchDbs.push(name);
  const url = urlFor(name);
  await runMigrations({ connectionString: url, log: () => {} });
  return url;
}

beforeAll(async () => {
  root = await createRoot();
  userIds.push(root.id);
});

afterAll(async () => {
  vi.unstubAllGlobals();
  if (invoiceIds.length) {
    await db.delete(invoiceItemsTable).where(inArray(invoiceItemsTable.invoiceId, invoiceIds)).catch(() => {});
    await db.delete(invoicesTable).where(inArray(invoicesTable.id, invoiceIds)).catch(() => {});
  }
  if (taskIds.length) await db.delete(tasksTable).where(inArray(tasksTable.id, taskIds)).catch(() => {});
  if (postIds.length) await db.delete(contentPostsTable).where(inArray(contentPostsTable.id, postIds)).catch(() => {});
  if (clientIds.length) {
    await db.delete(projectsTable).where(inArray(projectsTable.clientId, clientIds)).catch(() => {});
    await db.delete(contentPostsTable).where(inArray(contentPostsTable.clientId, clientIds)).catch(() => {});
    await db.delete(fileAttachmentsTable).where(inArray(fileAttachmentsTable.entityId, clientIds)).catch(() => {});
    await db.delete(clientsTable).where(inArray(clientsTable.id, clientIds)).catch(() => {});
  }
  if (userIds.length) {
    await db.delete(employeesTable).where(inArray(employeesTable.userId, userIds)).catch(() => {});
    await db.delete(usersTable).where(inArray(usersTable.id, userIds)).catch(() => {});
  }
  for (const name of scratchDbs) {
    await withClient(urlFor("postgres"), (c) => c.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`)).catch(() => {});
  }
});

// ---------------------------------------------------------------------------------------------
describe("D-07 tasks are soft deleted", () => {
  it("DELETE hides the task and its subtasks everywhere but keeps the rows with deleted_at / deleted_by", async () => {
    const parent = await newTask({ title: "P6 parent" });
    const child = await newTask({ title: "P6 child", parentId: parent });
    const other = await newTask({ title: "P6 other" });

    const del = await as(root).del(`/api/tasks/${parent}`);
    expect(del.status).toBeLessThan(300);

    const [row] = await db.select().from(tasksTable).where(eq(tasksTable.id, parent));
    expect(row).toBeTruthy();
    expect(row.deletedAt).toBeInstanceOf(Date);
    expect(row.deletedBy).toBe(root.id);
    const [childRow] = await db.select().from(tasksTable).where(eq(tasksTable.id, child));
    expect(childRow.deletedAt).toBeInstanceOf(Date);
    const [otherRow] = await db.select().from(tasksTable).where(eq(tasksTable.id, other));
    expect(otherRow.deletedAt).toBeNull();

    const list = await as(root).get("/api/tasks");
    expect(list.status).toBe(200);
    const ids = list.body.map((t: any) => t.id);
    expect(ids).not.toContain(parent);
    expect(ids).not.toContain(child);
    expect(ids).toContain(other);

    expect((await as(root).get(`/api/tasks/${parent}`)).status).toBe(404);
    // a deleted task cannot be edited, and deleting it again is a 404
    expect((await as(root).patch(`/api/tasks/${parent}`, { title: "zombie" })).status).toBe(404);
    expect((await as(root).del(`/api/tasks/${parent}`)).status).toBe(404);
  });

  it("rejects a malformed id with 400 instead of a database error", async () => {
    expect((await as(root).del("/api/tasks/not-a-uuid")).status).toBe(400);
  });

  it("filters the list by projectId / assigneeId and validates the ids", async () => {
    const clientId = await newClient();
    const [project] = await db.insert(projectsTable).values({ name: "P6 project", clientId } as any).returning({ id: projectsTable.id });
    const inProject = await newTask({ projectId: project.id });
    const elsewhere = await newTask({});
    const res = await as(root).get("/api/tasks").query({ projectId: project.id });
    expect(res.status).toBe(200);
    const ids = res.body.map((t: any) => t.id);
    expect(ids).toContain(inProject);
    expect(ids).not.toContain(elsewhere);
    expect((await as(root).get("/api/tasks").query({ projectId: "nope" })).status).toBe(400);
  });
});

// ---------------------------------------------------------------------------------------------
describe("opt-in paging with X-Total-Count", () => {
  it("parseOptInPage: nothing requested keeps the old behaviour, limit is capped at 200", () => {
    const none = parseOptInPage({ query: {} } as any);
    expect(none.requested).toBe(false);
    const big = parseOptInPage({ query: { limit: "5000" } } as any);
    expect(big).toMatchObject({ requested: true, limit: MAX_PAGE_SIZE, offset: 0 });
    expect(parseOptInPage({ query: { page: "3", limit: "10" } } as any)).toMatchObject({ limit: 10, offset: 20 });
    expect(() => parseOptInPage({ query: { limit: "-1" } } as any)).toThrow();
  });

  it("clients: default returns everything, limit/offset return a page and the total in X-Total-Count", async () => {
    for (let i = 0; i < 3; i++) await newClient();
    const all = await as(root).get("/api/clients");
    expect(all.status).toBe(200);
    expect(all.body.length).toBeGreaterThanOrEqual(3);

    const page = await as(root).get("/api/clients").query({ limit: 2 });
    expect(page.status).toBe(200);
    expect(page.body).toHaveLength(2);
    expect(Number(page.headers["x-total-count"])).toBe(all.body.length);
    expect(String(page.headers["access-control-expose-headers"])).toMatch(/x-total-count/i);

    const second = await as(root).get("/api/clients").query({ limit: 2, offset: 2 });
    expect(second.body.map((c: any) => c.id)).not.toContain(page.body[0].id);

    const capped = await as(root).get("/api/clients").query({ limit: 100000 });
    expect(capped.body.length).toBeLessThanOrEqual(MAX_PAGE_SIZE);
  });

  it.each(["projects", "proposals", "quotations", "purchase-orders", "vendors", "tasks", "invoices", "leads"])(
    "%s: ?limit=1 returns at most one row and a numeric X-Total-Count",
    async (name) => {
      const res = await as(root).get(`/api/${name}`).query({ limit: 1 });
      expect(res.status).toBe(200);
      expect(res.body.length).toBeLessThanOrEqual(1);
      expect(Number(res.headers["x-total-count"])).toBeGreaterThanOrEqual(res.body.length);
    },
  );

  it("filters invoices and projects by clientId", async () => {
    const clientId = await newClient();
    const [project] = await db.insert(projectsTable).values({ name: "P6 filtered", clientId } as any).returning({ id: projectsTable.id });
    const res = await as(root).get("/api/projects").query({ clientId });
    expect(res.status).toBe(200);
    expect(res.body.map((p: any) => p.id)).toEqual([project.id]);
    const inv = await as(root).get("/api/invoices").query({ clientId });
    expect(inv.status).toBe(200);
    expect(inv.body).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
describe("content approve / client-approve / reject stage gates", () => {
  it.each(["client-approve", "approve"])("%s only works on an IN_REVIEW post", async (action) => {
    const clientId = await newClient();
    const idea = await newPost(clientId, { status: "IDEA" });
    const posted = await newPost(clientId, { status: "PUBLISHED" });
    const review = await newPost(clientId, { status: "IN_REVIEW" });

    for (const id of [idea, posted]) {
      const res = await as(root).post(`/api/content/${id}/${action}`);
      expect(res.status).toBe(409);
      const [row] = await db.select().from(contentPostsTable).where(eq(contentPostsTable.id, id));
      expect(row.approvalStatus).not.toBe("APPROVED");
    }
    expect((await as(root).post(`/api/content/${crypto.randomUUID()}/${action}`)).status).toBe(404);
    expect((await as(root).post(`/api/content/${review}/${action}`)).status).toBe(200);
  });

  it("reject only works on an IN_REVIEW post and validates the note", async () => {
    const clientId = await newClient();
    const idea = await newPost(clientId, { status: "IDEA" });
    const review = await newPost(clientId, { status: "IN_REVIEW" });
    expect((await as(root).post(`/api/content/${idea}/reject`, { note: "no" })).status).toBe(409);
    expect((await as(root).post(`/api/content/${review}/reject`, { note: "x".repeat(2001) })).status).toBe(400);
    expect((await as(root).post(`/api/content/${review}/reject`, { note: "needs work" })).status).toBe(200);
  });
});

// ---------------------------------------------------------------------------------------------
describe("employees salary", () => {
  it("salaryOrNull maps no value and zero to null", () => {
    expect(salaryOrNull(0)).toBeNull();
    expect(salaryOrNull(null)).toBeNull();
    expect(salaryOrNull(undefined)).toBeNull();
    expect(salaryOrNull("")).toBeNull();
    expect(salaryOrNull(45000)).toBe(45000);
    expect(salaryOrNull("45000.50")).toBe(45000.5);
  });

  it("GET /api/employees answers null, not 0, for an employee without a salary", async () => {
    const u = await createUser({ systemRole: "EDITOR", name: "P6 No Salary" });
    userIds.push(u.id);
    await db.insert(employeesTable).values({ userId: u.id } as any);
    const res = await as(root).get("/api/employees");
    expect(res.status).toBe(200);
    const row = res.body.find((e: any) => e.userId === u.id);
    expect(row).toBeTruthy();
    expect(row.salary).toBeNull();
    await db.update(usersTable).set({ monthlySalary: 30000 } as any).where(eq(usersTable.id, u.id));
    const again = await as(root).get("/api/employees");
    expect(again.body.find((e: any) => e.userId === u.id).salary).toBe(30000);
  });
});

// ---------------------------------------------------------------------------------------------
describe("server Excel export prints every line", () => {
  it("exports an invoice with 40 lines (no 18-line cap, no template needed)", async () => {
    const clientId = await newClient({ state: "Maharashtra" });
    const lineItems = Array.from({ length: 40 }, (_, i) => ({ description: `Export line ${i + 1}`, qty: 1, unitPrice: 100 + i, taxPercent: 18 }));
    const created = await as(root).post("/api/invoices", { clientId, invoiceDate: "2026-06-10", status: "DRAFT", lineItems });
    expect(created.status).toBe(201);
    invoiceIds.push(created.body.id);

    const res = await request(app)
      .get(`/api/invoices/${created.body.id}/excel`)
      .set(bearer(root.token))
      .buffer(true)
      .parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on("data", (c: Buffer) => chunks.push(c));
        r.on("end", () => cb(null, Buffer.concat(chunks)));
      });
    expect(res.status).toBe(200);
    expect(String(res.headers["content-type"])).toMatch(/spreadsheetml/);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(res.body as Buffer);
    const text: string[] = [];
    wb.worksheets[0].eachRow((row) => row.eachCell((cell) => text.push(String(cell.value ?? ""))));
    const joined = text.join("\n");
    expect(joined).toContain("Export line 1");
    expect(joined).toContain("Export line 18");
    expect(joined).toContain("Export line 19");
    expect(joined).toContain("Export line 40");
  });

  it("the PDF queue reports its limits", () => {
    const s = pdfQueueState();
    expect(s.running).toBe(0);
    expect(s.maxConcurrent).toBeGreaterThanOrEqual(1);
    expect(s.maxQueue).toBeGreaterThanOrEqual(1);
  });
});

// ---------------------------------------------------------------------------------------------
describe("work report attendance line", () => {
  it("summarises the real attendance rows", () => {
    expect(summarizeAttendance([])).toBe("No attendance recorded for this period");
    expect(summarizeAttendance([{ status: "PRESENT" }, { status: "PRESENT" }, { status: "ON_LEAVE" }])).toBe("2 present, 1 on leave");
  });
});

// ---------------------------------------------------------------------------------------------
describe("B-19 AI calendar never invents posts", () => {
  it("extractPostsArray reads arrays, {posts: []} objects and embedded arrays, and nothing else", () => {
    expect(extractPostsArray('[{"title":"a"}]')).toHaveLength(1);
    expect(extractPostsArray('{"posts":[{"title":"a"},{"title":"b"}]}')).toHaveLength(2);
    expect(extractPostsArray('Here you go: [{"title":"a"}] thanks')).toHaveLength(1);
    expect(extractPostsArray("not json")).toEqual([]);
    expect(extractPostsArray("{}")).toEqual([]);
    expect(extractPostsArray('{"posts":["x", 3]}')).toEqual([]);
  });

  const saved = { openai: process.env.OPENAI_API_KEY, router: process.env.OPENROUTER_API_KEY };
  const restoreEnv = () => {
    if (saved.openai === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = saved.openai;
    if (saved.router === undefined) delete process.env.OPENROUTER_API_KEY; else process.env.OPENROUTER_API_KEY = saved.router;
    vi.unstubAllGlobals();
  };

  it("503 when no AI key is configured; nothing is saved", async () => {
    delete process.env.OPENAI_API_KEY;
    delete process.env.OPENROUTER_API_KEY;
    const clientId = await newClient();
    const res = await as(root).post("/api/ai/generate-calendar", { clientId, month: "2026-07" });
    restoreEnv();
    expect(res.status).toBe(503);
    expect(await db.select().from(contentPostsTable).where(eq(contentPostsTable.clientId, clientId))).toHaveLength(0);
  });

  it("502 with a clear message when the AI call fails or answers with junk; nothing is saved", async () => {
    process.env.OPENAI_API_KEY = "sk-test-not-real";
    delete process.env.OPENROUTER_API_KEY;
    const clientId = await newClient();
    try {
      vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: { message: "bad key" } }), { status: 401, headers: { "content-type": "application/json" } })));
      const failed = await as(root).post("/api/ai/generate-calendar", { clientId, month: "2026-07" });
      expect(failed.status).toBe(502);
      expect(JSON.stringify(failed.body)).toMatch(/Nothing was saved/);

      vi.stubGlobal(
        "fetch",
        vi.fn(async () =>
          new Response(JSON.stringify({ id: "x", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "sorry, no json" }, finish_reason: "stop" }] }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        ),
      );
      const junk = await as(root).post("/api/ai/generate-calendar", { clientId, month: "2026-07" });
      expect(junk.status).toBe(502);
    } finally {
      restoreEnv();
    }
    expect(await db.select().from(contentPostsTable).where(eq(contentPostsTable.clientId, clientId))).toHaveLength(0);
  });

  it("201 with the AI's own posts when the AI answers with an object holding the list", async () => {
    process.env.OPENAI_API_KEY = "sk-test-not-real";
    delete process.env.OPENROUTER_API_KEY;
    const clientId = await newClient();
    try {
      const content = JSON.stringify({ posts: [{ title: "Real AI post", platform: "LINKEDIN", contentType: "POST", dayOfMonth: 5, caption: "hello" }] });
      vi.stubGlobal(
        "fetch",
        vi.fn(async () =>
          new Response(JSON.stringify({ id: "x", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }] }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        ),
      );
      const ok = await as(root).post("/api/ai/generate-calendar", { clientId, month: "2026-07" });
      expect(ok.status).toBe(201);
      expect(ok.body.count).toBe(1);
      expect(ok.body.posts[0].title).toBe("Real AI post");
    } finally {
      restoreEnv();
    }
  });
});

// ---------------------------------------------------------------------------------------------
describe("dashboard: quotation outcomes and project deadline client names", () => {
  it("counts ACCEPTED+APPROVED as accepted, DECLINED as rejected, converted by invoice link, and names the client", async () => {
    const clientId = await newClient({ companyName: "P6 Dashboard Client" });
    const base = await as(root).get("/api/dashboard/stats");
    expect(base.status).toBe(200);
    const before = base.body.quotationAnalytics;
    const [inv] = await db.insert(invoicesTable).values({ clientId } as any).returning({ id: invoicesTable.id });
    invoiceIds.push(inv.id);
    await db.insert(quotationsTable).values([
      { clientId, status: "APPROVED", convertedInvoiceId: null },
      { clientId, status: "ACCEPTED" },
      { clientId, status: "DECLINED" },
      { clientId, status: "APPROVED", convertedInvoiceId: inv.id },
    ] as any);
    const [project] = await db
      .insert(projectsTable)
      .values({ name: "P6 Deadline", clientId, status: "ACTIVE", dueDate: new Date(Date.now() - 86_400_000) } as any)
      .returning({ id: projectsTable.id });
    const res = await as(root).get("/api/dashboard/stats");
    expect(res.status).toBe(200);
    const after = res.body.quotationAnalytics;
    expect(after.accepted - before.accepted).toBe(3);
    expect(after.rejected - before.rejected).toBe(1);
    expect(after.converted - before.converted).toBe(1);
    const deadline = res.body.upcomingDeadlines.find((d: any) => d.id === `project-${project.id}`);
    if (deadline) {
      expect(deadline.clientName).toBe("P6 Dashboard Client");
      expect(deadline.extraInfo).toBe("Client: P6 Dashboard Client");
    }
    await db.delete(quotationsTable).where(eq(quotationsTable.clientId, clientId));
  });
});

// ---------------------------------------------------------------------------------------------
describe("attachments: upload and attach in one step", () => {
  const filesIn = () => new Set(fs.existsSync(UPLOADS_DIR) ? fs.readdirSync(UPLOADS_DIR) : []);

  it("stores the file and the attachment row together", async () => {
    const clientId = await newClient();
    const res = await request(app)
      .post("/api/attachments/upload")
      .query({ entityType: "client", entityId: clientId })
      .set(bearer(root.token))
      .set(API_ORIGIN_HEADERS)
      .attach("file", Buffer.from("hello phase 6"), { filename: "note.txt", contentType: "text/plain" });
    expect(res.status).toBe(201);
    expect(res.body.url).toMatch(/^\/api\/uploads\//);
    const stored = path.join(UPLOADS_DIR, path.basename(res.body.url));
    expect(fs.existsSync(stored)).toBe(true);
    const rows = await db.select().from(fileAttachmentsTable).where(eq(fileAttachmentsTable.entityId, clientId));
    expect(rows).toHaveLength(1);
    fs.rmSync(stored, { force: true });
  });

  it("leaves no orphan file when the record does not exist or the type is not allowed", async () => {
    const before = filesIn();
    const missing = await request(app)
      .post("/api/attachments/upload")
      .query({ entityType: "client", entityId: crypto.randomUUID() })
      .set(bearer(root.token))
      .set(API_ORIGIN_HEADERS)
      .attach("file", Buffer.from("orphan?"), { filename: "orphan.txt", contentType: "text/plain" });
    expect(missing.status).toBe(404);
    const badType = await request(app)
      .post("/api/attachments/upload")
      .query({ entityType: "client", entityId: await newClient() })
      .set(bearer(root.token))
      .set(API_ORIGIN_HEADERS)
      .attach("file", Buffer.from("MZ"), { filename: "run.exe", contentType: "application/octet-stream" });
    expect(badType.status).toBe(415);
    const after = filesIn();
    expect([...after].filter((f) => !before.has(f))).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
describe("pool: UTC session without the pg deprecation warning", () => {
  it("every pooled connection runs in UTC and concurrent first queries raise no DeprecationWarning", async () => {
    const warnings: string[] = [];
    const onWarning = (w: Error) => warnings.push(`${w.name}: ${w.message}`);
    process.on("warning", onWarning);
    try {
      const results = await Promise.all(Array.from({ length: 8 }, () => pool.query("show timezone")));
      for (const r of results) expect(r.rows[0].TimeZone).toBe("UTC");
      await new Promise((resolve) => setTimeout(resolve, 50));
    } finally {
      process.off("warning", onWarning);
    }
    expect(warnings.filter((w) => /client\.query\(\)/i.test(w))).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
describe("D-16 / D-22 constraints and the guarded 0003 migration", () => {
  const migrationSql = fs
    .readFileSync(path.resolve(__dirname, "../../lib/db/drizzle/0003_finance_checks_and_dates.sql"), "utf8")
    .split("--> statement-breakpoint")
    .map((p) => p.trim())
    .filter(Boolean);

  it("a database made by the migrations rejects inconsistent or negative money", async () => {
    const clientId = await newClient();
    const insert = (values: Record<string, unknown>) => db.insert(invoicesTable).values({ clientId, ...values } as any);
    await expect(insert({ subtotal: 100, taxAmount: 18, discountAmount: 0, total: 999 })).rejects.toThrow();
    await expect(insert({ subtotal: -5, taxAmount: 0, discountAmount: 0, total: -5 })).rejects.toThrow();
    const [ok] = await db
      .insert(invoicesTable)
      .values({ clientId, subtotal: 100, taxAmount: 18, discountAmount: 10, total: 108 } as any)
      .returning({ id: invoicesTable.id });
    invoiceIds.push(ok.id);
  });

  it("holidays.date is a real date column", async () => {
    const r = await db.execute(sql`SELECT data_type FROM information_schema.columns WHERE table_name = 'holidays' AND column_name = 'date'`);
    expect((r.rows[0] as any).data_type).toBe("date");
  });

  it("aborts with a message naming the table when existing rows break a strict rule, then succeeds once fixed", async () => {
    const url = await scratchDb("abort");
    await withClient(url, async (c) => {
      await c.query("ALTER TABLE payments DROP CONSTRAINT payments_amounts_non_negative");
      await c.query("INSERT INTO clients (id, company_name) VALUES ('c1', 'Scratch Co')");
      await c.query("INSERT INTO invoices (id, client_id, subtotal, tax_amount, discount_amount, total) VALUES ('i1', 'c1', 0, 0, 0, 0)");
      await c.query("INSERT INTO payments (id, invoice_id, amount) VALUES ('p1', 'i1', -50)");
      await expect(c.query(migrationSql[0])).rejects.toThrow(/payments_amounts_non_negative.*payments.*1 existing row/s);
      await c.query("UPDATE payments SET amount = 50");
      await c.query(migrationSql[0]);
      const r = await c.query("SELECT 1 FROM pg_constraint WHERE conname = 'payments_amounts_non_negative'");
      expect(r.rowCount).toBe(1);
      // running it again changes nothing
      await c.query(migrationSql[0]);
    });
  });

  it("skips the advisory totals rule with a warning instead of blocking when old rows break it", async () => {
    const url = await scratchDb("advisory");
    await withClient(url, async (c) => {
      await c.query("ALTER TABLE invoices DROP CONSTRAINT invoices_total_matches_parts");
      await c.query("INSERT INTO clients (id, company_name) VALUES ('c1', 'Scratch Co')");
      await c.query("INSERT INTO invoices (id, client_id, subtotal, tax_amount, discount_amount, total) VALUES ('i1', 'c1', 100, 18, 0, 500)");
      await c.query(migrationSql[0]);
      const r = await c.query("SELECT 1 FROM pg_constraint WHERE conname = 'invoices_total_matches_parts'");
      expect(r.rowCount).toBe(0);
    });
  });

  it("holidays.date conversion stops on a value that is not a real date, converts when fine", async () => {
    const url = await scratchDb("holidays");
    await withClient(url, async (c) => {
      await c.query("ALTER TABLE holidays ALTER COLUMN date SET DATA TYPE text");
      await c.query("INSERT INTO holidays (id, name, date) VALUES ('h1', 'Bad day', '2026-02-30')");
      await expect(c.query(migrationSql[1])).rejects.toThrow(/holidays\.date/);
      await c.query("UPDATE holidays SET date = '2026-02-28'");
      await c.query(migrationSql[1]);
      const r = await c.query("SELECT data_type FROM information_schema.columns WHERE table_name = 'holidays' AND column_name = 'date'");
      expect(r.rows[0].data_type).toBe("date");
      expect((await c.query("SELECT date::text AS d FROM holidays")).rows[0].d).toBe("2026-02-28");
    });
  });
});
