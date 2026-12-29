// Deleting an attachment also removes the stored file, but only when nothing else refers to it (be-platform#4).
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { eq, inArray, sql } from "drizzle-orm";
import { db, pool } from "@workspace/db";
import {
  clientsTable,
  contentPostsTable,
  creativeVersionsTable,
  fileAttachmentsTable,
  storedFilesTable,
  tasksTable,
} from "@workspace/db/schema";
import app from "../../artifacts/api-server/src/app";
import { UPLOADS_DIR } from "../../artifacts/api-server/src/routes/uploads";
import { getStorageProvider } from "../../artifacts/api-server/src/lib/storage";
import {
  cleanupDefaults,
  findFileReference,
  removeUnreferencedUpload,
  scheduleUploadCleanup,
  uploadCleanupsFinished,
  uploadedFileName,
} from "../../artifacts/api-server/src/lib/storedFileCleanup";
import * as shutdown from "../../artifacts/api-server/src/lib/shutdown";
import { bearer } from "../security/helpers";
import { getTestAdmin } from "../test-helper";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

let token = "";
let clientId = "";
const taskIds: string[] = [];
const postIds: string[] = [];
const names: string[] = [];

const nameOf = (url: string) => url.split("/").pop()!;
const onDisk = (url: string) => fs.existsSync(path.join(UPLOADS_DIR, nameOf(url)));
const registered = async (url: string) =>
  (await db.select().from(storedFilesTable).where(eq(storedFilesTable.filename, nameOf(url)))).length;

async function newTask(): Promise<string> {
  const [t] = await db.insert(tasksTable).values({ title: `File removal ${crypto.randomUUID()}` } as any).returning({ id: tasksTable.id });
  taskIds.push(t.id);
  return t.id;
}

async function newPost(values: Record<string, unknown>): Promise<string> {
  const [p] = await db.insert(contentPostsTable).values({ clientId, title: "File removal", ...values } as any).returning({ id: contentPostsTable.id });
  postIds.push(p.id);
  return p.id;
}

async function attach(taskId: string): Promise<{ id: string; url: string }> {
  const res = await request(app)
    .post(`/api/attachments/upload?entityType=task&entityId=${taskId}`)
    .set(bearer(token))
    .attach("file", PNG, { filename: "work.png", contentType: "image/png" });
  expect(res.status).toBe(201);
  names.push(nameOf(res.body.url));
  return res.body;
}

const removeRow = (id: string) => request(app).delete(`/api/attachments/${id}`).set(bearer(token));
/** Deletes the attachment and waits for the cleanup that follows in the background. */
async function remove(id: string) {
  const res = await removeRow(id);
  await uploadCleanupsFinished();
  return res;
}
const postById = async (id: string) => (await db.select().from(contentPostsTable).where(eq(contentPostsTable.id, id)))[0];

beforeAll(async () => {
  token = (await getTestAdmin()).token;
  const [c] = await db.insert(clientsTable).values({ companyName: `File removal ${crypto.randomUUID()}` } as any).returning({ id: clientsTable.id });
  clientId = c.id;
});

beforeEach(() => { cleanupDefaults.graceMs = 0; });
afterEach(async () => {
  await uploadCleanupsFinished(); // a cleanup still running must not reach into the next test
  vi.restoreAllMocks();
});

afterAll(async () => {
  if (postIds.length) await db.delete(contentPostsTable).where(inArray(contentPostsTable.id, postIds));
  if (taskIds.length) {
    await db.delete(fileAttachmentsTable).where(inArray(fileAttachmentsTable.entityId, taskIds));
    await db.delete(tasksTable).where(inArray(tasksTable.id, taskIds));
  }
  if (clientId) await db.delete(clientsTable).where(eq(clientsTable.id, clientId));
  if (names.length) await db.delete(storedFilesTable).where(inArray(storedFilesTable.filename, names));
  for (const n of names) fs.rmSync(path.join(UPLOADS_DIR, n), { force: true, recursive: true });
});

describe("deleting an attachment", () => {
  it("removes an unshared file; the link then answers like any unknown file", async () => {
    const a = await attach(await newTask());
    expect((await request(app).get(a.url)).status).toBe(200);
    expect(await registered(a.url)).toBe(1);

    expect((await remove(a.id)).status).toBe(204);

    expect(onDisk(a.url)).toBe(false);
    expect(await registered(a.url)).toBe(0);
    const gone = await request(app).get(a.url);
    const unknown = await request(app).get(`/api/uploads/${crypto.randomUUID()}.png`);
    expect(gone.status).toBe(404);
    expect(gone.body).toEqual(unknown.body);
    expect((await request(app).get(a.url.replace("/api/", "/api/v1/"))).status).toBe(404);
  });

  it("also stops serving an old file whose content is still in the database", async () => {
    const a = await attach(await newTask());
    await db.update(storedFilesTable).set({ data: PNG.toString("base64") }).where(eq(storedFilesTable.filename, nameOf(a.url)));
    fs.rmSync(path.join(UPLOADS_DIR, nameOf(a.url)));

    expect((await remove(a.id)).status).toBe(204);
    expect((await request(app).get(a.url)).status).toBe(404);
  });

  it.each(["IDEA", "SCRIPTING", "SHOOTING", "DESIGNING", "PRODUCTION", "IN_REVIEW"])(
    "in production (%s): the task's own post gives up its copy, its version goes up and the file is removed",
    async (status) => {
      const taskId = await newTask();
      const postId = await newPost({ linkedTaskId: taskId, status, version: 5 });
      const a = await attach(taskId);
      expect(await postById(postId)).toMatchObject({ mediaUrls: [a.url], mediaFiles: [a.url], coverImageUrl: a.url, version: 6 });

      expect((await remove(a.id)).status).toBe(204);
      expect(await postById(postId)).toMatchObject({ mediaUrls: [], mediaFiles: [], coverImageUrl: null, version: 7, status });
      expect(onDisk(a.url)).toBe(false);
    },
  );

  it.each(["ADMIN_APPROVED", "SCHEDULED", "SCHEDULING", "PUBLISHED", "POSTED", "COMPLETED", "CANCELLED"])(
    "after production (%s): the post keeps its creative and the file stays",
    async (status) => {
      const taskId = await newTask();
      const postId = await newPost({ linkedTaskId: taskId, status: "PRODUCTION" });
      const a = await attach(taskId);
      await db.update(contentPostsTable).set({ status }).where(eq(contentPostsTable.id, postId));
      const before = await postById(postId);

      expect((await remove(a.id)).status).toBe(204);
      expect(await db.select().from(fileAttachmentsTable).where(eq(fileAttachmentsTable.id, a.id))).toEqual([]);
      const after = await postById(postId);
      expect(after).toMatchObject({ mediaUrls: [a.url], mediaFiles: [a.url], coverImageUrl: a.url, status, version: before.version });
      expect((await request(app).get(a.url)).status).toBe(200);
    },
  );

  it.each(["ADMIN_APPROVED", "SCHEDULED", "SCHEDULING", "PUBLISHED", "POSTED", "COMPLETED", "CANCELLED"])(
    "after production (%s): an upload is attached to the task but not added to the post",
    async (status) => {
      const taskId = await newTask();
      const approvals = { approvalStatus: "APPROVED", internalApprovalStatus: "APPROVED", clientApprovalStatus: "APPROVED" };
      const postId = await newPost({ linkedTaskId: taskId, status, mediaUrls: ["https://example.com/final.png"], ...approvals });
      const before = await postById(postId);
      const a = await attach(taskId);
      expect(await db.select().from(fileAttachmentsTable).where(eq(fileAttachmentsTable.id, a.id))).toHaveLength(1);
      expect(await postById(postId)).toEqual(before);
    },
  );

  describe("on a post in review", () => {
    const APPROVALS: Array<[string, Record<string, string>]> = [
      ["the manager's", { internalApprovalStatus: "APPROVED", approvalStatus: "PENDING", clientApprovalStatus: "PENDING" }],
      ["the client's", { internalApprovalStatus: "PENDING", approvalStatus: "PENDING", clientApprovalStatus: "APPROVED" }],
    ];
    const WITHDRAWN = { internalApprovalStatus: "PENDING", approvalStatus: "PENDING", clientApprovalStatus: "PENDING", status: "IN_REVIEW" };

    it.each(APPROVALS)("%s approval is withdrawn when a file is added, and when one is deleted", async (_who, approval) => {
      const taskId = await newTask();
      const postId = await newPost({ linkedTaskId: taskId, status: "IN_REVIEW", ...approval });
      const [version] = await db
        .insert(creativeVersionsTable)
        .values({ contentPostId: postId, versionNumber: 1, fileUrl: "https://example.com/v1.png", approvalStatus: "APPROVED" } as any)
        .returning({ id: creativeVersionsTable.id });
      const versionNow = async () => (await db.select().from(creativeVersionsTable).where(eq(creativeVersionsTable.id, version.id)))[0];

      const a = await attach(taskId);
      expect(await postById(postId)).toMatchObject({ ...WITHDRAWN, mediaUrls: [a.url] });
      expect(await versionNow()).toMatchObject({ isInvalidated: true, approvalStatus: "INVALIDATED" });

      await db.update(contentPostsTable).set(approval as any).where(eq(contentPostsTable.id, postId));
      await db.update(creativeVersionsTable).set({ isInvalidated: false, approvalStatus: "APPROVED" }).where(eq(creativeVersionsTable.id, version.id));
      expect((await remove(a.id)).status).toBe(204);
      expect(await postById(postId)).toMatchObject({ ...WITHDRAWN, mediaUrls: [] });
      expect(await versionNow()).toMatchObject({ isInvalidated: true, approvalStatus: "INVALIDATED" });
    });

    it("the review state stays as it is when nobody had approved", async () => {
      const review = { status: "IN_REVIEW", internalApprovalStatus: "CHANGES_REQUESTED", approvalStatus: "PENDING", clientApprovalStatus: "PENDING", rejectionNote: "Bigger logo" };
      const taskId = await newTask();
      const postId = await newPost({ linkedTaskId: taskId, ...review });
      const a = await attach(taskId);
      expect(await postById(postId)).toMatchObject({ ...review, mediaUrls: [a.url] });
      expect((await remove(a.id)).status).toBe(204);
      expect(await postById(postId)).toMatchObject({ ...review, mediaUrls: [] });
    });

    it("an approval stays when the file was not part of the post, or is attached a second time", async () => {
      const taskId = await newTask();
      const a = await attach(taskId);
      const postId = await newPost({ linkedTaskId: taskId, status: "IN_REVIEW", internalApprovalStatus: "APPROVED", mediaUrls: ["https://example.com/a.png"] });
      const before = await postById(postId);
      const again = await request(app)
        .post("/api/attachments")
        .set(bearer(token))
        .send({ entityType: "task", entityId: taskId, filename: "a.png", url: "https://example.com/a.png" });
      expect(again.status).toBe(201);
      expect((await remove(a.id)).status).toBe(204);
      expect(await postById(postId)).toEqual(before);
    });
  });

  it("a content form opened before the deletion can no longer save the dead link back", async () => {
    const taskId = await newTask();
    const postId = await newPost({ linkedTaskId: taskId, status: "PRODUCTION" });
    const a = await attach(taskId);
    const opened = await postById(postId);
    expect((await remove(a.id)).status).toBe(204);
    const save = await request(app)
      .patch(`/api/content/${postId}`)
      .set(bearer(token))
      .send({ mediaUrls: [a.url], version: opened.version });
    expect(save.status).toBe(409);
    expect((await postById(postId)).mediaUrls).toEqual([]);
  });

  it("keeps the file while a second attachment uses it, and removes it with the last one", async () => {
    const a = await attach(await newTask());
    const [second] = await db
      .insert(fileAttachmentsTable)
      .values({ entityType: "task", entityId: await newTask(), filename: "copy.png", url: a.url } as any)
      .returning({ id: fileAttachmentsTable.id });

    expect((await remove(a.id)).status).toBe(204);
    expect((await request(app).get(a.url)).status).toBe(200);
    expect(await registered(a.url)).toBe(1);

    expect((await remove(second.id)).status).toBe(204);
    expect((await request(app).get(a.url)).status).toBe(404);
  });

  it.each([
    ["the media list of another post", async (url: string) => void (await newPost({ mediaFiles: [url] }))],
    ["a soft-deleted post", async (url: string) => void (await newPost({ coverImageUrl: url, deletedAt: new Date() }))],
    ["a full address inside free text", async (url: string) => void (await newPost({ caption: `see https://app.example.com${url}?x=1.` }))],
    ["a nested JSON value", async (url: string) => {
      await db.update(clientsTable).set({ brandKit: { logos: [{ light: url }] } }).where(eq(clientsTable.id, clientId));
    }],
    ["a creative version", async (url: string) => {
      const contentPostId = await newPost({});
      await db.insert(creativeVersionsTable).values({ contentPostId, versionNumber: 1, fileUrl: url } as any);
    }],
  ])("keeps the file when it is still in %s", async (_label, refer) => {
    const a = await attach(await newTask());
    await refer(a.url);
    expect((await remove(a.id)).status).toBe(204);
    expect((await request(app).get(a.url)).status).toBe(200);
  });

  it("finds a reference in a table the code knows nothing about", async () => {
    const name = `${crypto.randomUUID()}.png`;
    expect(await findFileReference(name)).toBeNull();
    await db.execute(sql.raw(`CREATE TABLE "zz Future's table" (whatever text[])`));
    try {
      await db.execute(sql.raw(`INSERT INTO "zz Future's table" VALUES (ARRAY['/api/uploads/${name.toUpperCase()}'])`));
      expect(await findFileReference(name)).toBe("zz Future's table");
    } finally {
      await db.execute(sql.raw(`DROP TABLE "zz Future's table"`));
    }
  });

  it("still succeeds when the file cannot be removed", async () => {
    const a = await attach(await newTask());
    const spy = vi.spyOn(getStorageProvider(), "deleteFile").mockRejectedValue(new Error("disk is read-only"));
    expect((await remove(a.id)).status).toBe(204);
    expect(spy).toHaveBeenCalledWith(nameOf(a.url));
    expect(await db.select().from(fileAttachmentsTable).where(eq(fileAttachmentsTable.id, a.id))).toEqual([]);
    expect(onDisk(a.url)).toBe(true);
    expect(await registered(a.url)).toBe(1);
  });

  it("answers the request without waiting for the removal", async () => {
    let release = () => {};
    vi.spyOn(getStorageProvider(), "deleteFile").mockReturnValue(new Promise((resolve) => { release = () => resolve(true); }));
    const a = await attach(await newTask());
    try {
      expect((await removeRow(a.id)).status).toBe(204);
      await vi.waitFor(() => expect(getStorageProvider().deleteFile).toHaveBeenCalled());
    } finally {
      release();
    }
    await uploadCleanupsFinished();
  });

  it("answers the request before the grace period is over", async () => {
    cleanupDefaults.graceMs = 1500;
    const a = await attach(await newTask());
    expect((await removeRow(a.id)).status).toBe(204);
    expect(onDisk(a.url)).toBe(true);
    await uploadCleanupsFinished();
    expect(onDisk(a.url)).toBe(false);
  });

  it("keeps a file whose link another transaction was still saving", async () => {
    const a = await attach(await newTask());
    const postId = await newPost({});
    await db.delete(fileAttachmentsTable).where(eq(fileAttachmentsTable.id, a.id));
    const other = await pool.connect();
    try {
      await other.query("BEGIN");
      await other.query("UPDATE content_posts SET cover_image_url = $1 WHERE id = $2", [a.url, postId]);
      expect(await findFileReference(nameOf(a.url))).toBeNull();
      const cleanup = removeUnreferencedUpload(a.url, { graceMs: 1500 });
      await new Promise((r) => setTimeout(r, 500));
      await other.query("COMMIT");
      expect(await cleanup).toBe("still-referenced");
    } finally {
      await other.query("ROLLBACK");
      other.release();
    }
    expect((await request(app).get(a.url)).status).toBe(200);
  });

  it("clears a copy that a download wrote back between the two removal steps", async () => {
    const a = await attach(await newTask());
    await db.delete(fileAttachmentsTable).where(eq(fileAttachmentsTable.id, a.id));
    await db.update(storedFilesTable).set({ data: PNG.toString("base64") }).where(eq(storedFilesTable.filename, nameOf(a.url)));
    const storage = getStorageProvider();
    const original = storage.deleteFile.bind(storage);
    let downloaded = 0;
    vi.spyOn(storage, "deleteFile").mockImplementation(async (key) => {
      const done = await original(key);
      if (!downloaded) downloaded = (await request(app).get(a.url)).status;
      return done;
    });
    expect(await removeUnreferencedUpload(a.url)).toBe("removed");
    expect(downloaded).toBe(200);
    expect(onDisk(a.url)).toBe(false);
    expect((await request(app).get(a.url)).status).toBe(404);
  });

  it("keeps the file when the search fails", async () => {
    const a = await attach(await newTask());
    await db.delete(fileAttachmentsTable).where(eq(fileAttachmentsTable.id, a.id));
    vi.spyOn(db, "transaction").mockRejectedValueOnce(new Error("connection lost"));
    expect(await removeUnreferencedUpload(a.url)).toBe("failed");
    expect(onDisk(a.url)).toBe(true);
    expect(await registered(a.url)).toBe(1);
  });

  it("keeps the file when the search hits its time limit", async () => {
    const a = await attach(await newTask());
    await db.delete(fileAttachmentsTable).where(eq(fileAttachmentsTable.id, a.id));
    const other = await pool.connect();
    try {
      await other.query("BEGIN");
      await other.query("LOCK TABLE vendors IN ACCESS EXCLUSIVE MODE"); // the search has to wait for this table
      await expect(findFileReference(nameOf(a.url), 300)).rejects.toMatchObject({ cause: { code: "57014" } });
      expect(await removeUnreferencedUpload(a.url, { searchTimeoutMs: 300 })).toBe("failed");
    } finally {
      await other.query("ROLLBACK");
      other.release();
    }
    expect(onDisk(a.url)).toBe(true);
    expect(await registered(a.url)).toBe(1);
  });

  it("does not touch storage for an outside link", async () => {
    const spy = vi.spyOn(getStorageProvider(), "deleteFile");
    const created = await request(app)
      .post("/api/attachments")
      .set(bearer(token))
      .send({ entityType: "task", entityId: await newTask(), filename: "brief", url: "https://example.com/brief.pdf" });
    expect(created.status).toBe(201);
    expect((await remove(created.body.id)).status).toBe(204);
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("many cleanups at once", () => {
  const someUrls = (count: number) => Array.from({ length: count }, () => `/api/uploads/${crypto.randomUUID()}.png`);

  /** Records every search and disk removal, and how many of them overlapped. */
  function watchSteps() {
    const seen = { order: [] as string[], active: 0, most: 0 };
    const watched = <A extends unknown[], R>(name: string, original: (...args: A) => Promise<R>) => async (...args: A) => {
      seen.order.push(name);
      seen.most = Math.max(seen.most, ++seen.active);
      try {
        return await original(...args);
      } finally {
        seen.active--;
      }
    };
    const storage = getStorageProvider();
    const search = watched("search", db.transaction.bind(db));
    const remove = watched("delete", storage.deleteFile.bind(storage));
    vi.spyOn(db, "transaction").mockImplementation(search as any);
    vi.spyOn(storage, "deleteFile").mockImplementation(remove);
    return seen;
  }

  it("work one after the other, and all finish", async () => {
    const seen = watchSteps();
    for (const url of someUrls(20)) scheduleUploadCleanup(url);
    await uploadCleanupsFinished();
    expect(seen.most).toBe(1);
    expect(seen.order.filter((s) => s === "search")).toHaveLength(40);
    expect(seen.order.filter((s) => s === "delete")).toHaveLength(40);
  });

  it("wait out the grace period side by side", async () => {
    cleanupDefaults.graceMs = 1500;
    const started = Date.now();
    for (const url of someUrls(10)) scheduleUploadCleanup(url);
    await uploadCleanupsFinished();
    expect(Date.now() - started).toBeLessThan(12_000); // one after the other the pauses alone take 15 s
  });

  it("go on after one of them failed", async () => {
    const [first, second] = someUrls(2);
    vi.spyOn(db, "transaction").mockRejectedValueOnce(new Error("connection lost"));
    expect(await Promise.all([removeUnreferencedUpload(first), removeUnreferencedUpload(second)])).toEqual(["failed", "removed"]);
  });

  it("start no more work once the server is shutting down, and keep the files", async () => {
    const a = await attach(await newTask());
    await db.delete(fileAttachmentsTable).where(eq(fileAttachmentsTable.id, a.id));
    const seen = watchSteps();
    const draining = vi.spyOn(shutdown, "isDraining").mockReturnValue(false);
    const waiting = removeUnreferencedUpload(a.url, { graceMs: 300 });
    await vi.waitFor(() => expect(seen).toMatchObject({ order: ["search"], active: 0 }), { interval: 5 });
    draining.mockReturnValue(true);
    expect(await waiting).toBe("stopped");
    expect(await removeUnreferencedUpload(a.url)).toBe("stopped");
    expect(seen.order).toEqual(["search"]);
    expect(onDisk(a.url)).toBe(true);
    expect(await registered(a.url)).toBe(1);
  });
});

describe("the storage provider and the file name rule", () => {
  it("tells a missing file from one that could not be removed, and refuses paths", async () => {
    const storage = getStorageProvider();
    expect(await storage.deleteFile(`${crypto.randomUUID()}.png`)).toBe(false);
    const folder = `${crypto.randomUUID()}.png`;
    names.push(folder);
    fs.mkdirSync(path.join(UPLOADS_DIR, folder));
    await expect(storage.deleteFile(folder)).rejects.toThrow();
    await expect(storage.deleteFile("../secret.png")).rejects.toThrow("Invalid storage key");
    await expect(storage.deleteFile("..")).rejects.toThrow("Invalid storage key");
  });

  it("only accepts this server's own generated upload names", () => {
    const name = `${crypto.randomUUID()}.png`;
    expect(uploadedFileName(`/api/uploads/${name}`)).toBe(name);
    expect(uploadedFileName(`/api/v1/uploads/${name}`)).toBe(name);
    for (const url of [`https://example.com/api/uploads/${name}`, "/api/uploads/..", "/api/uploads/logo.png", `/api/uploads/../${name}`, null]) {
      expect(uploadedFileName(url)).toBeNull();
    }
  });
});
