// The links a client opens without signing in: which link works, which post it reaches, and what each answer contains.
// Covered elsewhere: decisions and versions (public-client-review, content-integrity), portal link revoked or expired
// (portal-revoke), portal invoices and expired proposals (viva-content), proposal prices (phase5-followups).
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { eq, inArray, sql } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  auditLogsTable,
  clientCalendarSharesTable,
  clientsTable,
  contentPostsTable,
  invoicesTable,
  projectMilestonesTable,
  projectsTable,
  proposalsTable,
  quotationsTable,
  usersTable,
} from "@workspace/db/schema";
import app from "../../artifacts/api-server/src/app";
import { CONTENT_STATUS_TRANSITIONS } from "../../artifacts/api-server/src/lib/contentStages";
import { NotificationService } from "../../artifacts/api-server/src/services/notificationService";
import { API_ORIGIN_HEADERS, bearer, createClient, createRoot, type SeededUser } from "../security/helpers";

// This file makes more calls than the public limit allows. Hoisted: the app reads the limit when it is imported.
vi.hoisted(() => {
  process.env.PUBLIC_RATE_LIMIT_MAX = "100000";
});

type PostValues = Partial<typeof contentPostsTable.$inferInsert>;

let root: SeededUser;
const clientIds: string[] = [];

const newClient = async (values: Partial<typeof clientsTable.$inferInsert> = {}) => {
  const id = await createClient();
  clientIds.push(id);
  const portalToken = crypto.randomUUID();
  await db.update(clientsTable).set({ portalToken, ...values }).where(eq(clientsTable.id, id));
  return { id, portalToken };
};
const newShare = async (clientId: string, values: Partial<typeof clientCalendarSharesTable.$inferInsert> = {}) =>
  (await db.insert(clientCalendarSharesTable).values({ clientId, shareToken: crypto.randomUUID(), isRevoked: "false", ...values }).returning())[0];
/** By default a post the client can decide on. */
const newPost = async (clientId: string, values: PostValues = {}) =>
  (
    await db
      .insert(contentPostsTable)
      .values({ title: "Reel", clientId, platform: "INSTAGRAM", contentType: "REEL", status: "IN_REVIEW", internalApprovalStatus: "APPROVED", scheduledAt: "2099-01-01", ...values })
      .returning()
  )[0];
const postRow = async (id: string) => (await db.select().from(contentPostsTable).where(eq(contentPostsTable.id, id)))[0];
const postsOf = (clientId: string) => db.select().from(contentPostsTable).where(eq(contentPostsTable.clientId, clientId));

const open = (path: string) => request(app).get(`/api/public/${path}`);
const send = (path: string, body: object = {}) => request(app).post(`/api/public/${path}`).set(API_ORIGIN_HEADERS).send(body);
/** A missing field or one of the wrong type is refused by the body check, which names the field; an unusable text by the route. */
const expectRefused = (res: request.Response, field: string, sent: unknown, message: string) => {
  const text = expect.stringMatching(sent === undefined ? new RegExp(`^${field} is required$`) : new RegExp(`^${field}: `));
  expect([res.status, res.body.error?.message], String(sent)).toEqual([400, typeof sent === "string" ? message : text]);
};
const manage = (method: "post" | "patch", path: string, body: object = {}) =>
  request(app)[method](`/api/content/shares/${path}`).set(bearer(root.token)).set(API_ORIGIN_HEADERS).send(body);

/** Everything a client can send about one post. */
const POST_ACTIONS = [
  ["approve", (id: string) => `approve/${id}`, {}],
  ["reject", (id: string) => `reject/${id}`, { reason: "Wrong logo" }],
  ["request-changes", (id: string) => `request-changes/${id}`, { subject: "Logo", description: "Wrong logo" }],
  ["pin-comment", (id: string) => `posts/${id}/pin-comment`, { comment: "Look here" }],
] as const;

beforeAll(async () => {
  root = await createRoot();
});

afterAll(async () => {
  if (clientIds.length) {
    await db.delete(quotationsTable).where(inArray(quotationsTable.clientId, clientIds));
    await db.delete(proposalsTable).where(inArray(proposalsTable.clientId, clientIds));
    await db.delete(invoicesTable).where(inArray(invoicesTable.clientId, clientIds));
    await db.delete(projectsTable).where(inArray(projectsTable.clientId, clientIds));
    await db.delete(contentPostsTable).where(inArray(contentPostsTable.clientId, clientIds));
    await db.delete(clientsTable).where(inArray(clientsTable.id, clientIds)); // removes the shares too
  }
  await db.delete(auditLogsTable).where(eq(auditLogsTable.adminUserId, root.id));
  await db.delete(usersTable).where(eq(usersTable.id, root.id)).catch(() => {});
});

describe("a calendar link that no longer works", () => {
  /** Opens the calendar and tries every action with this token; all must answer the same and change nothing. */
  async function expectClosed(token: string, clientId: string, status: number, message: string) {
    const post = await newPost(clientId);
    const answers = [await open(`calendar/${token}`), await send(`calendar/${token}/ideas`, { title: "Idea" })];
    for (const [, path, body] of POST_ACTIONS) answers.push(await send(`calendar/${token}/${path(post.id)}`, body));
    for (const res of answers) {
      expect([res.status, res.body.error?.message], res.request.url).toEqual([status, message]);
      expect(res.body).not.toHaveProperty("posts");
    }
    expect(await postRow(post.id)).toEqual(post);
    expect(await postsOf(clientId)).toHaveLength(1);
  }

  it("turned off by the team: 410", async () => {
    const { id } = await newClient();
    const share = await newShare(id);
    expect((await open(`calendar/${share.shareToken}`)).status).toBe(200);
    expect((await manage("patch", share.id, { isRevoked: true })).status).toBe(200);
    await expectClosed(share.shareToken, id, 410, "This share link has been disabled or revoked");
  });

  it("expired: 410", async () => {
    const { id } = await newClient();
    const share = await newShare(id, { expiresAt: new Date(Date.now() + 60_000) });
    expect((await open(`calendar/${share.shareToken}`)).status).toBe(200);
    await db.update(clientCalendarSharesTable).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(clientCalendarSharesTable.id, share.id));
    await expectClosed(share.shareToken, id, 410, "This share link has expired");
  });

  it("unknown: 404", async () => {
    const { id } = await newClient();
    await expectClosed(crypto.randomUUID(), id, 404, "Share link not found");
  });

  it("replaced by a new one: the old token is 404, the new one works", async () => {
    const { id } = await newClient();
    const share = await newShare(id);
    const renewed = await manage("post", `${share.id}/regenerate`);
    expect(renewed.status).toBe(200);
    expect((await open(`calendar/${renewed.body.shareToken}`)).status).toBe(200);
    await expectClosed(share.shareToken, id, 404, "Share link not found");
  });

  it("of a deleted client: 404", async () => {
    const { id } = await newClient();
    const share = await newShare(id);
    await db.update(clientsTable).set({ deletedAt: new Date() }).where(eq(clientsTable.id, id));
    await expectClosed(share.shareToken, id, 404, "Share link not found");
  });

  it("the ids of the link, the client and a post, and ?token=, open nothing", async () => {
    const { id, portalToken } = await newClient();
    const share = await newShare(id);
    const post = await newPost(id);
    for (const wrong of [share.id, id, post.id, portalToken]) {
      for (const path of [`calendar/${wrong}`, `calendar/${wrong}?token=${share.shareToken}`]) expect((await open(path)).status, path).toBe(404);
      expect((await send(`calendar/${wrong}/approve/${post.id}?token=${share.shareToken}`)).status).toBe(404);
    }
    expect(await postRow(post.id)).toEqual(post);
    expect((await open(`calendar/${share.shareToken}`)).status).toBe(200);
  });
});

describe("a post of another client", () => {
  it.each(POST_ACTIONS)("%s answers 404 and changes nothing", async (_name, path, body) => {
    const mine = await newShare((await newClient()).id);
    const theirs = await newPost((await newClient()).id);
    for (const id of [theirs.id, crypto.randomUUID()]) {
      const res = await send(`calendar/${mine.shareToken}/${path(id)}`, body);
      expect([res.status, res.body.error?.message]).toEqual([404, "Content item not found"]);
    }
    expect(await postRow(theirs.id)).toEqual(theirs);
  });
});

describe("what the client sees and can do at each stage", () => {
  // stage, other values, shown to the client, open for a decision
  const STAGES: [status: string, values: PostValues, shown: boolean, decidable: boolean][] = [
    // Today an idea is on the calendar whoever wrote it, and a post in review is there before the manager approved it.
    ["IDEA", { internalApprovalStatus: "PENDING" }, true, false],
    ["IN_REVIEW", { internalApprovalStatus: "PENDING" }, true, false],
    ["IN_REVIEW", {}, true, true],
    ["SCRIPTING", {}, false, false],
    ["SHOOTING", {}, false, false],
    ["DESIGNING", {}, false, false],
    ["PRODUCTION", {}, false, false],
    ["ADMIN_APPROVED", { approvalStatus: "APPROVED" }, true, false],
    ["SCHEDULED", { approvalStatus: "APPROVED" }, true, false],
    ["SCHEDULING", { approvalStatus: "APPROVED" }, true, false],
    ["PUBLISHED", { approvalStatus: "APPROVED" }, true, false],
    ["POSTED", { approvalStatus: "APPROVED" }, true, false],
    ["COMPLETED", { approvalStatus: "APPROVED" }, true, false],
    ["CANCELLED", { approvalStatus: "APPROVED" }, false, false],
    // Sent back by the client: visible while it is in production, not in another stage of the team.
    ["PRODUCTION", { approvalStatus: "NEEDS_CHANGES" }, true, false],
    ["PRODUCTION", { approvalStatus: "REJECTED" }, true, false],
    ["DESIGNING", { approvalStatus: "NEEDS_CHANGES" }, false, false],
    // The manager sent it back, not the client.
    ["PRODUCTION", { approvalStatus: "REJECTED", internalApprovalStatus: "CHANGES_REQUESTED" }, false, false],
  ];

  it("the table names every stage", () => {
    expect([...new Set(STAGES.map(([status]) => status))].sort()).toEqual(Object.keys(CONTENT_STATUS_TRANSITIONS).sort());
  });

  it.each(STAGES)("%s %j: shown %s, can decide %s", async (status, values, shown, decidable) => {
    const { id, portalToken } = await newClient();
    const { shareToken } = await newShare(id);
    const post = await newPost(id, { status, ...values });

    for (const path of [`calendar/${shareToken}`, `portal/${portalToken}`]) {
      const res = await open(path);
      expect(res.status).toBe(200);
      expect(res.body.posts.map((p: any) => [p.id, p.canReview]), path).toEqual(shown ? [[post.id, decidable]] : []);
    }

    // A comment is taken exactly on the posts the client can see.
    const pin = await send(`calendar/${shareToken}/posts/${post.id}/pin-comment`, { comment: "Look here" });
    expect(pin.status, pin.text).toBe(shown ? 201 : 404);
    if (!shown) expect(pin.body.error.message).toBe("Content item not found");
    const before = await postRow(post.id);
    expect(before.comments ?? []).toHaveLength(shown ? 1 : 0);

    for (const [name, path, body] of POST_ACTIONS.slice(0, 3)) {
      const subject = decidable ? await newPost(id, { status, ...values }) : post;
      expect((await send(`calendar/${shareToken}/${path(subject.id)}`, body)).status, name).toBe(decidable ? 200 : 409);
    }
    expect(await postRow(post.id)).toEqual(before);
  });
});

describe("the answers contain these fields and no others", () => {
  const POST_KEYS = [
    "approvalStatus", "assetsLink", "canReview", "caption", "clientId", "contentType", "coverImageUrl", "format", "id", "ideation",
    "mediaFiles", "mediaUrls", "needsRevision", "platform", "rejectionNote", "scheduledAt", "script", "status", "title", "version",
  ];
  const keys = (value: object) => Object.keys(value).sort();

  it("calendar, every decision and an idea", async () => {
    const { id } = await newClient();
    const { shareToken } = await newShare(id, { label: "Autumn" });
    const inReview = await newPost(id);
    const calendar = await open(`calendar/${shareToken}`);
    expect(keys(calendar.body)).toEqual(["clientId", "clientLogo", "clientName", "expiresAt", "label", "posts"]);
    expect(calendar.body.posts.map(keys)).toEqual([POST_KEYS]);
    expect([calendar.headers["cache-control"], calendar.headers["referrer-policy"]]).toEqual(["no-store", "no-referrer"]);

    expect(keys((await send(`calendar/${shareToken}/approve/${inReview.id}`)).body)).toEqual(POST_KEYS);
    for (const action of ["reject", "request-changes"]) {
      expect(keys((await send(`calendar/${shareToken}/${action}/${(await newPost(id)).id}`, { reason: "No" })).body), action).toEqual(POST_KEYS);
    }
    expect(keys((await send(`calendar/${shareToken}/ideas`, { title: "Idea" })).body)).toEqual(POST_KEYS);
  });

  it("portal", async () => {
    const { id, portalToken } = await newClient();
    await newPost(id);
    const [project] = await db.insert(projectsTable).values({ name: "Site", clientId: id }).returning();
    await db.insert(projectMilestonesTable).values({ projectId: project.id, title: "Draft" });
    await db.insert(proposalsTable).values({ title: "Offer", clientId: id, status: "SENT", notes: "internal" });
    await db.insert(invoicesTable).values({ number: `PL-${id.slice(0, 8)}`, clientId: id, status: "SENT", subtotal: 100, total: 100 });

    const res = await open(`portal/${portalToken}`);
    expect(res.status).toBe(200);
    const { client, ...lists } = res.body;
    expect(keys(lists)).toEqual(["invoices", "milestones", "posts", "projects", "proposals"]);
    expect(keys(client)).toEqual(["brandKit", "category", "companyName", "contactPerson", "deliverableQuotas", "email", "id", "monthlyRetainer", "phone"]);
    expect(lists.posts.map(keys)).toEqual([POST_KEYS]);
    expect(lists.projects.map(keys)).toEqual([["completionPercentage", "description", "dueDate", "id", "name", "startDate", "status"]]);
    expect(lists.milestones.map(keys)).toEqual([["completedAt", "description", "dueDate", "id", "projectId", "status", "title"]]);
    expect(lists.proposals.map(keys)).toEqual([["createdAt", "id", "signedAt", "status", "title", "validUntil", "value"]]);
    expect(lists.invoices.map(keys)).toEqual([[
      "balanceDue", "currency", "dueDate", "id", "invoiceDate", "invoiceType", "number", "paidAmount", "paymentStatus", "status", "subtotal", "taxAmount", "total",
    ]]);
    expect([res.headers["cache-control"], res.headers["referrer-policy"]]).toEqual(["no-store", "no-referrer"]);
  });

  it("proposal, before and after signing", async () => {
    const { id } = await newClient();
    const shareToken = crypto.randomUUID();
    await db.insert(proposalsTable).values({ title: "Offer", clientId: id, status: "SENT", value: 100, shareToken, notes: "internal" });
    const PROPOSAL_KEYS = [
      "clientName", "createdAt", "deliverables", "expired", "id", "optionalAddOns", "pricingTiers", "scope", "selectedAddOnIds", "selectedTierId",
      "signatureName", "signedAt", "status", "taxPercent", "template", "timeline", "title", "validUntil", "value",
    ];
    const before = await open(`proposals/${shareToken}`);
    expect(keys(before.body)).toEqual(PROPOSAL_KEYS);
    expect([before.headers["cache-control"], before.headers["referrer-policy"]]).toEqual(["no-store", "no-referrer"]);

    const signed = await send(`proposals/${shareToken}/accept`, { signatureName: "Asha Rao" });
    expect(signed.status).toBe(200);
    expect(keys(signed.body)).toEqual(["message", "proposal", "success"]);
    expect(keys(signed.body.proposal)).toEqual(["id", "selectedAddOnIds", "selectedTierId", "signatureName", "signedAt", "status", "title"]);
    expect(keys((await open(`proposals/${shareToken}`)).body)).toEqual(PROPOSAL_KEYS);
  });
});

describe("a call without a body", () => {
  const sendNothing = (path: string) => request(app).post(`/api/public/${path}`).set(API_ORIGIN_HEADERS);

  it("with an unknown link is refused like any other, never a server error", async () => {
    const id = crypto.randomUUID();
    for (const [name, path] of POST_ACTIONS) {
      expect((await sendNothing(`calendar/${crypto.randomUUID()}/${path(id)}`)).status, name).toBe(name === "pin-comment" ? 400 : 404);
    }
    expect((await sendNothing(`calendar/${crypto.randomUUID()}/ideas`)).status).toBe(400);
    expect((await sendNothing(`proposals/${crypto.randomUUID()}/accept`)).status).toBe(400);
  });

  it("rejects a post in review with the standard note", async () => {
    const { id } = await newClient();
    const { shareToken } = await newShare(id);
    const post = await newPost(id);
    const res = await sendNothing(`calendar/${shareToken}/reject/${post.id}`);
    expect([res.status, res.body.rejectionNote]).toEqual([200, "Rejected by client"]);
    expect(await postRow(post.id)).toMatchObject({ approvalStatus: "REJECTED", rejectionNote: "Rejected by client" });
  });
});

describe("an emoji exactly where a long text is cut", () => {
  // An emoji is two characters long: the cut falls between them, and the database refuses half of one in a comment.
  it.each([
    ["pin-comment", 201, "c".repeat(1999)],
    ["request-changes", 200, `Description: ${"c".repeat(1999)}`],
  ])("%s is stored without the emoji", async (action, status, stored) => {
    const { id } = await newClient();
    const { shareToken } = await newShare(id);
    const post = await newPost(id);
    const text = `${"c".repeat(1999)}\u{1F600}`;
    const path = POST_ACTIONS.find(([name]) => name === action)![1](post.id);
    const res = await send(`calendar/${shareToken}/${path}`, { comment: text, description: text });
    expect(res.status, res.text).toBe(status);
    const comment = (await postRow(post.id)).comments?.[0].comment ?? "";
    expect(comment.endsWith(stored), comment.slice(-20)).toBe(true);
  });

  it("an emoji that fits is kept", async () => {
    const { id } = await newClient();
    const { shareToken } = await newShare(id);
    const post = await newPost(id);
    const text = `${"c".repeat(1998)}\u{1F600}`;
    expect((await send(`calendar/${shareToken}/posts/${post.id}/pin-comment`, { comment: text })).status).toBe(201);
    expect((await postRow(post.id)).comments?.[0].comment).toBe(text);
  });
});

describe("request-changes with an attachment", () => {
  it("refuses a link that is not a web address, and stores a web address", async () => {
    const { id } = await newClient();
    const { shareToken } = await newShare(id);
    const post = await newPost(id);
    const ask = (attachmentUrl: unknown) => send(`calendar/${shareToken}/request-changes/${post.id}`, { subject: "Logo", attachmentUrl });
    for (const bad of ["javascript:alert(1)", " JavaScript:alert(1)", "data:text/html,x", "not a link", { url: "https://example.com" }]) {
      const res = await ask(bad);
      expectRefused(res, "attachmentUrl", bad, "attachmentUrl must be a valid http(s) URL");
    }
    expect(await postRow(post.id)).toEqual(post);

    expect((await ask("https://example.com/logo.png")).status).toBe(200);
    expect((await postRow(post.id)).comments?.[0].comment).toContain("Attachment: https://example.com/logo.png");
  });
});

describe("an idea from the client", () => {
  it("needs a title", async () => {
    const { id } = await newClient();
    const { shareToken } = await newShare(id);
    for (const title of [undefined, null, "", "   ", 5, ["Idea"]]) {
      const res = await send(`calendar/${shareToken}/ideas`, { title, description: "Something" });
      expectRefused(res, "title", title, "Idea title is required");
    }
    expect(await postsOf(id)).toEqual([]);
  });

  it("is stored as an idea of the link's own client, whatever else is sent", async () => {
    const [mine, other] = [await newClient(), await newClient()];
    const { shareToken } = await newShare(mine.id);
    const res = await send(`calendar/${shareToken}/ideas`, {
      title: "  Diwali reel ", description: "Lamps", platform: "youtube", contentType: "shorts", category: "Festival",
      clientId: other.id, status: "ADMIN_APPROVED", approvalStatus: "APPROVED", internalApprovalStatus: "APPROVED", assigneeId: root.id,
    });
    expect(res.status).toBe(201);
    const stored = await postsOf(mine.id);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      id: res.body.id, title: "Diwali reel", caption: "Lamps", ideation: "Lamps", platform: "YOUTUBE", contentType: "SHORTS", format: "Festival",
      status: "IDEA", approvalStatus: "PENDING", internalApprovalStatus: "PENDING", assigneeId: null, scheduledAt: null,
    });
    expect(await postsOf(other.id)).toEqual([]);
    expect((await open(`calendar/${shareToken}`)).body.posts.map((p: any) => p.id)).toEqual([res.body.id]);
  });

  it("falls back for an unknown platform or type, and cuts long text", async () => {
    const { id } = await newClient();
    const { shareToken } = await newShare(id);
    const plain = await send(`calendar/${shareToken}/ideas`, { title: "Idea", platform: "MYSPACE", contentType: { a: 1 } });
    expect(plain.status).toBe(201);
    expect(await postRow(plain.body.id)).toMatchObject({ platform: "INSTAGRAM", contentType: "POST", format: "CLIENT_IDEA", caption: null, ideation: null });

    const long = await send(`calendar/${shareToken}/ideas`, { title: "t".repeat(300), description: "d".repeat(3000), category: "c".repeat(80) });
    expect(long.status).toBe(201);
    expect(await postRow(long.body.id)).toMatchObject({ title: "t".repeat(200), caption: "d".repeat(2000), ideation: "d".repeat(2000), format: "c".repeat(50) });
  });

  it.each(["platform", "contentType"])("falls back when %s is an object that cannot be read as text", async (field) => {
    const { id } = await newClient();
    const { shareToken } = await newShare(id);
    const res = await send(`calendar/${shareToken}/ideas`, { title: "Idea", [field]: { toString: 1 } });
    expect(res.status, res.text).toBe(201);
    expect(await postRow(res.body.id)).toMatchObject({ platform: "INSTAGRAM", contentType: "POST" });
  });

  it("the notice to the team carries the title as it was stored, not the whole text sent", async () => {
    const { id } = await newClient();
    const { shareToken } = await newShare(id);
    const notify = vi.spyOn(NotificationService, "notifyAdminsAndManagers");
    try {
      expect((await send(`calendar/${shareToken}/ideas`, { title: "t".repeat(300) })).status).toBe(201);
      expect(notify).toHaveBeenCalledTimes(1);
      expect(notify.mock.calls[0][0].message).toMatch(/submitted a new content idea: "t{200}"$/);
    } finally {
      notify.mockRestore();
    }
  });
});

describe("a comment pinned to a post", () => {
  it("needs text", async () => {
    const { id } = await newClient();
    const { shareToken } = await newShare(id);
    const post = await newPost(id);
    for (const comment of [undefined, null, "", "   ", 5, { text: "Hi" }]) {
      const res = await send(`calendar/${shareToken}/posts/${post.id}/pin-comment`, { comment, timestampSec: 3 });
      expectRefused(res, "comment", comment, "Comment text is required");
    }
    expect(await postRow(post.id)).toEqual(post);
  });

  it.each(["timestampSec", "frameCoordX", "frameCoordY"])("%s is a number, a number written as text, or nothing", async (field) => {
    const { id } = await newClient();
    const { shareToken } = await newShare(id);
    const post = await newPost(id);
    for (const [sent, stored] of [[{ toString: 1, valueOf: 1 }, null], [[5], null], ["", null], ["abc", null], [null, null], [0, 0], ["12.5", 12.5]]) {
      const res = await send(`calendar/${shareToken}/posts/${post.id}/pin-comment`, { comment: "Look here", [field]: sent });
      expect([res.status, res.body.comment?.[field]], JSON.stringify(sent)).toEqual([201, stored]);
      expect((await postRow(post.id)).comments?.at(-1)).toEqual(res.body.comment);
    }
  });

  it("is added after the team's comments, never as a team member, and changes nothing else", async () => {
    const { id } = await newClient();
    const { shareToken } = await newShare(id);
    const team = { id: crypto.randomUUID(), userId: root.id, comment: "Check the colour", createdAt: "2026-01-01T00:00:00.000Z" };
    const post = await newPost(id, { comments: [team] });
    const pin = (body: object) => send(`calendar/${shareToken}/posts/${post.id}/pin-comment`, body);

    const first = await pin({ comment: "  Logo is cut off ", timestampSec: 12.5, frameCoordX: 0.25, frameCoordY: 0, userId: root.id, authorName: "n".repeat(100) });
    expect(first.status).toBe(201);
    expect(first.body.comment).toMatchObject({ userId: null, comment: "Logo is cut off", authorName: "n".repeat(80), timestampSec: 12.5, frameCoordX: 0.25, frameCoordY: 0 });
    const second = await pin({ comment: "c".repeat(2500) });
    expect(second.status).toBe(201);
    expect(second.body.comment).toMatchObject({ userId: null, comment: "c".repeat(2000), authorName: "Client Reviewer", timestampSec: null, frameCoordX: null, frameCoordY: null });

    expect(await postRow(post.id)).toEqual({ ...post, comments: [team, first.body.comment, second.body.comment] });
  });
});

describe("the client portal", () => {
  it("hides a deleted project with its milestones, and another client's", async () => {
    const [mine, other] = [await newClient(), await newClient()];
    const project = async (name: string, clientId: string, deletedAt: Date | null = null) => {
      const [row] = await db.insert(projectsTable).values({ name, clientId, deletedAt }).returning();
      await db.insert(projectMilestonesTable).values({ projectId: row.id, title: `${name} milestone` });
    };
    await project("Live", mine.id);
    await project("Deleted", mine.id, new Date());
    await project("Other", other.id);
    const res = await open(`portal/${mine.portalToken}`);
    expect(res.body.projects.map((p: any) => p.name)).toEqual(["Live"]);
    expect(res.body.milestones.map((m: any) => m.title)).toEqual(["Live milestone"]);
  });

  it("of a deleted client answers like an unknown link", async () => {
    const { id, portalToken } = await newClient();
    expect((await open(`portal/${portalToken}`)).status).toBe(200);
    await db.update(clientsTable).set({ deletedAt: new Date() }).where(eq(clientsTable.id, id));
    const [deleted, unknown] = [await open(`portal/${portalToken}`), await open(`portal/${crypto.randomUUID()}`)];
    expect(deleted.status).toBe(404);
    expect(deleted.body).toEqual(unknown.body);
  });
});

describe("signing a proposal", () => {
  const newProposal = async (values: Partial<typeof proposalsTable.$inferInsert> = {}) => {
    const { id: clientId } = await newClient();
    return (await db.insert(proposalsTable).values({ title: "Offer", clientId, status: "SENT", value: 1000, shareToken: crypto.randomUUID(), ...values }).returning())[0];
  };
  const proposalRow = async (id: string) => (await db.select().from(proposalsTable).where(eq(proposalsTable.id, id)))[0];
  const quotationsOf = (clientId: string | null) => db.select().from(quotationsTable).where(eq(quotationsTable.clientId, clientId!));
  const sign = (token: string | null, signatureName: unknown = "Asha Rao", action = "accept") => send(`proposals/${token}/${action}`, { signatureName });

  it.each([
    ["withdrawn", { status: "REVOKED" }],
    ["deleted", { deletedAt: new Date() }],
  ])("a %s proposal is 404 to open and to sign", async (_name, values) => {
    const proposal = await newProposal(values);
    expect((await open(`proposals/${proposal.shareToken}`)).status).toBe(404);
    for (const action of ["accept", "sign"]) expect((await sign(proposal.shareToken, "Asha Rao", action)).status, action).toBe(404);
    expect(await proposalRow(proposal.id)).toEqual(proposal);
    expect(await quotationsOf(proposal.clientId)).toEqual([]);
  });

  it("the id of the proposal opens nothing", async () => {
    const proposal = await newProposal();
    expect((await open(`proposals/${proposal.id}`)).status).toBe(404);
    expect((await sign(proposal.id)).status).toBe(404);
    expect(await proposalRow(proposal.id)).toEqual(proposal);
  });

  it.each(["REJECTED", "DECLINED", "APPROVED", "ACCEPTED"])("a proposal that is %s can be read but not signed", async (status) => {
    const proposal = await newProposal({ status });
    expect((await open(`proposals/${proposal.shareToken}`)).body.status).toBe(status);
    expect((await sign(proposal.shareToken)).status).toBe(409);
    expect(await proposalRow(proposal.id)).toEqual(proposal);
    expect(await quotationsOf(proposal.clientId)).toEqual([]);
  });

  it("needs a name", async () => {
    const proposal = await newProposal();
    for (const name of [null, "", "   ", 5, ["Asha"]]) {
      const res = await sign(proposal.shareToken, name);
      expectRefused(res, "signatureName", name, "Full signature name is required to accept");
    }
    expect((await send(`proposals/${proposal.shareToken}/accept`)).status).toBe(400);
    expect(await proposalRow(proposal.id)).toEqual(proposal);
    expect(await quotationsOf(proposal.clientId)).toEqual([]);
  });

  it("an emoji exactly where a long name is cut is left out, in the proposal and in the quotation", async () => {
    const proposal = await newProposal();
    const name = "A".repeat(119);
    expect((await sign(proposal.shareToken, `${name}\u{1F600}`)).status).toBe(200);
    expect((await proposalRow(proposal.id)).signatureName).toBe(name);
    expect((await quotationsOf(proposal.clientId))[0].notes).toContain(`signed by ${name} (IP`);
  });

  it("a second signature is refused and changes nothing", async () => {
    const proposal = await newProposal();
    expect((await sign(proposal.shareToken, `  ${"A".repeat(150)}`, "sign")).status).toBe(200);
    const signed = await proposalRow(proposal.id);
    expect([signed.status, signed.signatureName]).toEqual(["APPROVED", "A".repeat(120)]);

    const again = await sign(proposal.shareToken, "Someone Else");
    expect([again.status, again.body.error?.message]).toEqual([409, "This proposal has already been signed or is no longer open for signature"]);
    expect(await proposalRow(proposal.id)).toEqual(signed);
    expect(await quotationsOf(proposal.clientId)).toHaveLength(1);
  });

  it("two signatures at the same moment: one counts, and there is one quotation", async () => {
    const proposal = await newProposal();
    const waiting = async () =>
      Number((await db.execute(sql`select count(*) as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' and query ilike 'update "proposals"%'`)).rows[0].n);
    // Holding the row lets both requests pass the first check before either can write.
    let pending: Promise<Awaited<ReturnType<typeof sign>>>[] = [];
    await db.transaction(async (tx) => {
      await tx.select().from(proposalsTable).where(eq(proposalsTable.id, proposal.id)).for("update");
      pending = ["Asha Rao", "Ravi Rao"].map((name) => sign(proposal.shareToken, name).then((r) => r));
      await vi.waitFor(async () => expect(await waiting()).toBe(2), { timeout: 20_000, interval: 50 });
    });
    const answers = await Promise.all(pending);
    expect(answers.map((r) => r.status).sort()).toEqual([200, 409]);
    const winner = answers.find((r) => r.status === 200)!;
    expect(await proposalRow(proposal.id)).toMatchObject({ status: "APPROVED", signatureName: winner.body.proposal.signatureName });
    expect(await quotationsOf(proposal.clientId)).toHaveLength(1);
  });

  // Today's behaviour, for the owner to decide on: the portal hides a draft and closes with a deleted client, the proposal link does neither.
  it("a draft, and a proposal of a deleted client, can still be opened and signed", async () => {
    const draft = await newProposal({ status: "DRAFT" });
    const orphan = await newProposal();
    await db.update(clientsTable).set({ deletedAt: new Date() }).where(eq(clientsTable.id, orphan.clientId!));
    for (const proposal of [draft, orphan]) {
      expect((await open(`proposals/${proposal.shareToken}`)).status).toBe(200);
      expect((await sign(proposal.shareToken)).status).toBe(200);
      expect(await quotationsOf(proposal.clientId)).toHaveLength(1);
    }
  });
});
