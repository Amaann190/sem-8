// What a client sees and decides through the shared calendar and the client portal.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { eq } from "drizzle-orm";
import { db } from "@workspace/db";
import { clientCalendarSharesTable, clientsTable, contentPostsTable } from "@workspace/db/schema";
import app from "../../artifacts/api-server/src/app";
import { API_ORIGIN_HEADERS, createClient } from "../security/helpers";

let clientId: string;
const shareToken = crypto.randomUUID();
const portalToken = crypto.randomUUID();
const OLD = "https://example.com/a.mp4";
const NEW = "https://example.com/b.mp4";

const addPost = async (values: Partial<typeof contentPostsTable.$inferInsert> = {}) =>
  (
    await db
      .insert(contentPostsTable)
      .values({ title: "Reel", clientId, platform: "INSTAGRAM", contentType: "REEL", status: "IN_REVIEW", internalApprovalStatus: "APPROVED", scheduledAt: "2099-01-01", assetsLink: OLD, ...values })
      .returning()
  )[0];
const row = async (id: string) => (await db.select().from(contentPostsTable).where(eq(contentPostsTable.id, id)))[0];
const decide = (action: string, id: string, body: object = {}) =>
  request(app).post(`/api/public/calendar/${shareToken}/${action}/${id}`).set(API_ORIGIN_HEADERS).send(body);
const seen = async (view: "calendar" | "portal", id: string) => {
  const res = await request(app).get(`/api/public/${view}/${view === "calendar" ? shareToken : portalToken}`);
  expect(res.status).toBe(200);
  return res.body.posts.find((p: any) => p.id === id);
};

const ACTIONS = [
  ["reject", { reason: "Wrong logo" }, "REJECTED", "PRODUCTION"],
  ["request-changes", { subject: "Logo", description: "Wrong logo" }, "NEEDS_CHANGES", "PRODUCTION"],
  ["approve", {}, "APPROVED", "ADMIN_APPROVED"],
] as const;

beforeAll(async () => {
  clientId = await createClient();
  await db.update(clientsTable).set({ portalToken }).where(eq(clientsTable.id, clientId));
  await db.insert(clientCalendarSharesTable).values({ id: crypto.randomUUID(), clientId, shareToken, isRevoked: "false" });
});

afterAll(async () => {
  await db.delete(contentPostsTable).where(eq(contentPostsTable.clientId, clientId));
  await db.delete(clientCalendarSharesTable).where(eq(clientCalendarSharesTable.clientId, clientId));
  await db.delete(clientsTable).where(eq(clientsTable.id, clientId));
});

describe("a post the client sent back", () => {
  it.each(ACTIONS.slice(0, 2))("stays on the calendar and the portal after %s", async (action, body, approval) => {
    const post = await addPost();
    expect((await decide(action, post.id, body)).status).toBe(200);
    expect((await row(post.id)).status).toBe("PRODUCTION");
    for (const view of ["calendar", "portal"] as const) {
      const shown = await seen(view, post.id);
      expect([shown?.status, shown?.approvalStatus, shown?.canReview], view).toEqual(["IN_REVIEW", approval, false]);
      expect(shown.rejectionNote).toContain("Wrong logo");
    }
  });

  it("a post in production that the client never decided on is on neither", async () => {
    const posts = [
      await addPost({ status: "PRODUCTION", internalApprovalStatus: "PENDING" }),
      await addPost({ status: "PRODUCTION", internalApprovalStatus: "REJECTED", approvalStatus: "REJECTED", rejectionNote: "Private" }),
    ];
    for (const post of posts) for (const view of ["calendar", "portal"] as const) expect(await seen(view, post.id)).toBeUndefined();
  });
});

describe("a decision counts for the version the client looked at", () => {
  it.each(ACTIONS)("%s", async (action, body, approval, status) => {
    const post = await addPost();
    const opened = await seen("calendar", post.id);
    expect(opened.version).toBe(post.version);
    // The team replaces the creative and approves it again while the client still looks at the old one.
    await db.update(contentPostsTable).set({ assetsLink: NEW, version: post.version + 2 }).where(eq(contentPostsTable.id, post.id));

    const stale = await decide(action, post.id, { ...body, version: opened.version });
    expect(stale.status).toBe(409);
    expect(stale.body.error).toEqual({ message: "This post changed after you opened it. Please look at the new version, then decide.", code: "VERSION_CONFLICT" });
    expect(await row(post.id)).toMatchObject({ status: "IN_REVIEW", version: post.version + 2, rejectionNote: null });

    const latest = await seen("calendar", post.id);
    expect(latest.assetsLink).toBe(NEW);
    const done = await decide(action, post.id, { ...body, version: latest.version });
    expect([done.status, done.body.approvalStatus, done.body.version]).toEqual([200, approval, latest.version + 1]);
    expect((await row(post.id)).status).toBe(status);
  });

  it.each(ACTIONS)("%s without a version works as before, and a wrong type is refused", async (action, body, approval) => {
    const post = await addPost({ version: 7 });
    for (const version of ["7", null, 1.5]) expect((await decide(action, post.id, { ...body, version })).status).toBe(400);
    const res = await decide(action, post.id, body);
    expect([res.status, res.body.approvalStatus]).toEqual([200, approval]);
  });

  it("a change that lands while the decision waits for the post is noticed too", async () => {
    const post = await addPost();
    let pending: Promise<any> | undefined;
    await db.transaction(async (tx) => {
      await tx.select().from(contentPostsTable).where(eq(contentPostsTable.id, post.id)).for("update");
      pending = decide("approve", post.id, { version: post.version }).then((r) => r);
      await new Promise((r) => setTimeout(r, 700));
      await tx.update(contentPostsTable).set({ assetsLink: NEW, version: post.version + 1 }).where(eq(contentPostsTable.id, post.id));
    });
    const res = await pending;
    expect([res.status, res.body.code]).toEqual([409, "VERSION_CONFLICT"]);
    expect((await row(post.id)).status).toBe("IN_REVIEW");
  });
});

describe("a portal link that does not work", () => {
  it("tells the client what to do, the same for an unknown and an over-long token", async () => {
    for (const token of [crypto.randomUUID(), "x".repeat(200)]) {
      const res = await request(app).get(`/api/public/portal/${token}`);
      expect([res.status, res.body.error.message]).toEqual([404, "This portal link is not valid. Please ask your account manager for a new one."]);
    }
  });
});
