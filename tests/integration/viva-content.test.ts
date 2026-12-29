// Regressions from the content review: the client portal and share link, partial saves of a post, comments, idea
// promotion, Delivery Truth and the AI billing figures.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { eq, inArray } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  clientCalendarSharesTable,
  clientsTable,
  contentIdeasTable,
  contentPostsTable,
  invoicesTable,
  paymentsTable,
  proposalsTable,
  taskEventsTable,
  tasksTable,
  usersTable,
} from "@workspace/db/schema";
import app from "../../artifacts/api-server/src/app";
import { API_ORIGIN_HEADERS, bearer, createClient, createRoot, createUser, type SeededUser } from "../security/helpers";

const as = (u: SeededUser) => ({
  get: (url: string) => request(app).get(url).set(bearer(u.token)),
  post: (url: string, body: any = {}) => request(app).post(url).set(bearer(u.token)).set(API_ORIGIN_HEADERS).send(body),
  patch: (url: string, body: any = {}) => request(app).patch(url).set(bearer(u.token)).set(API_ORIGIN_HEADERS).send(body),
  delete: (url: string) => request(app).delete(url).set(bearer(u.token)).set(API_ORIGIN_HEADERS),
});

let root: SeededUser;
let reportsOnly: SeededUser;
let contentUser: SeededUser;
let clientId: string;
let shareToken: string;
const portalToken = `portal-${crypto.randomUUID()}`;

async function newPost(values: Partial<typeof contentPostsTable.$inferInsert> = {}) {
  const [row] = await db
    .insert(contentPostsTable)
    .values({ title: "Viva post", clientId, platform: "INSTAGRAM", contentType: "POST", status: "IDEA", ...values })
    .returning();
  return row;
}
const reload = async (id: string) => (await db.select().from(contentPostsTable).where(eq(contentPostsTable.id, id)))[0];

beforeAll(async () => {
  root = await createRoot();
  reportsOnly = await createUser({ systemRole: "EMPLOYEE", allowedModules: ["reports"], name: "Reports Only" });
  contentUser = await createUser({ systemRole: "EMPLOYEE", allowedModules: ["content"], name: "Content Person" });
  clientId = await createClient(reportsOnly.id);
  await db.update(clientsTable).set({ portalToken }).where(eq(clientsTable.id, clientId));
  shareToken = crypto.randomUUID();
  await db.insert(clientCalendarSharesTable).values({ id: crypto.randomUUID(), clientId, shareToken, isRevoked: "false" });
});

afterAll(async () => {
  const invoices = await db.select({ id: invoicesTable.id }).from(invoicesTable).where(eq(invoicesTable.clientId, clientId));
  if (invoices.length) {
    await db.delete(paymentsTable).where(inArray(paymentsTable.invoiceId, invoices.map((i) => i.id)));
    await db.delete(invoicesTable).where(eq(invoicesTable.clientId, clientId));
  }
  await db.delete(proposalsTable).where(eq(proposalsTable.clientId, clientId));
  const posts = await db.select({ task: contentPostsTable.linkedTaskId }).from(contentPostsTable).where(eq(contentPostsTable.clientId, clientId));
  await db.delete(contentPostsTable).where(eq(contentPostsTable.clientId, clientId));
  const taskIds = posts.map((p) => p.task).filter((id): id is string => Boolean(id));
  if (taskIds.length) await db.delete(tasksTable).where(inArray(tasksTable.id, taskIds));
  await db.delete(contentIdeasTable).where(eq(contentIdeasTable.clientId, clientId));
  await db.delete(clientsTable).where(eq(clientsTable.id, clientId)).catch(() => {});
  await db.delete(usersTable).where(inArray(usersTable.id, [root.id, reportsOnly.id, contentUser.id])).catch(() => {});
});

describe("client portal", () => {
  it("shows only issued invoices and sent proposals, with what is still owed", async () => {
    const tag = crypto.randomUUID().slice(0, 8);
    const invoice = async (name: string, status: string, deletedAt: Date | null = null) =>
      (await db.insert(invoicesTable).values({ number: `${name}-${tag}`, clientId, status, subtotal: 1000, total: 1000, deletedAt }).returning())[0];
    const sent = await invoice("SENT", "SENT");
    await invoice("DRAFT", "DRAFT");
    await invoice("CANCELLED", "CANCELLED");
    await invoice("DELETED", "SENT", new Date());
    await db.insert(paymentsTable).values({ invoiceId: sent.id, amount: 300, tdsAmount: 100 });
    for (const [title, status, deletedAt] of [["sent", "SENT", null], ["draft", "DRAFT", null], ["revoked", "REVOKED", null], ["gone", "SENT", new Date()]] as const) {
      await db.insert(proposalsTable).values({ title, clientId, status, deletedAt });
    }

    const res = await request(app).get(`/api/public/portal/${portalToken}`);
    expect(res.status).toBe(200);
    expect(res.body.invoices.map((i: any) => i.number)).toEqual([`SENT-${tag}`]);
    expect(Number(res.body.invoices[0].paidAmount)).toBe(400);
    expect(Number(res.body.invoices[0].balanceDue)).toBe(600);
    expect(res.body.proposals.map((p: any) => p.title)).toEqual(["sent"]);
  });
});

describe("proposal link", () => {
  it("cannot be signed after its valid-until day, and says it expired", async () => {
    const token = crypto.randomUUID();
    const [proposal] = await db
      .insert(proposalsTable)
      .values({ title: "Old offer", clientId, status: "SENT", value: 1000, validUntil: "2020-01-01", shareToken: token })
      .returning();
    expect((await request(app).get(`/api/public/proposals/${token}`)).body.expired).toBe(true);

    const res = await request(app).post(`/api/public/proposals/${token}/accept`).set(API_ORIGIN_HEADERS).send({ signatureName: "Late Signer" });
    expect(res.status).toBe(409);
    expect(JSON.stringify(res.body)).toMatch(/expired/i);
    const [after] = await db.select().from(proposalsTable).where(eq(proposalsTable.id, proposal.id));
    expect([after.status, after.signedAt]).toEqual(["SENT", null]);
  });
});

describe("client share link", () => {
  const act = (action: string, postId: string, body: any = { reason: "No", feedback: "Change it", description: "Change it" }) =>
    request(app).post(`/api/public/calendar/${shareToken}/${action}/${postId}`).set(API_ORIGIN_HEADERS).send(body);

  it("cannot decide on an idea, an internally unapproved post or a published one", async () => {
    const posts = [
      await newPost({ status: "IDEA" }),
      await newPost({ status: "IN_REVIEW", internalApprovalStatus: "PENDING" }),
      await newPost({ status: "PUBLISHED", internalApprovalStatus: "APPROVED" }),
    ];
    for (const post of posts) {
      for (const action of ["approve", "reject", "request-changes"]) {
        expect((await act(action, post.id)).status).toBe(409);
      }
      expect((await reload(post.id)).status).toBe(post.status);
    }
  });

  it("can approve a post that passed internal review, and never shows internal notes", async () => {
    const ready = await newPost({ status: "IN_REVIEW", internalApprovalStatus: "APPROVED" });
    await newPost({ status: "PRODUCTION", internalApprovalStatus: "CHANGES_REQUESTED", approvalStatus: "PENDING", rejectionNote: "internal: the editor was careless" });
    const cancelled = await newPost({ status: "CANCELLED" });

    const calendar = await request(app).get(`/api/public/calendar/${shareToken}`);
    expect(calendar.status).toBe(200);
    expect(JSON.stringify(calendar.body)).not.toContain("careless");
    expect(calendar.body.posts.map((p: any) => p.id)).toContain(ready.id);
    expect(calendar.body.posts.map((p: any) => p.id)).not.toContain(cancelled.id);

    expect((await act("approve", ready.id)).status).toBe(200);
    expect((await reload(ready.id)).approvalStatus).toBe("APPROVED");
  });
});

describe("saving a content post", () => {
  it("clears a caption and a date, and accepts unchanged values the form cannot choose", async () => {
    const post = await newPost({ contentType: "STATIC_POST", caption: "Old", scheduledAt: "2099-01-10" });
    const res = await as(root).patch(`/api/content/${post.id}`, { contentType: "STATIC_POST", caption: null, scheduledAt: null });
    expect(res.status).toBe(200);
    const after = await reload(post.id);
    expect([after.caption, after.scheduledAt, after.contentType]).toEqual([null, null, "STATIC_POST"]);
  });

  it("withdraws approval when the creative changes and refuses it once published", async () => {
    const approved = await newPost({ status: "ADMIN_APPROVED", internalApprovalStatus: "APPROVED", approvalStatus: "APPROVED", assetsLink: "https://example.com/a.jpg" });
    const res = await as(root).patch(`/api/content/${approved.id}`, { assetsLink: "https://example.com/b.jpg" });
    expect(res.status).toBe(200);
    expect([res.body.status, res.body.approvalStatus]).toEqual(["IN_REVIEW", "PENDING"]);

    const live = await newPost({ status: "PUBLISHED", assetsLink: "https://example.com/a.jpg" });
    expect((await as(root).patch(`/api/content/${live.id}`, { assetsLink: "https://example.com/b.jpg" })).status).toBe(409);
  });

  it("can be opened by id", async () => {
    const post = await newPost();
    const res = await as(root).get(`/api/content/${post.id}`);
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(post.id);
  });

  it("records the linked task as completed, and reopened, for Daily Operations", async () => {
    const [task] = await db.insert(tasksTable).values({ title: "Produce it", status: "IN_PROGRESS" }).returning();
    const post = await newPost({ status: "SCHEDULED", approvalStatus: "APPROVED", internalApprovalStatus: "APPROVED", linkedTaskId: task.id, scheduledAt: "2099-04-01" });
    const events = async () =>
      (await db.select().from(taskEventsTable).where(eq(taskEventsTable.taskId, task.id)).orderBy(taskEventsTable.occurredAt)).map((e) => e.eventType);

    expect((await as(root).patch(`/api/content/${post.id}`, { status: "PUBLISHED" })).status).toBe(200);
    expect(await events()).toEqual(["COMPLETED"]);

    const second = await newPost({ status: "ADMIN_APPROVED", internalApprovalStatus: "APPROVED", linkedTaskId: task.id, caption: "Approved text" });
    // Rewriting an approved caption sends the post, and its task, back to review.
    expect((await as(root).patch(`/api/content/${second.id}`, { caption: "New text" })).status).toBe(200);
    expect(await events()).toEqual(["COMPLETED", "REOPENED"]);
  });

  it("adds and removes comments one at a time; a save never replaces the list and client feedback stays", async () => {
    const post = await newPost({ comments: [{ id: "client-1", userId: null, comment: "From the client" }] as any });
    const added = await as(contentUser).post(`/api/content/${post.id}/comments/pin`, { comment: "From the team" });
    expect(added.status).toBe(201);
    expect((await as(root).patch(`/api/content/${post.id}`, { comments: [] })).status).toBe(200);
    expect((await reload(post.id)).comments).toHaveLength(2);

    expect((await as(root).delete(`/api/content/${post.id}/comments/client-1`)).status).toBe(403);
    expect((await as(contentUser).delete(`/api/content/${post.id}/comments/${added.body.comment.id}`)).status).toBeLessThan(300);
    expect((await reload(post.id)).comments).toHaveLength(1);
  });
});

describe("ideation", () => {
  it("turns an approved static idea into a post the calendar can save, linked to its task", async () => {
    const [idea] = await db
      .insert(contentIdeasTable)
      .values({ clientId, month: "2099-02", title: "Static idea", contentType: "STATIC_POST", status: "SUBMITTED_FOR_REVIEW" })
      .returning();
    const res = await as(root).post(`/api/ideation/ideas/${idea.id}/review`, { action: "APPROVED" });
    expect(res.status).toBe(200);
    const post = await reload(res.body.linkedContentPostId);
    expect(post.contentType).toBe("POST");
    expect(post.linkedTaskId).toBeTruthy();
  });

  it("tells each account what it may do", async () => {
    const res = await as(contentUser).get("/api/ideation/access");
    expect(res.body).toEqual({ create: true, edit: true, approve: false });
  });
});

describe("Delivery Truth", () => {
  it("shows a reports-only account its own clients instead of an error", async () => {
    const month = "2099-03";
    await newPost({ title: "Marked published", status: "PUBLISHED", scheduledAt: `${month}-05` });
    const otherClient = await createClient();
    await db.insert(contentPostsTable).values({ title: "Someone else's", clientId: otherClient, scheduledAt: `${month}-06` });

    const res = await as(reportsOnly).get(`/api/delivery-truth/dashboard?month=${month}`);
    expect(res.status).toBe(200);
    expect(res.body.deliverables.map((d: any) => [d.title, d.publishingStatus])).toEqual([["Marked published", "Published"]]);
    expect(res.body.clientDeliveries.map((c: any) => c.clientId)).toEqual([clientId]);
    expect((await as(reportsOnly).get(`/api/delivery-truth/snapshots?month=${month}`)).status).toBe(200);
    expect((await as(reportsOnly).get(`/api/delivery-truth/dashboard?month=${month}&clientId=${otherClient}`)).status).toBe(403);

    await db.delete(contentPostsTable).where(eq(contentPostsTable.clientId, otherClient));
    await db.delete(clientsTable).where(eq(clientsTable.id, otherClient));
  });
});

describe("AI helpers", () => {
  it("reports which forms an account may fill", async () => {
    const res = await as(contentUser).get("/api/ai/status");
    expect(res.status).toBe(200);
    expect(res.body.contexts).toContain("content-post");
    expect(res.body.contexts).not.toContain("invoice");
  });
});
