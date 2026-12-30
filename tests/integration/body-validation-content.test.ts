// Content posts, client feedback, shoots, social accounts and meetings check their JSON body with the schema of the spec.
// A wrong type is refused before the handler, access is still decided first, and everything a screen sends is still stored.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { eq, inArray } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  clientCalendarSharesTable,
  clientSocialAccountsTable,
  clientsTable,
  contentPostsTable,
  creativeFileCommentsTable,
  creativeVersionsTable,
  meetingAttendees,
  meetings,
  shootsTable,
  tasksTable,
  usersTable,
} from "@workspace/db/schema";
import app from "../../artifacts/api-server/src/app";
import { API_ORIGIN_HEADERS, bearer, createClient, createRoot, createUser, type SeededUser } from "../security/helpers";

type Method = "post" | "patch" | "put";
type Post = typeof contentPostsTable.$inferSelect;

const send = (user: SeededUser | null, method: Method, url: string, body?: object) => {
  const call = request(app)[method](url).set(API_ORIGIN_HEADERS).set(user ? bearer(user.token) : {});
  return body === undefined ? call : call.send(body);
};

const A = "https://example.com/a.mp4";
const B = "https://example.com/b.mp4";
const PROOF = "https://example.com/proof.png";
const LONG = "First line\nSecond line, with an accent: é";

let root: SeededUser;
let editor: SeededUser;
let nobody: SeededUser;
let clientId: string;
let otherClientId: string;
/** The targets of the refused bodies. No request with one of those may change them. */
let post: Post;
let shoot: typeof shootsTable.$inferSelect;
let meeting: typeof meetings.$inferSelect;
let account: typeof clientSocialAccountsTable.$inferSelect;
let share: typeof clientCalendarSharesTable.$inferSelect;
/** Posts and meetings without a client are not found by the clean-up otherwise. */
const postIds: string[] = [];
const shootIds: string[] = [];
const meetingIds: string[] = [];

const newPost = async (values: Partial<typeof contentPostsTable.$inferInsert> = {}): Promise<Post> => {
  const [row] = await db
    .insert(contentPostsTable)
    .values({ title: "Reel", clientId, platform: "INSTAGRAM", contentType: "REEL", status: "IN_REVIEW", editorId: editor.id, assigneeId: editor.id, ...values })
    .returning();
  postIds.push(row.id);
  return row;
};
const postRow = async (id: string) => (await db.select().from(contentPostsTable).where(eq(contentPostsTable.id, id)))[0];
const shootRow = async (id: string) => (await db.select().from(shootsTable).where(eq(shootsTable.id, id)))[0];
const meetingRow = async (id: string) => (await db.select().from(meetings).where(eq(meetings.id, id)))[0];
const accountRow = async (id: string) => (await db.select().from(clientSocialAccountsTable).where(eq(clientSocialAccountsTable.id, id)))[0];
const shareRow = async (id: string) => (await db.select().from(clientCalendarSharesTable).where(eq(clientCalendarSharesTable.id, id)))[0];

beforeAll(async () => {
  root = await createRoot();
  editor = await createUser({ systemRole: "EMPLOYEE", allowedModules: ["content", "tasks"], name: "Body Editor" });
  nobody = await createUser({ systemRole: "EMPLOYEE", allowedModules: [], name: "Body Nobody" });
  clientId = await createClient(root.id);
  otherClientId = await createClient(root.id);
  post = await newPost();
  [shoot] = await db.insert(shootsTable).values({ title: "Cafe shoot", clientId, shootDate: "2098-01-10" }).returning();
  shootIds.push(shoot.id);
  [meeting] = await db
    .insert(meetings)
    .values({ title: "Review", startTime: new Date("2098-01-10T05:00:00Z"), endTime: new Date("2098-01-10T06:00:00Z"), organizerId: root.id, createdBy: root.id })
    .returning();
  meetingIds.push(meeting.id);
  [account] = await db.insert(clientSocialAccountsTable).values({ clientId, platform: "INSTAGRAM", handle: "@cafe" }).returning();
  [share] = await db.insert(clientCalendarSharesTable).values({ clientId: otherClientId, shareToken: crypto.randomUUID(), isRevoked: "false" }).returning();
});

afterAll(async () => {
  const clientIds = [clientId, otherClientId];
  const posts = await db
    .select({ id: contentPostsTable.id, linkedTaskId: contentPostsTable.linkedTaskId, clientId: contentPostsTable.clientId })
    .from(contentPostsTable);
  const mine = posts.filter((p) => postIds.includes(p.id) || clientIds.includes(p.clientId ?? ""));
  const ids = mine.map((p) => p.id);
  const taskIds = mine.flatMap((p) => (p.linkedTaskId ? [p.linkedTaskId] : []));
  await db.delete(creativeFileCommentsTable).where(inArray(creativeFileCommentsTable.contentPostId, ids));
  await db.delete(creativeVersionsTable).where(inArray(creativeVersionsTable.contentPostId, ids));
  await db.delete(contentPostsTable).where(inArray(contentPostsTable.id, ids));
  if (taskIds.length) await db.delete(tasksTable).where(inArray(tasksTable.id, taskIds));
  await db.delete(shootsTable).where(inArray(shootsTable.id, shootIds));
  await db.delete(meetingAttendees).where(inArray(meetingAttendees.meetingId, meetingIds));
  await db.delete(meetings).where(inArray(meetings.id, meetingIds));
  await db.delete(clientSocialAccountsTable).where(inArray(clientSocialAccountsTable.clientId, clientIds));
  await db.delete(clientCalendarSharesTable).where(inArray(clientCalendarSharesTable.clientId, clientIds));
  await db.delete(clientsTable).where(inArray(clientsTable.id, clientIds));
  await db.delete(usersTable).where(inArray(usersTable.id, [root.id, editor.id, nobody.id]));
});

const TIMES = { startTime: "2098-02-10T05:00:00.000Z", endTime: "2098-02-10T06:00:00.000Z" };
const FINAL = { finalFileName: "final.mp4", finalFileType: "MP4", finalFileVersion: "V3", finalStorageLocation: A };
const EVIDENCE = { publishedPlatform: "INSTAGRAM", publishedAccount: "@cafe", publishedUrl: "https://instagram.com/p/1", publicationProofUrl: PROOF };

/** One body with a wrong type for every operation: method, address, body, place of the mistake. */
const WRONG: [Method, () => string, () => object, string][] = [
  ["post", () => "/api/content-posts", () => ({ title: "Reel", clientId, referenceLinks: A }), "referenceLinks"],
  ["post", () => "/api/content-posts/batch-upload", () => ({ posts: [{ title: "Reel", clientId }, { title: 5, clientId }] }), "posts.1.title"],
  ["post", () => "/api/content-posts/batch-approve", () => ({ ids: post.id }), "ids"],
  ["post", () => "/api/content-posts/ai-script-generate", () => ({ topic: 5 }), "topic"],
  ["post", () => "/api/content-posts/auto-assign-month", () => ({ month: 209801, clientId }), "month"],
  ["post", () => "/api/content-posts/shares", () => ({ clientId: [otherClientId] }), "clientId"],
  ["patch", () => `/api/content-posts/shares/${share.id}`, () => ({ label: 7 }), "label"],
  ["patch", () => `/api/content-posts/${post.id}`, () => ({ title: "New", caption: { text: "Hello" } }), "caption"],
  ["post", () => `/api/content-posts/${post.id}/handoff`, () => ({ action: "ROUTE_REVISION", payload: { timestampSec: "3" } }), "payload.timestampSec"],
  ["post", () => `/api/content-posts/${post.id}/comments/pin`, () => ({ comment: "Here", frameCoordX: "left" }), "frameCoordX"],
  ["post", () => `/api/content-posts/${post.id}/internal-approve`, () => ({ version: "1" }), "version"],
  ["post", () => `/api/content-posts/${post.id}/client-approve`, () => ({ version: "1" }), "version"],
  ["post", () => `/api/content-posts/${post.id}/approve`, () => ({ version: "1" }), "version"],
  ["post", () => `/api/content-posts/${post.id}/reject`, () => ({ note: ["No"] }), "note"],
  ["post", () => `/api/content-posts/${post.id}/versions`, () => ({ fileUrl: A, note: 5 }), "note"],
  ["post", () => `/api/content-posts/${post.id}/versions/${crypto.randomUUID()}/comments`, () => ({ comment: "Cut", timestampSec: "4" }), "timestampSec"],
  ["post", () => `/api/content-posts/${post.id}/final-upload`, () => ({ ...FINAL, finalFileVersion: 3 }), "finalFileVersion"],
  ["post", () => `/api/content-posts/${post.id}/publish`, () => ({ ...EVIDENCE, publishedAccount: 5 }), "publishedAccount"],
  ["post", () => "/api/client/feedback", () => ({ postId: post.id, comment: 5 }), "comment"],
  ["post", () => "/api/shoots", () => ({ title: "Shoot", shootDate: 20980110 }), "shootDate"],
  ["patch", () => `/api/shoots/${shoot.id}`, () => ({ title: "New", callSheetNotes: ["Early"] }), "callSheetNotes"],
  ["post", () => "/api/social-accounts", () => ({ clientId, platform: "FACEBOOK", handle: 5 }), "handle"],
  ["patch", () => `/api/social-accounts/${account.id}`, () => ({ handle: { name: "@new" } }), "handle"],
  ["post", () => "/api/social-accounts/ignite", () => ({ clientId, caption: "Hello", platforms: "INSTAGRAM" }), "platforms"],
  ["post", () => "/api/meetings", () => ({ ...TIMES, title: "Review", attendeeUserIds: root.id }), "attendeeUserIds"],
  ["put", () => `/api/meetings/${meeting.id}`, () => ({ ...TIMES, title: "New", location: 5 }), "location"],
  ["patch", () => `/api/meetings/${meeting.id}/status`, () => ({ status: 1 }), "status"],
];

describe("a body with a wrong type", () => {
  it.each(WRONG.map((row) => [`${row[0].toUpperCase()} ${String(row[1]).replace(/^\(\) => /, "")}`, ...row] as const))(
    "%s: 400 that names the field, and access is still decided first",
    async (_name, method, url, body, at) => {
      const refused = await send(root, method, url(), body());
      expect(refused.status).toBe(400);
      expect(refused.body.error.code).toBe("VALIDATION_ERROR");
      expect(refused.body.error.field).toBe(at.split(".")[0]);
      expect(refused.body.error.details).toMatchObject([{ in: "body", path: at }]);

      expect((await send(nobody, method, url(), body())).status).toBe(403);
      expect((await send(null, method, url(), body())).status).toBe(401);

      expect(await postRow(post.id)).toEqual(post);
      expect(await shootRow(shoot.id)).toEqual(shoot);
      expect(await meetingRow(meeting.id)).toEqual(meeting);
      expect(await accountRow(account.id)).toEqual(account);
      expect(await shareRow(share.id)).toEqual(share);
    },
  );

  it.each(["/api/content", "/api/content-posts", "/api/v1/content", "/api/v1/content-posts"])("is refused under %s, script template included", async (base) => {
    for (const [method, url, body, field] of [
      ["post", `${base}/ai-script-generate`, { topic: 5 }, "topic"],
      ["post", `${base}/script-template`, { clientName: 5 }, "clientName"],
      ["patch", `${base}/${post.id}`, { title: "New", caption: 5 }, "caption"],
    ] as const) {
      const res = await send(root, method, url, body);
      expect([res.status, res.body.error.code, res.body.error.field]).toEqual([400, "VALIDATION_ERROR", field]);
    }
    expect(await postRow(post.id)).toEqual(post);
  });

  it("names a missing field, and client feedback keeps its own text", async () => {
    const meetingWithoutTitle = await send(root, "post", "/api/meetings", TIMES);
    expect([meetingWithoutTitle.status, meetingWithoutTitle.body.error.message]).toEqual([400, "title is required"]);
    for (const [method, url, field] of [
      ["post", "/api/content/shares", "clientId"],
      ["post", "/api/social-accounts/ignite", "clientId"],
      ["post", "/api/meetings", "title"],
      ["patch", `/api/meetings/${meeting.id}/status`, "status"],
    ] as const) {
      const res = await send(root, method, url); // no body at all
      expect([res.status, res.body.error.message]).toEqual([400, `${field} is required`]);
    }
    for (const body of [undefined, {}, { postId: post.id }, { postId: post.id, comment: null }, { postId: post.id, comment: "  " }]) {
      const res = await send(root, "post", "/api/client/feedback", body);
      expect([res.status, res.body.error.message]).toEqual([400, "postId and comment are required"]);
    }
  });
});

describe("the content drawer", () => {
  it("creates a post from the emptiest and from the fullest form", async () => {
    const empty = { platform: "INSTAGRAM", contentType: "POST", status: "IDEA", clientId: null, needsRevision: "false", approvalStatus: "PENDING", customProperties: [] };
    const first = await send(root, "post", "/api/content-posts", empty);
    expect(first.status).toBe(201);
    postIds.push(first.body.id);
    expect(await postRow(first.body.id)).toMatchObject({ ...empty, title: null, caption: null });

    const full = {
      ...empty, title: "Diwali reel", platform: "LINKEDIN", contentType: "VIDEO", status: "PRODUCTION", caption: LONG, scheduledAt: "2098-01-10T10:30",
      shootDate: "2098-01-05", taskDueDate: "2098-01-07", clientId, assigneeId: editor.id, publisherId: root.id, assetsLink: A, format: "REEL",
      needsRevision: "true", customProperties: [{ key: "Mood", value: "Bright" }], comments: [{ id: crypto.randomUUID(), comment: "Hi", createdAt: "2026-12-29T06:00:00.000Z" }],
    };
    const second = await send(root, "post", "/api/content-posts", full);
    expect(second.status).toBe(201);
    expect(await postRow(second.body.id)).toMatchObject(full);
  });

  it("saves every field, clears every field, and refuses a save from an old copy", async () => {
    const p = await newPost({ status: "IDEA", editorId: null, assigneeId: null });
    const url = `/api/content-posts/${p.id}`;
    const full = {
      title: "Diwali reel", platform: "LINKEDIN", contentType: "VIDEO", status: "PRODUCTION", caption: LONG, scheduledAt: "2098-01-10T10:30",
      shootDate: "2098-01-05", taskDueDate: "2098-01-07", clientId: otherClientId, assigneeId: editor.id, publisherId: root.id, assetsLink: A, format: "REEL",
      needsRevision: "true", approvalStatus: "PENDING", customProperties: [{ key: "Mood", value: "Bright" }],
    };
    expect((await send(root, "patch", url, { ...full, version: p.version })).status).toBe(200);
    const saved = await postRow(p.id);
    expect(saved).toMatchObject({ ...full, version: p.version + 1 });

    const cleared = {
      title: null, platform: "INSTAGRAM", contentType: "POST", status: "IDEA", caption: null, scheduledAt: null, shootDate: null, taskDueDate: null,
      clientId: null, assigneeId: null, publisherId: null, assetsLink: null, format: null, needsRevision: "false", customProperties: [],
    };
    const old = await send(root, "patch", url, { ...cleared, version: p.version });
    expect([old.status, old.body.error.code]).toEqual([409, "VERSION_CONFLICT"]);
    expect(await postRow(p.id)).toEqual(saved);

    expect((await send(root, "patch", url, { ...cleared, version: saved.version })).status).toBe(200);
    expect(await postRow(p.id)).toMatchObject({ ...cleared, version: saved.version + 1 });
  });

  it("adds a comment", async () => {
    const res = await send(editor, "post", `/api/content/${post.id}/comments/pin`, { comment: LONG });
    expect(res.status).toBe(201);
    post = await postRow(post.id);
    expect(post.comments).toMatchObject([{ comment: LONG, userId: editor.id, timestampSec: null }]);
  });
});

describe("the approval studio and the employee page", () => {
  const scene = { id: "s1", sceneNo: 1, timecode: "0-3s", visualDirection: "Close", spokenAudio: "Hi", onScreenText: "Hi" };
  const shot = { id: "t1", shotNumber: 1, framing: "CLOSE_UP", cameraMovement: "STATIC", description: "Hook", lightingAudioNote: "Soft", isCaptured: true, bestTakeNote: "" };
  const qcChecklist = { hookChecked: true, brandGuidelinesMatched: false, subtitlesVerified: true };

  it("saves version, title, checklist, shots and script together, and an old version still answers 409", async () => {
    const p = await newPost();
    const body = { title: "Second cut", qcChecklist, shotList: [shot, { ...shot, id: "t2", isCaptured: false }], conceptHook: "Hook", scriptBody: LONG, scriptScenes: [scene] };
    expect((await send(root, "patch", `/api/content/${p.id}`, { ...body, version: p.version })).status).toBe(200);
    const saved = await postRow(p.id);
    expect(saved).toMatchObject({ ...body, version: p.version + 1 });
    const old = await send(root, "patch", `/api/content/${p.id}`, { title: "Third cut", qcChecklist: {}, shotList: [], version: p.version });
    expect([old.status, old.body.error.code]).toEqual([409, "VERSION_CONFLICT"]);
    expect(await postRow(p.id)).toEqual(saved);

    // An upload without a version, then the people of the post.
    const upload = { assetsLink: B, mediaUrls: [B], mediaFiles: [B], coverImageUrl: PROOF };
    expect((await send(root, "patch", `/api/content/${p.id}`, upload)).status).toBe(200);
    const people = { ideationAssignedTo: editor.id, videographerId: null, editorId: null };
    expect((await send(root, "patch", `/api/content/${p.id}`, people)).status).toBe(200);
    expect(await postRow(p.id)).toMatchObject({ ...upload, ...people });
  });

  it("hands a post from the shoot to the editor, to review and back", async () => {
    const p = await newPost({ status: "SHOOTING", videographerId: editor.id });
    const url = `/api/content/${p.id}/handoff`;
    // No editor chosen: the page sends null, and the editor on the post stays.
    const footage = { rawFootageUrl: A, videographerNotes: "", editorId: null };
    expect((await send(editor, "post", url, { action: "TO_PRODUCTION", payload: footage })).status).toBe(200);
    expect(await postRow(p.id)).toMatchObject({ status: "PRODUCTION", rawFootageUrl: A, editorId: editor.id, currentOwnerId: editor.id });

    const cut = { assetsLink: B, mediaFiles: [B], note: "Ready for approval", qcChecklist };
    expect((await send(editor, "post", url, { action: "TO_IN_REVIEW", payload: cut })).status).toBe(200);
    expect(await postRow(p.id)).toMatchObject({ status: "IN_REVIEW", assetsLink: B, mediaFiles: [B], qcChecklist, assetVersions: [{ url: B, note: "Ready for approval" }] });

    const remark = { targetRole: "EDITOR", revisionNote: "Fix the cut", timestampSec: 3.2, frameCoordX: 12.5, frameCoordY: 80 };
    expect((await send(root, "post", url, { action: "ROUTE_REVISION", payload: remark })).status).toBe(200);
    expect(await postRow(p.id)).toMatchObject({ status: "PRODUCTION", comments: [{ comment: "[Revision Request] Fix the cut", timestampSec: 3.2, frameCoordX: 12.5, frameCoordY: 80 }] });

    expect((await send(root, "post", url, { action: "ROUTE_REVISION", payload: { targetRole: "STRATEGIST", revisionNote: "" } })).status).toBe(200);
    expect((await postRow(p.id)).status).toBe("SCRIPTING");
  });

  it.each([
    ["internal-approve", "IN_REVIEW"],
    ["client-approve", "ADMIN_APPROVED"],
    ["approve", "ADMIN_APPROVED"],
    ["reject", "PRODUCTION"],
  ])("%s works without a body, with an empty one and with the version", async (action, status) => {
    for (const bodyOf of [() => undefined, () => ({}), (p: Post) => ({ version: p.version })]) {
      const p = await newPost();
      expect((await send(root, "post", `/api/content/${p.id}/${action}`, bodyOf(p))).status).toBe(200);
      expect((await postRow(p.id)).status).toBe(status);
    }
  });

  it("stores the note of a rejection and approves a selection by version", async () => {
    const [refused, seen, changed] = [await newPost(), await newPost(), await newPost()];
    expect((await send(root, "post", `/api/content/${refused.id}/reject`, { note: LONG, version: refused.version })).status).toBe(200);
    expect(await postRow(refused.id)).toMatchObject({ approvalStatus: "REJECTED", rejectionNote: LONG });

    const res = await send(root, "post", "/api/content/batch-approve", { ids: [seen.id, changed.id], versions: { [seen.id]: seen.version, [changed.id]: 9 } });
    expect([res.status, res.body.count, res.body.changed]).toEqual([200, 1, [changed.id]]);
    const again = await send(root, "post", "/api/content/batch-approve", { ids: [changed.id] });
    expect([again.status, again.body.count]).toEqual([200, 1]);
  });

  it("uploads finished posts, with and without a link", async () => {
    const full = { title: "Ready Deliverable", clientId, platform: "FACEBOOK", format: "CAROUSEL", assetsLink: A, mediaFiles: [A], caption: LONG };
    const empty = { ...full, format: "REEL", assetsLink: "", mediaFiles: [], caption: "" };
    const res = await send(root, "post", "/api/content/batch-upload", { posts: [full, empty] });
    expect([res.status, res.body.count]).toEqual([201, 2]);
    const [first, second] = await Promise.all(res.body.posts.map((p: Post) => postRow(p.id)));
    expect(first).toMatchObject({ ...full, status: "IN_REVIEW", contentType: "CAROUSEL" });
    expect(second).toMatchObject({ ...empty, assetsLink: null, status: "IN_REVIEW", contentType: "REEL" });
  });

  it("asks for the script template and assigns the posts of a month", async () => {
    const script = await send(root, "post", "/api/content/ai-script-generate", { topic: "Diwali", clientName: "our brand", platform: "INSTAGRAM", format: "REEL" });
    expect([script.status, script.body.source]).toEqual([200, "template"]);
    expect(script.body.conceptHook).toContain("Diwali");

    await newPost({ clientId: otherClientId, status: "PRODUCTION", assigneeId: null, scheduledAt: "2097-05-10" });
    for (const body of [{ month: "2097-05", clientId: otherClientId }, { month: "2097-05" }]) {
      const res = await send(root, "post", "/api/content-posts/auto-assign-month", body);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ assignedCount: expect.any(Number), skippedCount: expect.any(Number) });
    }
  });
});

describe("share links of the calendar", () => {
  it("are made with the client alone, updated with label and expiry, and switched off and on", async () => {
    const made = await send(root, "post", "/api/content-posts/shares", { clientId });
    expect(made.status).toBe(201);
    const full = { clientId, label: "Client review", expiresAt: "2098-12-31T23:59:59+05:30" };
    expect((await send(root, "post", "/api/content/shares", full)).status).toBe(200);
    expect(await shareRow(made.body.id)).toMatchObject({ shareToken: made.body.shareToken, label: "Client review", expiresAt: new Date(full.expiresAt) });
    for (const isRevoked of [true, false]) {
      expect((await send(root, "patch", `/api/content/shares/${made.body.id}`, { isRevoked })).status).toBe(200);
      expect((await shareRow(made.body.id)).isRevoked).toBe(String(isRevoked));
    }
    expect((await send(root, "patch", `/api/content/shares/${made.body.id}`, { label: null, expiresAt: null })).status).toBe(200);
    expect(await shareRow(made.body.id)).toMatchObject({ label: null, expiresAt: null, isRevoked: "false" });
  });
});

describe("a missing or empty body", () => {
  it("changes nothing on a post and on a share link, and makes the same post as an empty form", async () => {
    const p = await newPost();
    for (const body of [undefined, {}]) {
      const edited = await send(root, "patch", `/api/content-posts/${p.id}`, body);
      expect([edited.status, edited.body.id]).toEqual([200, p.id]);
      expect(await postRow(p.id)).toEqual(p);

      const link = await send(root, "patch", `/api/content-posts/shares/${share.id}`, body);
      expect(link.status).toBe(200);
      expect(link.body).toEqual(JSON.parse(JSON.stringify(share)));
      expect(await shareRow(share.id)).toEqual(share);

      const made = await send(root, "post", "/api/content-posts", body);
      expect(made.status).toBe(201);
      postIds.push(made.body.id);
      expect(await postRow(made.body.id)).toMatchObject({ title: null, caption: null, clientId: null });
    }
    // The link is still looked up first.
    expect((await send(root, "patch", `/api/content-posts/shares/${crypto.randomUUID()}`, {})).status).toBe(404);
  });

  it.each(WRONG.map((row) => [`${row[0].toUpperCase()} ${String(row[1]).replace(/^\(\) => /, "")}`, row[0], row[1]] as const))(
    "%s is answered without a server error",
    async (_name, method, url) => {
      // Approvals work without a body, so the shared post is put back afterwards.
      for (const body of [undefined, {}]) {
        const res = await send(root, method, url(), body);
        if (res.status === 201 && res.body.id) postIds.push(res.body.id);
        expect(res.status).toBeLessThan(500);
      }
      await db.update(contentPostsTable).set(post).where(eq(contentPostsTable.id, post.id));
    },
  );
});

describe("the delivery panel", () => {
  it("stores versions and their comments, the final file and the evidence", async () => {
    const p = await newPost({ status: "PRODUCTION" });
    const url = `/api/content-posts/${p.id}`;
    const version = { fileUrl: A, fileName: "cut.mp4", fileType: "VIDEO/MP4", stage: "REVISED", note: LONG };
    const full = await send(editor, "post", `${url}/versions`, version);
    expect(full.status).toBe(201);
    expect(full.body.version).toMatchObject({ ...version, versionNumber: 1 });
    const empty = await send(editor, "post", `${url}/versions`, { ...version, fileUrl: B, fileName: "", note: "" });
    expect(empty.status).toBe(201);
    expect(empty.body.version).toMatchObject({ fileUrl: B, fileName: null, note: null, versionNumber: 2 });

    const commentsUrl = `${url}/versions/${empty.body.version.id}/comments`;
    expect((await send(editor, "post", commentsUrl, { comment: "Cut here", timestampSec: 4 })).status).toBe(201);
    expect((await send(editor, "post", commentsUrl, { comment: "Louder" })).status).toBe(201);
    const comments = await db.select().from(creativeFileCommentsTable).where(eq(creativeFileCommentsTable.versionId, empty.body.version.id));
    expect(comments.map((c) => [c.comment, c.timestampSec, c.coordX]).sort()).toEqual([["Cut here", 4, null], ["Louder", null, null]]);

    const approved = await newPost({ status: "ADMIN_APPROVED", approvalStatus: "APPROVED", internalApprovalStatus: "APPROVED", scheduledAt: "2098-01-10", assetsLink: A, mediaFiles: [A], mediaUrls: [A] });
    const live = `/api/content-posts/${approved.id}`;
    expect((await send(editor, "post", `${live}/final-upload`, FINAL)).status).toBe(200);
    expect((await send(editor, "post", `${live}/publish`, EVIDENCE)).status).toBe(200);
    expect(await postRow(approved.id)).toMatchObject({ ...FINAL, ...EVIDENCE, status: "PUBLISHED", finalUploadStatus: "UPLOADED" });
    // The evidence can be corrected: an identifier instead of a link, and the day it went out.
    const corrected = { ...EVIDENCE, publishedUrl: "", platformPostId: "18001", publishedAt: "2026-12-20T10:00:00.000Z" };
    expect((await send(editor, "post", `${live}/publish`, corrected)).status).toBe(200);
    expect(await postRow(approved.id)).toMatchObject({ publishedUrl: null, platformPostId: "18001", publishedAt: new Date(corrected.publishedAt) });
  });

  it("rounds the time and the place of a comment to whole numbers", async () => {
    const p = await newPost({ status: "PRODUCTION" });
    const [version] = await db.insert(creativeVersionsTable).values({ contentPostId: p.id, versionNumber: 1, fileUrl: A }).returning();
    const url = `/api/content-posts/${p.id}/versions/${version.id}/comments`;
    const res = await send(editor, "post", url, { comment: "Cut here", timestampSec: 4.5, coordX: 12.4, coordY: 0.2 });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ timestampSec: 5, coordX: 12, coordY: 0 });
    const [stored] = await db.select().from(creativeFileCommentsTable).where(eq(creativeFileCommentsTable.id, res.body.id));
    expect(stored).toMatchObject({ comment: "Cut here", timestampSec: 5, coordX: 12, coordY: 0 });
  });
});

describe("feedback, shoots, social accounts and meetings", () => {
  it("stores client feedback", async () => {
    const p = await newPost();
    expect((await send(editor, "post", "/api/client/feedback", { postId: p.id, comment: ` ${LONG} ` })).status).toBe(201);
    expect((await postRow(p.id)).comments).toMatchObject([{ comment: LONG, userId: editor.id }]);
  });

  it("books a shoot with two fields or with all of them, and changes one field, all fields or none", async () => {
    const small = await send(root, "post", "/api/shoots", { title: "Small shoot", shootDate: "2098-03-01" });
    expect(small.status).toBe(201);
    shootIds.push(small.body.id);
    expect(await shootRow(small.body.id)).toMatchObject({ title: "Small shoot", shootDate: "2098-03-01", status: "PLANNED", crewAssignees: [], shotList: [] });

    const plain = {
      title: "Cafe reels", clientId, projectId: null, shootDate: "2098-03-02", startTime: "09:00", endTime: "12:30", locationName: "Cafe", googleMapsUrl: "https://maps.example.com/cafe",
      status: "CONFIRMED", equipmentList: ["Camera body", "LED light"], callSheetNotes: LONG,
    };
    const shots = [{ sceneNo: 1, description: "Wide", format: "REEL", durationSec: 4.5, isShot: false }];
    // Crew as objects, as a plain id and as an empty place; a shot as plain text, as the demo seed sends it.
    const crewAssignees = [{ userId: editor.id, role: "Camera" }, root.id, null];
    const full = await send(root, "post", "/api/shoots", { ...plain, crewAssignees, shotList: [...shots, "Team at work"], allowCrewConflicts: false });
    expect(full.status).toBe(201);
    shootIds.push(full.body.id);
    const stored = await shootRow(full.body.id);
    expect(stored).toMatchObject({ ...plain, shotList: shots, crewAssignees: [{ userId: editor.id, role: "Camera" }, { userId: root.id, role: "Assistant" }] });

    const url = `/api/shoots/${small.body.id}`;
    expect((await send(root, "patch", url, { status: "CONFIRMED" })).status).toBe(200);
    expect((await send(root, "patch", url, {})).status).toBe(200);
    expect(await shootRow(small.body.id)).toMatchObject({ title: "Small shoot", status: "CONFIRMED" });
    expect((await send(root, "patch", url, { ...plain, crewAssignees, shotList: shots, allowCrewConflicts: true })).status).toBe(200);
    expect(await shootRow(small.body.id)).toMatchObject({ ...plain, shotList: shots });
    const cleared = { clientId: null, locationName: null, googleMapsUrl: null, callSheetNotes: null, crewAssignees: [], equipmentList: [], shotList: [] };
    expect((await send(root, "patch", url, cleared)).status).toBe(200);
    expect(await shootRow(small.body.id)).toMatchObject(cleared);
  });

  it("adds and changes a social account, and sends posts to the calendar", async () => {
    const empty = await send(root, "post", "/api/social-accounts", { clientId, platform: "FACEBOOK", handle: "@cafe" });
    expect(empty.status).toBe(201);
    expect(await accountRow(empty.body.id)).toMatchObject({ clientId, platform: "FACEBOOK", handle: "@cafe", profileUrl: null, pageId: null });
    const full = { clientId, platform: "LINKEDIN", handle: "@cafe", profileUrl: "https://example.com/cafe", pageId: "123" };
    const added = await send(root, "post", "/api/social-accounts", full);
    expect(added.status).toBe(201);
    expect(await accountRow(added.body.id)).toMatchObject(full);

    const url = `/api/social-accounts/${added.body.id}`;
    const changes = { platform: "YOUTUBE", handle: "@cafe2", profileUrl: "https://example.com/cafe2", pageId: "456", isActive: false };
    expect((await send(root, "patch", url, changes)).status).toBe(200);
    expect(await accountRow(added.body.id)).toMatchObject({ ...changes, isActive: "false", clientId });
    expect((await send(root, "patch", url, { handle: null, profileUrl: null, pageId: null, isActive: "true" })).status).toBe(200);
    expect(await accountRow(added.body.id)).toMatchObject({ platform: "YOUTUBE", handle: null, profileUrl: null, pageId: null, isActive: "true" });

    const one = await send(root, "post", "/api/social-accounts/ignite", { clientId, caption: "Hello", platforms: ["INSTAGRAM"] });
    expect([one.status, one.body.created]).toEqual([201, 1]);
    const values = { clientId, caption: LONG, scheduledAt: "2098-01-20", title: "Diwali", assetsLink: "https://example.com/a.png" };
    const two = await send(root, "post", "/api/social-accounts/ignite", { ...values, platforms: ["INSTAGRAM", "FACEBOOK"] });
    expect([two.status, two.body.created]).toEqual([201, 2]);
    for (const row of two.body.posts as Post[]) expect(await postRow(row.id)).toMatchObject({ ...values, status: "IN_REVIEW" });
  });

  it("sends a post with an uploaded file to the calendar, and refuses any other address on this server", async () => {
    const upload = `/api/uploads/${crypto.randomUUID()}.png`;
    const values = { clientId, caption: "Hello", title: "Uploaded media", platforms: ["INSTAGRAM"] };
    const res = await send(root, "post", "/api/social-accounts/ignite", { ...values, assetsLink: upload });
    expect(res.status).toBe(201);
    expect((await postRow(res.body.posts[0].id)).assetsLink).toBe(upload);

    for (const assetsLink of ["/api/settings", "/api/uploads/../settings", "uploads/a.png", "javascript:alert(1)", "data:text/html,hi"]) {
      const refused = await send(root, "post", "/api/social-accounts/ignite", { ...values, title: "Refused media", assetsLink });
      expect([refused.status, refused.body.error.field, refused.body.error.message]).toEqual([400, "assetsLink", "assetsLink must be a web link or an uploaded file"]);
    }
    expect(await db.select().from(contentPostsTable).where(eq(contentPostsTable.title, "Refused media"))).toEqual([]);
    // The address of a profile is a web page, never an uploaded file.
    expect((await send(root, "patch", `/api/social-accounts/${account.id}`, { profileUrl: upload })).status).toBe(400);
  });

  it("saves a meeting and a shoot from the meeting form, and its status", async () => {
    const empty = { ...TIMES, title: "Review", description: "", meetingLink: "", location: "", clientId: "", projectId: "", status: "SCHEDULED", meetingType: "MEETING" };
    const made = await send(root, "post", "/api/meetings", empty);
    expect(made.status).toBe(201);
    meetingIds.push(made.body.id);
    expect(await meetingRow(made.body.id)).toMatchObject({ title: "Review", description: null, clientId: null, projectId: null, startTime: new Date(TIMES.startTime) });

    const details = { category: "Food", objective: "Sales", shotList: "Wide", deliverables: "Reel", equipment: "Camera", referenceLink: "https://example.com/ref", notes: "Early" };
    const full = {
      title: "Cafe", description: LONG, startTime: "2098-02-11T05:00:00.000Z", endTime: "2098-02-11T06:30:00.000Z", meetingLink: "https://example.com/meet", location: "Cafe",
      clientId, projectId: "", status: "SCHEDULED", meetingType: "SHOOT", shootDetails: details, attendeeUserIds: [editor.id],
    };
    const stored = { title: "[SHOOT] Cafe", meetingLink: full.meetingLink, location: "Cafe", clientId, startTime: new Date(full.startTime), endTime: new Date(full.endTime), durationMinutes: 90 };
    const attendeesOf = async (id: string) => (await db.select().from(meetingAttendees).where(eq(meetingAttendees.meetingId, id))).map((a) => a.userId);

    const asShoot = await send(root, "post", "/api/meetings", full);
    expect(asShoot.status).toBe(201);
    meetingIds.push(asShoot.body.id);
    const row = await meetingRow(asShoot.body.id);
    expect(row).toMatchObject(stored);
    expect(row.description).toContain(LONG);
    expect(row.description).toContain(encodeURIComponent(JSON.stringify(details)));
    expect(await attendeesOf(asShoot.body.id)).toEqual([editor.id]);

    // The same form on a stored meeting, first full, then emptied. The crew is free again by then.
    expect((await send(root, "patch", `/api/meetings/${asShoot.body.id}/status`, { status: "CANCELLED" })).status).toBe(200);
    expect((await meetingRow(asShoot.body.id)).status).toBe("CANCELLED");
    const url = `/api/meetings/${made.body.id}`;
    expect((await send(root, "put", url, full)).status).toBe(200);
    expect(await meetingRow(made.body.id)).toMatchObject(stored);
    expect(await attendeesOf(made.body.id)).toEqual([editor.id]);
    expect((await send(root, "put", url, { ...empty, status: "COMPLETED", attendeeUserIds: [] })).status).toBe(200);
    expect(await meetingRow(made.body.id)).toMatchObject({ title: "Review", description: null, clientId: null, status: "COMPLETED" });
    expect(await attendeesOf(made.body.id)).toEqual([root.id]);
  });
});
