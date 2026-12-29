// Two people changing the same post or task at the same moment: nobody's change is lost and nothing is recorded twice.
// The row is held locked until both requests wait for it, so their order is fixed.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { eq, inArray, sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { clientCalendarSharesTable, clientsTable, contentPostsTable, taskEventsTable, tasksTable, usersTable } from "@workspace/db/schema";
import app from "../../artifacts/api-server/src/app";
import { API_ORIGIN_HEADERS, bearer, createClient, createRoot, createUser, type SeededUser } from "../security/helpers";

const as = (u: SeededUser) => ({
  post: (url: string, body: any = {}) => request(app).post(url).set(bearer(u.token)).set(API_ORIGIN_HEADERS).send(body),
  patch: (url: string, body: any = {}) => request(app).patch(url).set(bearer(u.token)).set(API_ORIGIN_HEADERS).send(body),
  delete: (url: string) => request(app).delete(url).set(bearer(u.token)).set(API_ORIGIN_HEADERS),
});

let root: SeededUser;
let other: SeededUser;
let editor: SeededUser;
let second: SeededUser;
let clientId: string;
const shareToken = crypto.randomUUID();
const MONTH = "2098-03";

const newTask = async (status: string, assigneeId: string | null) =>
  (await db.insert(tasksTable).values({ title: "Produce", status, assigneeId, approvalStatus: "APPROVED" }).returning())[0];
const newPost = async (status: string, values: Partial<typeof contentPostsTable.$inferInsert> = {}) =>
  (await db.insert(contentPostsTable).values({ title: "Reel", clientId, platform: "INSTAGRAM", contentType: "REEL", status, scheduledAt: `${MONTH}-10`, ...values }).returning())[0];
const postRow = async (id: string) => (await db.select().from(contentPostsTable).where(eq(contentPostsTable.id, id)))[0];
const taskRow = async (id: string) => (await db.select().from(tasksTable).where(eq(tasksTable.id, id)))[0];
const clientTasks = () => db.select({ id: tasksTable.id }).from(tasksTable).where(sql`${tasksTable.title} like (select '%' || company_name || '%' from clients where id = ${clientId})`);
const autoAssign = () => as(root).post("/api/content/auto-assign-month", { month: MONTH, clientId });

async function waiting(count: number) {
  for (let i = 0; i < 200; i++) {
    const res = await db.execute(sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`);
    if ((res.rows[0] as { n: number }).n >= count) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Expected ${count} request(s) to wait for the locked row`);
}

/** Runs two requests so that both read while the row is locked and then get their turn in this order. */
async function inOrder(table: typeof contentPostsTable | typeof tasksTable, id: string, first: () => request.Test, then: () => request.Test) {
  const answers: Array<Promise<request.Response>> = [];
  await db.transaction(async (tx) => {
    await tx.select({ id: table.id }).from(table as any).where(eq(table.id, id)).for("update");
    answers.push(Promise.resolve(first()));
    await waiting(1);
    answers.push(Promise.resolve(then()));
    await waiting(2);
  });
  return (await Promise.all(answers)).map((r) => r.status);
}

beforeAll(async () => {
  root = await createRoot();
  other = await createRoot();
  editor = await createUser({ systemRole: "EMPLOYEE", allowedModules: ["content", "tasks"], name: "Chosen Person" });
  second = await createUser({ systemRole: "EDITOR", role: "EDITOR", allowedModules: ["content", "tasks"], name: "Roster Editor" });
  clientId = await createClient(root.id);
  await db.insert(clientCalendarSharesTable).values({ id: crypto.randomUUID(), clientId, shareToken, isRevoked: "false" });
});

afterAll(async () => {
  const posts = await db.select().from(contentPostsTable).where(eq(contentPostsTable.clientId, clientId));
  await db.delete(contentPostsTable).where(eq(contentPostsTable.clientId, clientId));
  const tasks = posts.map((p) => p.linkedTaskId).filter((id): id is string => Boolean(id));
  if (tasks.length) await db.delete(tasksTable).where(inArray(tasksTable.id, tasks));
  await db.delete(clientsTable).where(eq(clientsTable.id, clientId)).catch(() => {});
  await db.delete(usersTable).where(inArray(usersTable.id, [root.id, other.id, editor.id, second.id])).catch(() => {});
});

describe("assigning a whole month", () => {
  it("keeps a person chosen at the same moment, with one task", async () => {
    const post = await newPost("PRODUCTION");
    const before = (await clientTasks()).length;
    let auto: any;
    const codes = await inOrder(
      contentPostsTable,
      post.id,
      () => as(root).patch(`/api/content/${post.id}`, { assigneeId: editor.id }),
      () => autoAssign().expect((r) => void (auto = r.body)),
    );
    expect(codes).toEqual([200, 200]);
    expect(auto.assignedCount).toBe(0);
    const row = await postRow(post.id);
    expect(row.assigneeId).toBe(editor.id);
    expect((await taskRow(row.linkedTaskId!)).assigneeId).toBe(editor.id);
    expect((await clientTasks()).length).toBe(before + 1);
  });

  it("gives a post approved at the same moment no new task", async () => {
    const post = await newPost("IN_REVIEW");
    const codes = await inOrder(contentPostsTable, post.id, () => as(root).post(`/api/content/${post.id}/approve`), autoAssign);
    expect(codes).toEqual([200, 200]);
    const row = await postRow(post.id);
    expect([row.status, row.linkedTaskId]).toEqual(["ADMIN_APPROVED", null]);
  });

  it("still assigns what is free, once", async () => {
    const post = await newPost("PRODUCTION");
    const both = await Promise.all([autoAssign(), autoAssign()]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    expect(both.map((r) => r.body.assignedCount).sort()).toEqual([0, 1]);
    const row = await postRow(post.id);
    expect(row.assigneeId).toBeTruthy();
    expect((await taskRow(row.linkedTaskId!)).assigneeId).toBe(row.assigneeId);
  });

  it("and a batch approval never block each other", async () => {
    for (let round = 0; round < 6; round++) {
      const posts = [];
      for (let i = 0; i < 12; i++) posts.push(await newPost("IN_REVIEW", { linkedTaskId: (await newTask("IN_REVIEW", null)).id }));
      // The dates run against the ids, so the two requests would take the rows from opposite ends.
      posts.sort((a, b) => (a.id < b.id ? 1 : -1));
      for (const [i, p] of posts.entries()) await db.update(contentPostsTable).set({ scheduledAt: `${MONTH}-${10 + i}` }).where(eq(contentPostsTable.id, p.id));
      const [batch, auto] = await Promise.all([as(root).post("/api/content/batch-approve", { ids: posts.map((p) => p.id) }), autoAssign()]);
      expect([batch.status, batch.body.count, auto.status, auto.body.assignedCount]).toEqual([200, 12, 200, 12]);
    }
  }, 60_000);
});

describe("comments", () => {
  it("removing one keeps a client's comment that arrives meanwhile", async () => {
    const mine = { id: crypto.randomUUID(), userId: root.id, comment: "Team" };
    const post = await newPost("IN_REVIEW", { internalApprovalStatus: "APPROVED", comments: [mine] as any });
    const codes = await inOrder(
      contentPostsTable,
      post.id,
      () => request(app).post(`/api/public/calendar/${shareToken}/request-changes/${post.id}`).set(API_ORIGIN_HEADERS).send({ reason: "Music", description: "New music please" }),
      () => as(root).delete(`/api/content/${post.id}/comments/${mine.id}`),
    );
    expect(codes).toEqual([200, 204]);
    const comments = (await postRow(post.id)).comments as any[];
    expect(comments).toHaveLength(1);
    expect(JSON.stringify(comments[0])).toMatch(/New music please/);
  });
});

describe("the linked task", () => {
  it("is recorded as completed once when approval and Done meet", async () => {
    const task = await newTask("IN_REVIEW", editor.id);
    const post = await newPost("IN_REVIEW", { linkedTaskId: task.id, assigneeId: editor.id });
    const codes = await inOrder(
      tasksTable,
      task.id,
      () => as(root).post(`/api/content/${post.id}/approve`),
      () => as(other).patch(`/api/tasks/${task.id}`, { status: "COMPLETED" }),
    );
    expect(codes).toEqual([200, 200]);
    const events = await db.select().from(taskEventsTable).where(eq(taskEventsTable.taskId, task.id));
    expect(events.map((e) => [e.eventType, e.actorId])).toEqual([["COMPLETED", root.id]]);
  });

  it("a reassignment on the Workload page reaches the post and survives a rejection", async () => {
    const task = await newTask("IN_REVIEW", editor.id);
    const post = await newPost("IN_REVIEW", { linkedTaskId: task.id, assigneeId: editor.id });
    const res = await as(root).post("/api/workload/reassign", { taskId: task.id, newAssigneeId: second.id, reason: "Holiday" });
    expect([res.status, res.body.assigneeId]).toEqual([200, second.id]);
    expect((await postRow(post.id)).assigneeId).toBe(second.id);
    expect((await as(root).post(`/api/content/${post.id}/reject`, { note: "Louder" })).status).toBe(200);
    expect((await taskRow(task.id)).assigneeId).toBe(second.id);
    expect((await as(root).post("/api/workload/reassign", { taskId: crypto.randomUUID(), newAssigneeId: second.id, reason: "x" })).status).toBe(404);
  });
});
