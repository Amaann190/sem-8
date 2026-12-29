// A post moves only along its stages, never over somebody else's change, and always together with its linked task.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { eq, inArray } from "drizzle-orm";
import { db } from "@workspace/db";
import { clientCalendarSharesTable, clientsTable, contentPostsTable, creativeVersionsTable, tasksTable, usersTable } from "@workspace/db/schema";
import app from "../../artifacts/api-server/src/app";
import { API_ORIGIN_HEADERS, bearer, createClient, createRoot, createUser, type SeededUser } from "../security/helpers";

const as = (u: SeededUser) => ({
  post: (url: string, body: any = {}) => request(app).post(url).set(bearer(u.token)).set(API_ORIGIN_HEADERS).send(body),
  patch: (url: string, body: any = {}) => request(app).patch(url).set(bearer(u.token)).set(API_ORIGIN_HEADERS).send(body),
});

const OK = { approvalStatus: "APPROVED", internalApprovalStatus: "APPROVED" };
const A = "https://example.com/a.mp4";
const B = "https://example.com/b.mp4";
const EVIDENCE = { publishedPlatform: "INSTAGRAM", publishedAccount: "@c", publishedUrl: "https://instagram.com/p/1", publicationProofUrl: "https://example.com/proof.png" };
const finalFile = (url: string) => ({ finalFileName: "f.mp4", finalFileType: "MP4", finalFileVersion: "V1", finalStorageLocation: url });

let root: SeededUser;
let other: SeededUser;
let editor: SeededUser;
let clientId: string;
const shareToken = crypto.randomUUID();

const TASK_FOR: Record<string, string> = { IDEA: "TODO", IN_REVIEW: "IN_REVIEW", ADMIN_APPROVED: "COMPLETED", SCHEDULED: "COMPLETED", SCHEDULING: "COMPLETED", PUBLISHED: "COMPLETED", POSTED: "COMPLETED", COMPLETED: "COMPLETED" };

/** A post at a stage, with its task where it belongs. */
async function pair(status: string, values: Partial<typeof contentPostsTable.$inferInsert> = {}, taskStatus = TASK_FOR[status] ?? "IN_PROGRESS") {
  const [task] = await db.insert(tasksTable).values({ title: "Produce", status: taskStatus, assigneeId: editor.id, approvalStatus: "APPROVED" }).returning();
  const [post] = await db
    .insert(contentPostsTable)
    .values({ title: "Reel", clientId, platform: "INSTAGRAM", contentType: "REEL", status, editorId: editor.id, assigneeId: editor.id, linkedTaskId: task.id, scheduledAt: "2099-01-01", assetsLink: A, mediaFiles: [A], mediaUrls: [A], ...values })
    .returning();
  return { post, task, url: `/api/content/${post.id}` };
}
const postRow = async (id: string) => (await db.select().from(contentPostsTable).where(eq(contentPostsTable.id, id)))[0];
const taskRow = async (id: string) => (await db.select().from(tasksTable).where(eq(tasksTable.id, id)))[0];
const statuses = async (p: { post: { id: string }; task: { id: string } }) => [(await postRow(p.post.id)).status, (await taskRow(p.task.id)).status];
const share = (action: string, id: string, body: any = {}) => request(app).post(`/api/public/calendar/${shareToken}/${action}/${id}`).set(API_ORIGIN_HEADERS).send(body);

beforeAll(async () => {
  root = await createRoot();
  other = await createRoot();
  editor = await createUser({ systemRole: "EMPLOYEE", allowedModules: ["content", "tasks"], name: "Reel Editor" });
  clientId = await createClient(root.id);
  await db.insert(clientCalendarSharesTable).values({ id: crypto.randomUUID(), clientId, shareToken, isRevoked: "false" });
});

afterAll(async () => {
  const posts = await db.select().from(contentPostsTable).where(eq(contentPostsTable.clientId, clientId));
  if (posts.length) {
    await db.delete(creativeVersionsTable).where(inArray(creativeVersionsTable.contentPostId, posts.map((p) => p.id)));
    await db.delete(contentPostsTable).where(eq(contentPostsTable.clientId, clientId));
    const tasks = posts.map((p) => p.linkedTaskId).filter((id): id is string => Boolean(id));
    if (tasks.length) await db.delete(tasksTable).where(inArray(tasksTable.id, tasks));
  }
  await db.delete(clientsTable).where(eq(clientsTable.id, clientId)).catch(() => {});
  await db.delete(usersTable).where(inArray(usersTable.id, [root.id, other.id, editor.id])).catch(() => {});
});

describe("saving with the version that was opened", () => {
  it("refuses a save made from an old copy, so it cannot undo an approval", async () => {
    const p = await pair("IN_REVIEW");
    expect((await as(root).post(`${p.url}/approve`)).status).toBe(200);
    const stale = await as(root).patch(p.url, { title: "Mine", version: p.post.version });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe("VERSION_CONFLICT");
    expect(stale.body.error.message).toMatch(/Someone else changed this post/);
    const now = await postRow(p.post.id);
    expect([now.status, now.title]).toEqual(["ADMIN_APPROVED", "Reel"]);

    const fresh = await as(root).patch(p.url, { title: "Mine", version: now.version });
    expect([fresh.status, fresh.body.title, fresh.body.version]).toEqual([200, "Mine", now.version + 1]);
    expect((await as(root).patch(p.url, { title: "x", version: "1" })).status).toBe(400);
  });

  it("lets only one of two people move the same post", async () => {
    const p = await pair("IN_REVIEW");
    const both = await Promise.all([as(root).post(`${p.url}/approve`), as(other).post(`${p.url}/reject`, { note: "No" })]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    const [post, task] = await statuses(p);
    expect([["ADMIN_APPROVED", "COMPLETED"], ["PRODUCTION", "IN_PROGRESS"]]).toContainEqual([post, task]);
  });
});

describe("creating a post", () => {
  const body = (extra: any) => ({ title: "New", clientId, platform: "INSTAGRAM", contentType: "POST", scheduledAt: "2099-01-01", ...extra });
  it("starts in production, with a task at the same stage", async () => {
    for (const status of ["ADMIN_APPROVED", "SCHEDULED", "PUBLISHED"]) expect((await as(root).post("/api/content", body({ status }))).status).toBe(409);
    const res = await as(root).post("/api/content", body({ status: "IN_REVIEW", assigneeId: editor.id }));
    expect(res.status).toBe(201);
    expect((await taskRow(res.body.linkedTaskId)).status).toBe("IN_REVIEW");
  });
});

describe("the post moves its task", () => {
  it.each([
    ["TO_SHOOTING", "IDEA", "SHOOTING", "IN_PROGRESS"],
    ["TO_PRODUCTION", "SHOOTING", "PRODUCTION", "IN_PROGRESS"],
    ["TO_IN_REVIEW", "PRODUCTION", "IN_REVIEW", "IN_REVIEW"],
    ["ROUTE_REVISION", "ADMIN_APPROVED", "PRODUCTION", "IN_PROGRESS"],
  ])("handoff %s from %s", async (action, from, to, task) => {
    const p = await pair(from, OK);
    expect((await as(root).post(`${p.url}/handoff`, { action, payload: {} })).status).toBe(200);
    expect(await statuses(p)).toEqual([to, task]);
    expect((await postRow(p.post.id)).approvalStatus).toBe(from === "ADMIN_APPROVED" || to === "IN_REVIEW" ? "PENDING" : "APPROVED");
  });

  it.each([["TO_PRODUCTION", "IN_REVIEW"], ["TO_IN_REVIEW", "SCHEDULED"], ["TO_SHOOTING", "PUBLISHED"], ["ROUTE_REVISION", "COMPLETED"], ["TO_PRODUCTION", "SCHEDULING"]])(
    "refuses handoff %s from %s",
    async (action, from) => {
      const p = await pair(from, OK);
      expect((await as(root).post(`${p.url}/handoff`, { action, payload: {} })).status).toBe(409);
      expect(await statuses(p)).toEqual([from, TASK_FOR[from]]);
    },
  );

  it.each([
    ["internal-approve", "IN_REVIEW", "IN_REVIEW"],
    ["client-approve", "ADMIN_APPROVED", "COMPLETED"],
    ["approve", "ADMIN_APPROVED", "COMPLETED"],
    ["reject", "PRODUCTION", "IN_PROGRESS"],
  ])("%s in review; refused at every other stage", async (action, to, task) => {
    // A task left behind at another stage is brought along too.
    const p = await pair("IN_REVIEW", {}, "IN_PROGRESS");
    expect((await as(root).post(`${p.url}/${action}`, { note: "Louder" })).status).toBe(200);
    expect(await statuses(p)).toEqual([to, task]);
    for (const from of ["PRODUCTION", "SCHEDULED", "PUBLISHED", "COMPLETED"]) {
      const q = await pair(from, OK);
      expect((await as(root).post(`${q.url}/${action}`, { note: "Louder" })).status).toBe(409);
      expect((await statuses(q))[0]).toBe(from);
    }
    const mine = await pair("IN_REVIEW");
    expect((await as(editor).post(`${mine.url}/${action}`, {})).status).toBe(403);
  });

  it("puts the reviewer's remark on the task and clears it on the next round", async () => {
    const p = await pair("IN_REVIEW", {}, "IN_REVIEW");
    await db.update(tasksTable).set({ assigneeId: null }).where(eq(tasksTable.id, p.task.id));
    await as(root).post(`${p.url}/reject`, { note: "Louder" });
    const task = await taskRow(p.task.id);
    expect([task.rejectionReason, task.assigneeId]).toEqual(["Louder", editor.id]);
    const post = await postRow(p.post.id);
    expect([post.approvalStatus, post.internalApprovalStatus, post.needsRevision, post.rejectionNote]).toEqual(["REJECTED", "REJECTED", "true", "Louder"]);
    expect((await as(editor).post(`${p.url}/handoff`, { action: "TO_IN_REVIEW", payload: {} })).status).toBe(200);
    expect((await taskRow(p.task.id)).rejectionReason).toBeNull();
    expect((await postRow(p.post.id)).internalApprovalStatus).toBe("PENDING");
  });

  it("batch approval completes the tasks and skips posts not in review", async () => {
    const ready = await pair("IN_REVIEW");
    const live = await pair("PUBLISHED");
    const res = await as(root).post("/api/content/batch-approve", { ids: [ready.post.id, live.post.id] });
    expect([res.status, res.body.count, res.body.skipped]).toEqual([200, 1, [live.post.id]]);
    expect(await statuses(ready)).toEqual(["ADMIN_APPROVED", "COMPLETED"]);
    expect(await statuses(live)).toEqual(["PUBLISHED", "COMPLETED"]);
  });

  it("the client's decision on the shared calendar moves both, and feedback stays visible to the client", async () => {
    const ok = await pair("IN_REVIEW", { internalApprovalStatus: "APPROVED" });
    expect((await share("approve", ok.post.id)).status).toBe(200);
    expect(await statuses(ok)).toEqual(["ADMIN_APPROVED", "COMPLETED"]);
    expect((await share("reject", ok.post.id, { reason: "Too late" })).status).toBe(409);

    for (const [action, approval] of [["reject", "REJECTED"], ["request-changes", "NEEDS_CHANGES"]]) {
      const p = await pair("IN_REVIEW", { internalApprovalStatus: "APPROVED" });
      expect((await share(action, p.post.id, { reason: "New music", description: "New music" })).status).toBe(200);
      expect(await statuses(p)).toEqual(["PRODUCTION", "IN_PROGRESS"]);
      expect((await postRow(p.post.id)).approvalStatus).toBe(approval);
      const task = await taskRow(p.task.id);
      expect(task.priority).toBe("URGENT");
      expect(task.assignmentNote).toMatch(/New music/);
      const shown = (await request(app).get(`/api/public/calendar/${shareToken}`)).body.posts.find((x: any) => x.id === p.post.id);
      expect([shown.status, shown.approvalStatus]).toEqual(["IN_REVIEW", approval]);
      expect((await share("approve", p.post.id)).status).toBe(409);
    }
  });

  it("status edits move the task; approval, scheduling and publishing cannot be skipped by an edit", async () => {
    const p = await pair("IDEA");
    for (const status of ["ADMIN_APPROVED", "SCHEDULED", "PUBLISHED"]) expect((await as(root).patch(p.url, { status })).status).toBe(409);
    expect((await as(root).patch(p.url, { approvalStatus: "APPROVED" })).status).toBe(409);
    expect((await as(root).patch(p.url, { status: "IN_REVIEW" })).status).toBe(200);
    expect(await statuses(p)).toEqual(["IN_REVIEW", "IN_REVIEW"]);

    const back = await pair("SCHEDULED", OK);
    expect((await as(root).patch(back.url, { status: "PRODUCTION" })).body.approvalStatus).toBe("PENDING");
    expect(await statuses(back)).toEqual(["PRODUCTION", "IN_PROGRESS"]);

    const live = await pair("PUBLISHED", OK);
    expect((await as(root).patch(live.url, { status: "PRODUCTION" })).status).toBe(409);
    expect(await statuses(live)).toEqual(["PUBLISHED", "COMPLETED"]);
  });
});

describe("the task moves its post", () => {
  const move = (u: SeededUser, p: { task: { id: string } }, status: string, extra: any = {}) => as(u).patch(`/api/tasks/${p.task.id}`, { status, ...extra });

  it("review and back", async () => {
    const p = await pair("PRODUCTION");
    expect((await move(root, p, "IN_REVIEW")).status).toBe(200);
    expect(await statuses(p)).toEqual(["IN_REVIEW", "IN_REVIEW"]);
    expect((await move(root, p, "IN_PROGRESS")).status).toBe(200);
    expect(await statuses(p)).toEqual(["PRODUCTION", "IN_PROGRESS"]);
    expect((await postRow(p.post.id)).needsRevision).toBe("true");
  });

  it("done approves a post in review, and nothing earlier", async () => {
    const p = await pair("IN_REVIEW");
    expect((await move(root, p, "COMPLETED")).status).toBe(200);
    expect(await statuses(p)).toEqual(["ADMIN_APPROVED", "COMPLETED"]);

    const early = await pair("PRODUCTION");
    const res = await move(root, early, "COMPLETED");
    expect(res.status).toBe(409);
    expect(res.body.error.message).toMatch(/Send it for review first/);
    expect(await statuses(early)).toEqual(["PRODUCTION", "IN_PROGRESS"]);
  });

  it("an employee cannot approve a post by finishing its task", async () => {
    const p = await pair("IN_REVIEW");
    // The task board turns an employee's "done" into a submission for review.
    expect((await move(editor, p, "COMPLETED")).body.status).toBe("IN_REVIEW");
    expect(await statuses(p)).toEqual(["IN_REVIEW", "IN_REVIEW"]);
  });

  it.each(["ADMIN_APPROVED", "SCHEDULED", "PUBLISHED", "COMPLETED"])("reopening the task never pulls back a post that is %s", async (from) => {
    const p = await pair(from, OK);
    expect((await move(root, p, "IN_PROGRESS")).status).toBe(409);
    expect(await statuses(p)).toEqual([from, "COMPLETED"]);
  });

  it("a new deliverables link becomes the creative in production, never on an approved post", async () => {
    const p = await pair("PRODUCTION");
    expect((await as(root).patch(`/api/tasks/${p.task.id}`, { deliverables: B })).status).toBe(200);
    expect((await postRow(p.post.id)).assetsLink).toBe(B);
    const approved = await pair("ADMIN_APPROVED", OK);
    await as(root).patch(`/api/tasks/${approved.task.id}`, { deliverables: B });
    const row = await postRow(approved.post.id);
    expect([row.assetsLink, row.status, row.approvalStatus]).toEqual([A, "ADMIN_APPROVED", "APPROVED"]);
  });
});

describe("replacing the creative", () => {
  const ways: Array<[string, (url: string) => Promise<request.Response>]> = [
    ["edit", async (url) => as(root).patch(url, { assetsLink: B })],
    ["new version", async (url) => as(root).post(`${url}/versions`, { fileUrl: B, fileName: "b.mp4" })],
    ["different final file", async (url) => as(root).post(`${url}/final-upload`, finalFile(B))],
  ];
  it.each(ways)("%s: withdraws the approval, reopens the task, and is refused once live", async (_name, replace) => {
    for (const status of ["ADMIN_APPROVED", "SCHEDULED"]) {
      const p = await pair(status, OK);
      expect((await replace(p.url)).status).toBeLessThan(300);
      const row = await postRow(p.post.id);
      expect([row.approvalStatus, row.internalApprovalStatus, row.assetsLink]).toEqual(["PENDING", "PENDING", B]);
      expect(await statuses(p)).toEqual(["IN_REVIEW", "IN_REVIEW"]);
    }
    for (const status of ["PUBLISHED", "COMPLETED"]) {
      const p = await pair(status, OK);
      expect((await replace(p.url)).status).toBe(409);
      expect((await postRow(p.post.id)).assetsLink).toBe(A);
    }
  });

  it("cannot be changed and published in one save", async () => {
    const p = await pair("ADMIN_APPROVED", OK);
    expect((await as(root).patch(p.url, { assetsLink: B, status: "PUBLISHED" })).status).toBe(409);
    expect((await postRow(p.post.id)).assetsLink).toBe(A);
  });
});

describe("publishing", () => {
  it.each([["IN_REVIEW", OK], ["PRODUCTION", OK], ["SCHEDULED", { approvalStatus: "PENDING", internalApprovalStatus: "APPROVED" }], ["COMPLETED", OK], ["CANCELLED", OK]])(
    "is refused for a %s post without a valid approval",
    async (status, approvals) => {
      const p = await pair(status, { ...approvals, finalUploadStatus: "UPLOADED" });
      expect((await as(root).post(`${p.url}/publish`, EVIDENCE)).status).toBe(409);
      expect((await as(root).patch(p.url, { status: "PUBLISHED" })).status).toBe(409);
      expect((await postRow(p.post.id)).status).toBe(status);
    },
  );

  it("final file, publish, correct the link, verify: the task stays done", async () => {
    const p = await pair("SCHEDULED", OK, "IN_REVIEW");
    const upload = await as(root).post(`${p.url}/final-upload`, finalFile(A));
    expect([upload.status, upload.body.status, upload.body.approvalStatus]).toEqual([200, "SCHEDULED", "APPROVED"]);
    expect((await as(root).post(`${p.url}/verify-publication`)).status).toBe(400);
    expect((await as(root).post(`${p.url}/publish`, EVIDENCE)).status).toBe(200);
    expect(await statuses(p)).toEqual(["PUBLISHED", "COMPLETED"]);

    const fixed = await as(root).post(`${p.url}/publish`, { ...EVIDENCE, publishedUrl: "https://instagram.com/p/2" });
    expect([fixed.status, fixed.body.status, fixed.body.publishedUrl]).toEqual([200, "PUBLISHED", "https://instagram.com/p/2"]);

    expect((await as(root).post(`${p.url}/verify-publication`)).status).toBe(200);
    expect(await statuses(p)).toEqual(["COMPLETED", "COMPLETED"]);
    expect((await as(root).post(`${p.url}/verify-publication`)).status).toBe(409);
    expect((await as(root).post(`${p.url}/publish`, EVIDENCE)).status).toBe(409);
  });

  it("the assigned publisher may mark an approved, scheduled post posted", async () => {
    const p = await pair("SCHEDULED", { ...OK, publisherId: editor.id });
    expect((await as(editor).patch(p.url, { status: "POSTED" })).status).toBe(200);
    expect(await statuses(p)).toEqual(["POSTED", "COMPLETED"]);
    const waiting = await pair("SCHEDULED", { publisherId: editor.id });
    expect((await as(editor).patch(waiting.url, { status: "POSTED" })).status).toBe(409);
  });

  it("a post marked done without a link can get it afterwards", async () => {
    const p = await pair("ADMIN_APPROVED", OK);
    expect((await as(root).patch(p.url, { status: "PUBLISHED" })).status).toBe(200);
    expect((await as(root).post(`${p.url}/verify-publication`)).status).toBe(400);
    expect((await as(root).post(`${p.url}/publish`, EVIDENCE)).status).toBe(200);
    expect((await as(root).post(`${p.url}/verify-publication`)).status).toBe(200);
  });
});
