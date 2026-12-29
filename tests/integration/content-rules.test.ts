// Nothing reaches the client's calendar as approved, scheduled or published without both approvals, whichever way it is
// tried, and what was approved or published cannot be changed behind the approver's back.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { eq, inArray } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  clientsTable,
  contentPostsTable,
  creativeVersionsTable,
  permissionsTable,
  tasksTable,
  userPermissionOverridesTable,
  usersTable,
} from "@workspace/db/schema";
import app from "../../artifacts/api-server/src/app";
import { NotificationService } from "../../artifacts/api-server/src/services/notificationService";
import { API_ORIGIN_HEADERS, bearer, createClient, createRoot, createUser, type SeededUser } from "../security/helpers";

const as = (u: SeededUser) => ({
  post: (url: string, body: any = {}) => request(app).post(url).set(bearer(u.token)).set(API_ORIGIN_HEADERS).send(body),
  patch: (url: string, body: any = {}) => request(app).patch(url).set(bearer(u.token)).set(API_ORIGIN_HEADERS).send(body),
});

const OK = { approvalStatus: "APPROVED", internalApprovalStatus: "APPROVED" };
const NONE = { approvalStatus: "PENDING", internalApprovalStatus: "PENDING" };
const A = "https://example.com/a.mp4";
const B = "https://example.com/b.mp4";
const EVIDENCE = { publishedPlatform: "INSTAGRAM", publishedAccount: "@c", publishedUrl: "https://instagram.com/p/1", publicationProofUrl: "https://example.com/proof.png" };
const finalFile = (url: unknown) => ({ finalFileName: "f.mp4", finalFileType: "MP4", finalFileVersion: "V1", finalStorageLocation: url });

let root: SeededUser;
let manager: SeededUser;
let noContentEdit: SeededUser;
let editor: SeededUser;
let clientId: string;
let otherClientId: string;

type PostValues = Partial<typeof contentPostsTable.$inferInsert>;
async function newPost(status: string, values: PostValues = {}) {
  const [post] = await db
    .insert(contentPostsTable)
    .values({ title: "Reel", clientId, platform: "INSTAGRAM", contentType: "REEL", status, editorId: editor.id, assigneeId: editor.id, scheduledAt: "2099-01-01", assetsLink: A, mediaFiles: [A], mediaUrls: [A], ...values })
    .returning();
  return { id: post.id, version: post.version, url: `/api/content/${post.id}` };
}
const row = async (id: string) => (await db.select().from(contentPostsTable).where(eq(contentPostsTable.id, id)))[0];
const state = async (id: string) => {
  const p = await row(id);
  return [p.status, p.internalApprovalStatus, p.approvalStatus];
};

beforeAll(async () => {
  root = await createRoot();
  manager = await createUser({ systemRole: "MANAGER", role: "MANAGER", allowedModules: ["content", "tasks"], name: "Content Manager" });
  noContentEdit = await createUser({ systemRole: "MANAGER", role: "MANAGER", allowedModules: ["content", "tasks"], name: "Tasks Manager" });
  editor = await createUser({ systemRole: "EMPLOYEE", allowedModules: ["content", "tasks"], name: "Reel Editor" });
  clientId = await createClient(root.id);
  otherClientId = await createClient(root.id);

  await db.insert(permissionsTable).values({ code: "content.edit", name: "content.edit", module: "content", action: "edit" }).onConflictDoNothing({ target: permissionsTable.code });
  const [perm] = await db.select({ id: permissionsTable.id }).from(permissionsTable).where(eq(permissionsTable.code, "content.edit"));
  await db.insert(userPermissionOverridesTable).values({ userId: noContentEdit.id, permissionId: perm.id, effect: "DENY" });
});

afterAll(async () => {
  const posts = await db.select().from(contentPostsTable).where(inArray(contentPostsTable.clientId, [clientId, otherClientId]));
  if (posts.length) {
    await db.delete(creativeVersionsTable).where(inArray(creativeVersionsTable.contentPostId, posts.map((p) => p.id)));
    await db.delete(contentPostsTable).where(inArray(contentPostsTable.id, posts.map((p) => p.id)));
    const tasks = posts.map((p) => p.linkedTaskId).filter((id): id is string => Boolean(id));
    if (tasks.length) await db.delete(tasksTable).where(inArray(tasksTable.id, tasks));
  }
  await db.delete(clientsTable).where(inArray(clientsTable.id, [clientId, otherClientId])).catch(() => {});
  await db.delete(usersTable).where(inArray(usersTable.id, [root.id, manager.id, noContentEdit.id, editor.id])).catch(() => {});
});

describe("a post without both approvals", () => {
  const missing = [
    { internalApprovalStatus: "APPROVED", approvalStatus: "PENDING" },
    { internalApprovalStatus: "APPROVED", approvalStatus: "REJECTED" },
    NONE,
  ];

  it.each(missing.flatMap((approvals) => ["SCHEDULED", "SCHEDULING"].map((status) => ({ status, ...approvals }))))(
    "$status ($internalApprovalStatus/$approvalStatus): removing the date sends it to review, not to approved",
    async ({ status, ...approvals }) => {
      const p = await newPost(status, approvals);
      expect((await as(manager).patch(p.url, { scheduledAt: null })).status).toBe(200);
      expect(await state(p.id)).toEqual(["IN_REVIEW", "PENDING", "PENDING"]);
      expect((await as(manager).patch(p.url, { status: "PUBLISHED" })).status).toBe(409);
      expect((await row(p.id)).status).toBe("IN_REVIEW");
    },
  );

  it("removing the date of an approved post keeps the approval", async () => {
    for (const status of ["SCHEDULED", "SCHEDULING"]) {
      const p = await newPost(status, OK);
      expect((await as(manager).patch(p.url, { scheduledAt: null })).status).toBe(200);
      expect(await state(p.id)).toEqual(["ADMIN_APPROVED", "APPROVED", "APPROVED"]);
    }
  });

  it("cannot be published or scheduled because its stage says approved; review is the way out", async () => {
    for (const approvals of missing) {
      const p = await newPost("ADMIN_APPROVED", { ...approvals, finalUploadStatus: "UPLOADED" });
      for (const status of ["PUBLISHED", "POSTED", "SCHEDULED"]) expect((await as(manager).patch(p.url, { status })).status).toBe(409);
      expect((await as(manager).post(`${p.url}/publish`, EVIDENCE)).status).toBe(409);
      expect((await as(manager).patch(p.url, { status: "IN_REVIEW" })).status).toBe(200);
      expect((await as(manager).post(`${p.url}/approve`)).status).toBe(200);
      expect((await as(manager).patch(p.url, { status: "PUBLISHED" })).status).toBe(200);
    }
  });

  it("cannot be handed to scheduling, and an approved one there can be sent back", async () => {
    const waiting = await newPost("SCHEDULED", NONE);
    expect((await as(manager).patch(waiting.url, { status: "SCHEDULING" })).status).toBe(409);
    const undated = await newPost("SCHEDULED", { ...OK, scheduledAt: null });
    expect((await as(manager).patch(undated.url, { status: "SCHEDULING" })).status).toBe(409);

    const p = await newPost("SCHEDULED", OK);
    expect((await as(manager).patch(p.url, { status: "SCHEDULING" })).status).toBe(200);
    expect((await as(manager).patch(p.url, { status: "PRODUCTION" })).status).toBe(200);
    expect(await state(p.id)).toEqual(["PRODUCTION", "PENDING", "PENDING"]);

    const q = await newPost("SCHEDULING", OK);
    expect((await as(manager).post(`${q.url}/handoff`, { action: "ROUTE_REVISION", payload: { revisionNote: "Louder" } })).status).toBe(200);
    expect(await state(q.id)).toEqual(["PRODUCTION", "CHANGES_REQUESTED", "PENDING"]);

    // An old row that got there without approval has a way back too.
    const old = await newPost("SCHEDULING", NONE);
    expect((await as(manager).patch(old.url, { status: "IN_REVIEW" })).status).toBe(200);
  });

  it("posts created for several platforms start in review and are scheduled after approval", async () => {
    const res = await as(manager).post("/api/social-accounts/ignite", { clientId, caption: "Sale", platforms: ["INSTAGRAM", "FACEBOOK"], scheduledAt: "2099-01-02", assetsLink: A });
    expect([res.status, res.body.created]).toEqual([201, 2]);
    for (const post of res.body.posts) expect(await state(post.id)).toEqual(["IN_REVIEW", "PENDING", "PENDING"]);
    const url = `/api/content/${res.body.posts[0].id}`;
    expect((await as(manager).patch(url, { status: "SCHEDULED" })).status).toBe(409);
    expect((await as(manager).post(`${url}/approve`)).status).toBe(200);
    expect((await as(manager).patch(url, { status: "SCHEDULED" })).status).toBe(200);
  });

  it("is not approved by completing its task without the right to approve content", async () => {
    const [task] = await db.insert(tasksTable).values({ title: "Produce", status: "IN_REVIEW", assigneeId: editor.id, approvalStatus: "APPROVED" }).returning();
    const p = await newPost("IN_REVIEW", { ...NONE, linkedTaskId: task.id });
    expect((await as(noContentEdit).post(`${p.url}/approve`)).status).toBe(403);
    const refused = await as(noContentEdit).patch(`/api/tasks/${task.id}`, { status: "COMPLETED" });
    expect(refused.status).toBe(403);
    expect(refused.body.error.message).toMatch(/you may not approve content/);
    expect(await state(p.id)).toEqual(["IN_REVIEW", "PENDING", "PENDING"]);
    expect((await db.select().from(tasksTable).where(eq(tasksTable.id, task.id)))[0].status).toBe("IN_REVIEW");

    expect((await as(manager).patch(`/api/tasks/${task.id}`, { status: "COMPLETED" })).status).toBe(200);
    expect(await state(p.id)).toEqual(["ADMIN_APPROVED", "APPROVED", "APPROVED"]);
  });
});

describe("a task sent back from review", () => {
  it("marks its post as a revision for every manager, but not when the maker takes it back", async () => {
    const sendBack = async (user: SeededUser) => {
      const [task] = await db.insert(tasksTable).values({ title: "Produce", status: "IN_REVIEW", assigneeId: editor.id }).returning();
      const p = await newPost("IN_REVIEW", { ...NONE, linkedTaskId: task.id });
      expect((await as(user).patch(`/api/tasks/${task.id}`, { status: "IN_PROGRESS", rejectionReason: "Louder music" })).status).toBe(200);
      return [...(await state(p.id)), (await row(p.id)).needsRevision];
    };
    expect(await sendBack(noContentEdit)).toEqual(["PRODUCTION", "CHANGES_REQUESTED", "PENDING", "true"]);
    expect(await sendBack(manager)).toEqual(["PRODUCTION", "CHANGES_REQUESTED", "PENDING", "true"]);
    expect(await sendBack(editor)).toEqual(["PRODUCTION", "PENDING", "PENDING", "false"]);
  });
});

describe("moving a post to another client", () => {
  it("withdraws the first client's approval and cannot be combined with publishing", async () => {
    const p = await newPost("SCHEDULED", OK);
    expect((await as(manager).patch(p.url, { clientId: otherClientId, status: "PUBLISHED" })).status).toBe(409);
    expect((await row(p.id)).clientId).toBe(clientId);

    expect((await as(manager).patch(p.url, { clientId })).status).toBe(200);
    expect(await state(p.id)).toEqual(["SCHEDULED", "APPROVED", "APPROVED"]);

    expect((await as(manager).patch(p.url, { clientId: otherClientId })).status).toBe(200);
    expect(await state(p.id)).toEqual(["IN_REVIEW", "PENDING", "PENDING"]);
    expect((await row(p.id)).clientId).toBe(otherClientId);
  });

  it("is refused once the post is live", async () => {
    for (const status of ["PUBLISHED", "COMPLETED"]) {
      const p = await newPost(status, OK);
      expect((await as(manager).patch(p.url, { clientId: otherClientId })).status).toBe(409);
      expect((await row(p.id)).clientId).toBe(clientId);
    }
  });
});

it("an edit never revives a cancelled post", async () => {
  const p = await newPost("CANCELLED", { ...OK, caption: "Old" });
  expect((await as(manager).patch(p.url, { caption: "New" })).status).toBe(200);
  expect(await state(p.id)).toEqual(["CANCELLED", "PENDING", "PENDING"]);
});

describe("the record of a publication", () => {
  it("cannot be rewritten by an edit", async () => {
    const recorded = {
      publishedPlatform: "INSTAGRAM", publishedAccount: "@ok", publishedUrl: "https://ok.example/1", platformPostId: "1", publicationProofUrl: "https://ok.example/proof.png",
      finalFileName: "ok.mp4", finalFileType: "MP4", finalFileVersion: "V1", finalStorageLocation: A, assetVersions: [{ version: 1, url: A }],
    };
    const forged = {
      publishedPlatform: "X", publishedAccount: "@no", publishedUrl: "https://no.example/2", platformPostId: "2", publicationProofUrl: "https://no.example/2.png",
      finalFileName: "no.mp4", finalFileType: "MOV", finalFileVersion: "V9", finalStorageLocation: B, assetVersions: [],
    };
    const p = await newPost("COMPLETED", { ...OK, ...recorded, verificationStatus: "SYSTEM_VERIFIED" });
    for (const user of [editor, manager]) {
      expect((await as(user).patch(p.url, forged)).status).toBe(200);
      expect(await row(p.id)).toMatchObject(recorded);
    }
  });

  it("a new link in production is still added to the versions", async () => {
    const p = await newPost("PRODUCTION", { assetVersions: [{ version: 1, url: A }] });
    expect((await as(editor).patch(p.url, { assetsLink: B, assetVersions: [] })).status).toBe(200);
    expect(((await row(p.id)).assetVersions as any[]).map((v) => v.url)).toEqual([A, B]);
  });
});

describe("the final file", () => {
  it("must be a link; the name of a folder changes nothing", async () => {
    const p = await newPost("SCHEDULED", { ...OK, mediaFiles: [A, B], mediaUrls: [A, B] });
    const before = await row(p.id);
    const res = await as(manager).post(`${p.url}/final-upload`, finalFile("Google Drive > Client > January"));
    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/full web link/);
    expect(await row(p.id)).toEqual(before);
  });

  it("another link goes to review, and the links it replaces stay in the versions", async () => {
    const p = await newPost("SCHEDULED", { ...OK, mediaFiles: [A, B], mediaUrls: [A, B] });
    const C = "https://example.com/c.mp4";
    expect((await as(manager).post(`${p.url}/final-upload`, finalFile(C))).status).toBe(200);
    expect(await state(p.id)).toEqual(["IN_REVIEW", "PENDING", "PENDING"]);
    const versions = (await row(p.id)).assetVersions as any[];
    expect(versions.map((v) => [v.version, v.url, v.mediaFiles])).toEqual([[1, A, [A, B]], [2, C, [C]]]);

    // A creative that is already in the versions is not added twice.
    const known = await newPost("SCHEDULED", { ...OK, assetVersions: [{ version: 1, url: A, mediaFiles: [A] }] });
    expect((await as(manager).post(`${known.url}/final-upload`, finalFile(C))).status).toBe(200);
    expect(((await row(known.id)).assetVersions as any[]).map((v) => v.url)).toEqual([A, C]);
  });
});

describe("bad input is refused and changes nothing", () => {
  it.each([
    ["publish", { ...EVIDENCE, publishedAt: "banana" }],
    ["publish", { ...EVIDENCE, publishedAt: "20266-01-02" }],
    ["publish", { ...EVIDENCE, publishedAt: "+275000-01-01T00:00:00.000Z" }],
    ["publish", { ...EVIDENCE, publishedAt: "0206-01-02" }],
    ["publish", { ...EVIDENCE, publishedAt: 5 }],
    ["publish", { ...EVIDENCE, publishedPlatform: 5 }],
    ["publish", { ...EVIDENCE, platformPostId: { a: 1 } }],
    ["publish", { ...EVIDENCE, publishedUrl: "javascript:alert(1)" }],
    ["publish", { ...EVIDENCE, publicationProofUrl: "javascript:alert(1)" }],
    ["final-upload", { ...finalFile(A), finalFileName: 5 }],
    ["final-upload", finalFile(["x"])],
    ["final-upload", finalFile("javascript:alert(1)")],
    ["versions", { fileUrl: "javascript:alert(1)" }],
    ["versions", { fileUrl: 5 }],
    ["versions", { fileUrl: B, thumbnailUrl: "javascript:alert(1)" }],
    ["versions", { fileUrl: B, sourceFileUrl: "javascript:alert(1)" }],
    ["versions", { fileUrl: B, fileName: 5 }],
  ])("%s %j", async (action, body) => {
    const p = await newPost("ADMIN_APPROVED", { ...OK, finalUploadStatus: "UPLOADED" });
    const before = await row(p.id);
    expect((await as(manager).post(`${p.url}/${action}`, body)).status).toBe(400);
    expect(await row(p.id)).toEqual(before);
  });

  it("a post id without a link, and a real date, are accepted", async () => {
    const p = await newPost("ADMIN_APPROVED", { ...OK, finalUploadStatus: "UPLOADED" });
    const res = await as(manager).post(`${p.url}/publish`, { ...EVIDENCE, publishedUrl: "", platformPostId: "123", publishedAt: "2026-01-02T10:00:00.000Z" });
    expect([res.status, res.body.publishedAt]).toEqual([200, "2026-01-02T10:00:00.000Z"]);
  });
});

describe("deciding on the version that was opened", () => {
  it.each(["approve", "client-approve", "internal-approve", "reject"])("%s refuses a post that changed since", async (action) => {
    const p = await newPost("IN_REVIEW", NONE);
    expect((await as(editor).patch(p.url, { assetsLink: B })).status).toBe(200);
    const stale = await as(manager).post(`${p.url}/${action}`, { version: p.version });
    expect([stale.status, stale.body.error.code]).toEqual([409, "VERSION_CONFLICT"]);
    expect(stale.body.error.message).toMatch(/Someone else changed this post/);
    expect(await state(p.id)).toEqual(["IN_REVIEW", "PENDING", "PENDING"]);
    expect((await as(manager).post(`${p.url}/${action}`, { version: "1" })).status).toBe(400);
    expect((await as(manager).post(`${p.url}/${action}`, { version: (await row(p.id)).version })).status).toBe(200);
    // Callers that send no version are not checked.
    const plain = await newPost("IN_REVIEW", NONE);
    expect((await as(manager).post(`${plain.url}/${action}`)).status).toBe(200);
  });

  it("batch approval skips the posts that changed, and says which", async () => {
    const [same, changed, unnamed] = [await newPost("IN_REVIEW", NONE), await newPost("IN_REVIEW", NONE), await newPost("IN_REVIEW", NONE)];
    await as(editor).patch(changed.url, { assetsLink: B });
    const versions = { [same.id]: same.version, [changed.id]: changed.version };
    const res = await as(manager).post("/api/content/batch-approve", { ids: [same.id, changed.id, unnamed.id], versions });
    expect([res.status, res.body.count, res.body.skipped, res.body.changed]).toEqual([200, 2, [changed.id], [changed.id]]);
    expect(await state(changed.id)).toEqual(["IN_REVIEW", "PENDING", "PENDING"]);

    const none = await as(manager).post("/api/content/batch-approve", { ids: [changed.id], versions });
    expect([none.status, none.body.error.code]).toEqual([409, "VERSION_CONFLICT"]);
    expect((await as(manager).post("/api/content/batch-approve", { ids: [changed.id], versions: { [changed.id]: "1" } })).status).toBe(400);
  });

  it.each(["REJECTED", "NEEDS_CHANGES"])("internal approval of a post the client answered with %s asks the client again", async (approvalStatus) => {
    const p = await newPost("IN_REVIEW", { internalApprovalStatus: "APPROVED", approvalStatus, needsRevision: "true", rejectionNote: "Wrong logo" });
    expect((await as(manager).post(`${p.url}/internal-approve`)).status).toBe(200);
    expect(await state(p.id)).toEqual(["IN_REVIEW", "APPROVED", "PENDING"]);
    const after = await row(p.id);
    expect([after.needsRevision, after.rejectionNote, after.internalApprovedBy]).toEqual(["false", null, manager.id]);
  });

  it("a second internal approval keeps the first approver and sends no second notice", async () => {
    const p = await newPost("IN_REVIEW", NONE);
    const notify = vi.spyOn(NotificationService, "notifyAdminsAndManagers");
    try {
      expect((await as(manager).post(`${p.url}/internal-approve`)).status).toBe(200);
      const first = await row(p.id);
      expect(notify).toHaveBeenCalledTimes(1);
      const second = await as(root).post(`${p.url}/internal-approve`);
      expect([second.status, second.body.post.internalApprovedBy]).toEqual([200, manager.id]);
      expect(await row(p.id)).toEqual(first);
      expect(notify).toHaveBeenCalledTimes(1);
    } finally {
      notify.mockRestore();
    }
  });
});
