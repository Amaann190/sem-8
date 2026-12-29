// The content list, its optional paging / trimming / "my queue" parameters, the client picker list and the check for
// posts that still need approval.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { eq, inArray } from "drizzle-orm";
import { db, pool } from "@workspace/db";
import { clientsTable, contentPostsTable, usersTable } from "@workspace/db/schema";
import app from "../../artifacts/api-server/src/app";
import { NotificationService } from "../../artifacts/api-server/src/services/notificationService";
import { API_ORIGIN_HEADERS, bearer, createRoot, createUser, type SeededUser } from "../security/helpers";

type Row = Record<string, any>;
type NewPost = typeof contentPostsTable.$inferInsert;

const LIST_KEYS = [
  "id", "platform", "contentType", "status", "caption", "description", "referenceUrl", "assetsLink", "mediaUrls", "scheduledAt",
  "shootDate", "taskDueDate", "clientId", "clientName", "clientStatus", "clientCategory", "title", "script", "ideation", "format",
  "needsRevision", "approvalStatus", "approvedBy", "approvedAt", "rejectionNote", "referenceLinks", "customProperties", "comments",
  "assigneeId", "publisherId", "linkedTaskId", "assetVersions", "ideationAssignedTo", "videographerId", "editorId", "approverId",
  "currentOwnerId", "conceptHook", "scriptBody", "scriptScenes", "trendingAudioUrl", "shotList", "shootLocation", "shootTimeSlot",
  "shootEquipmentProps", "rawFootageUrl", "shootCompletedAt", "videographerNotes", "mediaFiles", "coverImageUrl", "qcChecklist",
  "internalApprovalStatus", "internalApprovedBy", "internalApprovedAt", "isFastTrack", "clientApprovalStatus", "clientApprovedBy",
  "clientApprovedAt", "finalUploadStatus", "finalFileName", "finalFileType", "finalFileVersion", "finalStorageLocation",
  "finalUploadedBy", "finalUploadedAt", "publishingStatus", "publishedPlatform", "publishedAccount", "publishedUrl", "platformPostId",
  "publicationProofUrl", "publishedBy", "publishedAt", "verificationStatus", "verifiedBy", "verifiedAt", "version", "createdAt",
];

let root: SeededUser;
let me: SeededUser;
let colleague: SeededUser;
let outsider: SeededUser;
let clientA: string;
let clientB: string;
let clientC: string;
let clientEmpty: string;
let clientDeleted: string;
/** Every post this file inserts, by a short name. */
const ids: Record<string, string> = {};
const names = (rows: Row[]) => rows.map((r) => Object.keys(ids).find((k) => ids[k] === r.id)).filter((n): n is string => Boolean(n));

const get = (path: string, user = me) => request(app).get(`/api/content-posts${path}`).set(bearer(user.token));
async function list(query = "", user = me): Promise<Row[]> {
  const res = await get(query, user);
  expect(res.status, JSON.stringify(res.body).slice(0, 300)).toBe(200);
  return res.body;
}

async function post(name: string, values: NewPost) {
  ids[name] = crypto.randomUUID();
  await db.insert(contentPostsTable).values({ id: ids[name], title: name, clientId: clientA, ...values });
}
async function client(name: string, values: Partial<typeof clientsTable.$inferInsert> = {}) {
  const [row] = await db.insert(clientsTable).values({ companyName: `${name} ${crypto.randomUUID().slice(0, 8)}`, ...values }).returning({ id: clientsTable.id });
  return row.id;
}
const at = (minute: number) => new Date(Date.UTC(2090, 0, 1, 0, minute));

beforeAll(async () => {
  root = await createRoot();
  me = await createUser({ systemRole: "EMPLOYEE", allowedModules: ["content"], name: "Paging Me" });
  colleague = await createUser({ systemRole: "EMPLOYEE", allowedModules: ["content"], name: "Paging Colleague" });
  outsider = await createUser({ systemRole: "EMPLOYEE", allowedModules: ["tasks"], name: "Paging Outsider" });
  clientA = await client("Paging A", { status: "ACTIVE", category: "RETAINER" });
  clientB = await client("Paging B", { status: "CLOSED" });
  clientC = await client("Paging C");
  clientEmpty = await client("Paging Empty");
  clientDeleted = await client("Paging Deleted", { deletedAt: new Date() });

  // Order: text dates ascending ('' first), dateless last; within one date the newest first.
  await post("emptyDate", { scheduledAt: "", createdAt: at(1), status: "IDEA" });
  await post("early", { scheduledAt: "2090-01-31", createdAt: at(2), status: "IDEA", clientId: clientB });
  await post("dayOld", { scheduledAt: "2090-02-01", createdAt: at(3), status: "PRODUCTION" });
  await post("dayNew", { scheduledAt: "2090-02-01", createdAt: at(4), status: "IN_REVIEW", internalApprovalStatus: "CHANGES_REQUESTED" });
  await post("dayTime", { scheduledAt: "2090-02-01T09:00:00.000Z", createdAt: at(5), status: "DESIGNING" });
  await post("noClient", { scheduledAt: "2090-02-28", createdAt: at(6), clientId: null, status: "SCRIPTING" });
  await post("later", { scheduledAt: "2090-03-01", createdAt: at(7), status: "SHOOTING", clientId: clientB });
  await post("undatedOld", { scheduledAt: null, createdAt: at(8), status: "IDEA", clientId: clientC });
  await post("undatedNew", { scheduledAt: null, createdAt: at(9), status: "IDEA" });
  await post("deletedClient", { scheduledAt: "2090-02-02", createdAt: at(10), clientId: clientDeleted, status: "SHOOTING" });
});

afterEach(() => vi.restoreAllMocks());

afterAll(async () => {
  await db.delete(contentPostsTable).where(inArray(contentPostsTable.id, Object.values(ids)));
  await db.delete(clientsTable).where(inArray(clientsTable.id, [clientA, clientB, clientC, clientEmpty, clientDeleted]));
  await db.delete(usersTable).where(inArray(usersTable.id, [root.id, me.id, colleague.id, outsider.id])).catch(() => {});
});

const FULL_ORDER = ["emptyDate", "early", "dayNew", "dayOld", "dayTime", "noClient", "later", "undatedNew", "undatedOld"];

describe("the content list without the new parameters", () => {
  it("pin: returns every post in order, without those of a deleted client, and with those that have no client", async () => {
    expect(names(await list())).toEqual(FULL_ORDER);
    expect(names(await list("", root))).toEqual(FULL_ORDER);
  });

  it("pin: each row has exactly the listed keys, in this order", async () => {
    const rows = await list();
    for (const row of rows) expect(Object.keys(row)).toEqual(LIST_KEYS);
    const row = rows.find((r) => r.id === ids.dayOld)!;
    const [stored] = await db.select().from(contentPostsTable).where(eq(contentPostsTable.id, ids.dayOld));
    const [owner] = await db.select().from(clientsTable).where(eq(clientsTable.id, clientA));
    const expected: Row = { ...JSON.parse(JSON.stringify(stored)), clientName: owner.companyName, clientStatus: "ACTIVE", clientCategory: "RETAINER" };
    for (const key of LIST_KEYS) expect(row[key], key).toEqual(expected[key]);
    expect(rows.find((r) => r.id === ids.noClient)).toMatchObject({ clientId: null, clientName: null, clientStatus: null, clientCategory: null });
  });

  it("pin: is a plain array without a total header", async () => {
    const res = await get("");
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.headers["x-total-count"]).toBeUndefined();
  });

  it("pin: each filter narrows the list and they combine", async () => {
    expect(names(await list(`?clientId=${clientB}`))).toEqual(["early", "later"]);
    expect(names(await list(`?clientId=${clientDeleted}`))).toEqual([]);
    expect(names(await list("?month=2090-02"))).toEqual(["dayNew", "dayOld", "dayTime", "noClient"]);
    expect(names(await list("?status=IDEA"))).toEqual(["emptyDate", "early", "undatedNew", "undatedOld"]);
    expect(names(await list("?internalApprovalStatus=CHANGES_REQUESTED"))).toEqual(["dayNew"]);
    expect(names(await list(`?status=PRODUCTION&month=2090-02&clientId=${clientA}`))).toEqual(["dayOld"]);
    expect(names(await list(`?status=PRODUCTION&month=2090-02&clientId=${clientB}`))).toEqual([]);
    await db.update(contentPostsTable).set({ currentOwnerId: colleague.id }).where(eq(contentPostsTable.id, ids.dayNew));
    try {
      expect(names(await list(`?currentOwnerId=${colleague.id}`))).toEqual(["dayNew"]);
    } finally {
      await db.update(contentPostsTable).set({ currentOwnerId: null }).where(eq(contentPostsTable.id, ids.dayNew));
    }
  });

  it("pin: a month that is not YYYY-MM and an empty filter are ignored", async () => {
    expect(names(await list("?month=2090-2"))).toEqual(FULL_ORDER);
    expect(names(await list("?month=&status=&clientId="))).toEqual(FULL_ORDER);
  });

  it("pin: needs the content permission", async () => {
    expect((await get("", outsider)).status).toBe(403);
    expect((await request(app).get("/api/content-posts")).status).toBe(401);
  });
});

// Until this phase the route answered 500 on every call (it read the client's name without joining the clients), so only
// its permission can be pinned on the old code.
describe("the check for upcoming posts without approval", () => {
  const upcoming: string[] = [];
  const add = async (name: string, values: NewPost) => {
    await post(name, values);
    upcoming.push(ids[name]);
  };
  /** Midnight on the server's clock, `days` from today, plus `ms`. */
  const local = (days: number, ms = 0) => {
    const n = new Date();
    return new Date(new Date(n.getFullYear(), n.getMonth(), n.getDate() + days).getTime() + ms);
  };
  const run = (user = me) => request(app).post("/api/content-posts/check-upcoming-approvals").set(bearer(user.token)).set(API_ORIGIN_HEADERS).send({});
  const expectedIn = ["dueStart", "dueTomorrow", "dueEnd", "dueOtherFormat", "dueNullApproval", "dueRejected", "dueDeletedClient", "duePublished"];

  beforeAll(async () => {
    const soon = local(1, 12 * 3600_000).toISOString();
    await add("dueStart", { scheduledAt: local(0).toISOString() });
    await add("dueBefore", { scheduledAt: local(0, -1).toISOString() });
    await add("dueTomorrow", { scheduledAt: soon });
    await add("dueEnd", { scheduledAt: local(3, -1).toISOString() });
    await add("dueAfter", { scheduledAt: local(3).toISOString() });
    await add("dueOtherFormat", { scheduledAt: local(1).toDateString() });
    await add("dueNotADate", { scheduledAt: "soon" });
    await add("dueEmpty", { scheduledAt: "" });
    await add("dueNone", { scheduledAt: null });
    await add("dueApproved", { scheduledAt: soon, internalApprovalStatus: "APPROVED" });
    await add("dueNullApproval", { scheduledAt: soon, internalApprovalStatus: null });
    await add("dueRejected", { scheduledAt: soon, internalApprovalStatus: "REJECTED" });
    // The date and approval filter is all there is: a post of a deleted client and one that is already live are reported too.
    await add("dueDeletedClient", { scheduledAt: soon, clientId: clientDeleted });
    await add("duePublished", { scheduledAt: soon, status: "PUBLISHED" });
  });
  afterAll(async () => {
    await db.delete(contentPostsTable).where(inArray(contentPostsTable.id, upcoming));
  });

  it("new: reports posts due from today to the end of the day after tomorrow that are not approved", async () => {
    vi.spyOn(NotificationService, "notifyAdminsAndManagers").mockResolvedValue(undefined as never);
    const res = await run();
    expect(res.status).toBe(200);
    expect(Object.keys(res.body)).toEqual(["success", "totalUrgent", "urgentPosts"]);
    expect(res.body.success).toBe(true);
    expect(res.body.totalUrgent).toBe(res.body.urgentPosts.length);
    expect(names(res.body.urgentPosts).sort()).toEqual([...expectedIn].sort());
    const stored = await db.select({ id: contentPostsTable.id, title: contentPostsTable.title, scheduledAt: contentPostsTable.scheduledAt }).from(contentPostsTable).where(inArray(contentPostsTable.id, upcoming));
    for (const p of res.body.urgentPosts.filter((u: Row) => upcoming.includes(u.id))) expect(p).toEqual(stored.find((s) => s.id === p.id));
  });

  it("new: tells the managers about the first five of them", async () => {
    const notify = vi.spyOn(NotificationService, "notifyAdminsAndManagers").mockResolvedValue(undefined as never);
    const res = await run();
    expect(res.body.urgentPosts.length).toBeGreaterThan(5);
    expect(notify.mock.calls.map(([n]) => n)).toEqual(
      res.body.urgentPosts.slice(0, 5).map((p: Row) => ({
        type: "CONTENT_IN_REVIEW",
        priority: "HIGH",
        title: `⏰ Urgent Content Approval: ${p.title}`,
        message: `Scheduled for ${p.scheduledAt.split("T")[0]} (within 1-2 days). Manager approval required before sending to client!`,
        actionUrl: `/content?postId=${p.id}`,
        referenceId: p.id,
        referenceType: "CONTENT",
      })),
    );
  });

  it("pin: needs the content permission", async () => {
    expect((await run(outsider)).status).toBe(403);
  });

  it("new: reads only the four columns it uses, oldest post first", async () => {
    vi.spyOn(NotificationService, "notifyAdminsAndManagers").mockResolvedValue(undefined as never);
    const queries = watchQueries();
    const res = await run();
    const reads = queries().filter((q) => q.includes('from "content_posts"'));
    expect(reads).toHaveLength(1);
    expect(reads[0].slice(0, reads[0].indexOf(" from "))).toBe('select "id", "title", "scheduled_at", "internal_approval_status"');
    expect(names(res.body.urgentPosts)).toEqual(upcoming.map((id) => names([{ id }])[0]).filter((n) => expectedIn.includes(n)));
  });
});

/** The SQL text of every query sent through the pool from now on. */
function watchQueries(): () => string[] {
  const spy = vi.spyOn(pool, "query");
  return () => (spy.mock.calls as unknown[][]).map(([q]) => (typeof q === "string" ? q : String((q as { text?: string }).text)));
}

describe("the content list with the new parameters", () => {
  const extra: string[] = [];
  const add = async (name: string, values: NewPost) => {
    await post(name, values);
    extra.push(ids[name]);
  };

  beforeAll(async () => {
    // Four posts that no sort key but the id tells apart.
    for (const n of [1, 2, 3, 4]) await add(`same${n}`, { scheduledAt: "2090-02-10", createdAt: at(20), status: "IDEA" });

    await add("qOwner", { status: "IN_REVIEW", currentOwnerId: me.id });
    await add("qAssignee", { status: "PUBLISHED", assigneeId: me.id });
    await add("qVideographer", { status: "IDEA", videographerId: me.id });
    await add("qEditor", { status: "SCRIPTING", editorId: me.id, needsRevision: "true" });
    await add("qIdeation", { status: "SCHEDULED", ideationAssignedTo: me.id });
    await add("qShooting", { status: "SHOOTING", videographerId: colleague.id });
    await add("qShootDate", { status: "SCRIPTING", shootDate: "2090-01-05" });
    await add("qShootNoStatus", { status: null, shootDate: "2090-01-05" });
    await add("qProduction", { status: "PRODUCTION", editorId: colleague.id });
    await add("qDesigning", { status: "DESIGNING" });
    await add("xPastShoot", { status: "ADMIN_APPROVED", shootDate: "2090-01-05" });
    await add("xCompleted", { status: "COMPLETED", shootDate: "2090-01-05" });
    await add("xEmptyShootDate", { status: "SCRIPTING", shootDate: "" });
    await add("xNoStatus", { status: null });
    await add("xRevisionOfOther", { status: "SCRIPTING", editorId: colleague.id, needsRevision: "true" });
    await add("xApprover", { status: "IN_REVIEW", approverId: me.id, publisherId: me.id });
    await add("xDeletedClient", { status: "SHOOTING", currentOwnerId: me.id, clientId: clientDeleted });
  });
  afterAll(async () => {
    await db.delete(contentPostsTable).where(inArray(contentPostsTable.id, extra));
  });

  it("new: walking the pages gives each post once, in the order of the full list, also between equal dates", async () => {
    const full = await list(`?clientId=${clientA}`);
    expect(names(full)).toEqual(expect.arrayContaining(["same1", "same2", "same3", "same4"]));
    const same = full.filter((r) => r.scheduledAt === "2090-02-10").map((r) => r.id);
    expect(same).toEqual([...same].sort());

    for (const size of [1, 3]) {
      const byOffset: Row[] = [];
      const byPage: Row[] = [];
      for (let i = 0; i * size < full.length; i++) {
        const res = await get(`?clientId=${clientA}&limit=${size}&offset=${i * size}`);
        expect(res.headers["x-total-count"]).toBe(String(full.length));
        byOffset.push(...res.body);
        byPage.push(...(await list(`?clientId=${clientA}&limit=${size}&page=${i + 1}`)));
      }
      expect(byOffset).toEqual(full);
      expect(byPage).toEqual(full);
    }
    const past = await get(`?clientId=${clientA}&limit=5&offset=5000`);
    expect([past.body, past.headers["x-total-count"]]).toEqual([[], String(full.length)]);
  });

  it("new: the total follows the filters and leaves out deleted clients", async () => {
    const total = async (query: string) => (await get(`${query}&limit=1`)).headers["x-total-count"];
    expect(await total(`?clientId=${clientB}`)).toBe("2");
    expect(await total(`?clientId=${clientDeleted}`)).toBe("0");
    expect(await total(`?clientId=${clientA}&month=2090-02&status=IDEA`)).toBe("4");
    expect(await total("?queue=mine")).toBe(String((await list("?queue=mine")).length));
    expect(await total("?")).toBe(String((await list()).length));
  });

  it("new: a page parameter that is not a whole number is refused, and a page has at most 200 posts", async () => {
    for (const query of ["?limit=abc", "?limit=-1", "?offset=1.5", "?page=x"]) expect((await get(query)).status, query).toBe(400);
    const queries = watchQueries();
    await list("?limit=9999");
    expect(queries().some((q) => q.includes(" limit "))).toBe(true);
    const params = (vi.mocked(pool.query).mock.calls as unknown[][]).flatMap((c) => (Array.isArray(c[1]) ? (c[1] as unknown[]) : []));
    expect(params).toContain(200);
    expect(params).not.toContain(9999);
  });

  it("new: fields returns only those keys and reads only those columns", async () => {
    const full = await list("?month=2090-02");
    const queries = watchQueries();
    const lean = await list("?month=2090-02&fields=scheduledAt,platform,clientName");
    const read = queries().find((q) => q.includes('from "content_posts"'))!;
    expect(read).not.toMatch(/"script"|"comments"|"title"/);
    expect(lean).toEqual(full.map(({ id, scheduledAt, platform, clientName }) => ({ id, scheduledAt, platform, clientName })));
  });

  it("new: unknown field names are ignored, and an empty list of fields changes nothing", async () => {
    const keysOf = async (fields: string) => {
      const [first] = await list(`?clientId=${clientB}&fields=${fields}`);
      return Object.keys(first).sort();
    };
    expect(await keysOf("title,nope")).toEqual(["id", "title"]);
    expect(await keysOf("nope,constructor,toString")).toEqual(["id"]);
    expect(await keysOf("%20title%20,%20status")).toEqual(["id", "status", "title"]);
    expect(await keysOf("")).toEqual([...LIST_KEYS].sort());
    expect(await keysOf(LIST_KEYS.slice(0, 5).join("&fields="))).toEqual(LIST_KEYS.slice(0, 5).sort());
  });

  it("new: queue=mine is the union of the three tabs of the employee content page, over the full list", async () => {
    const past = ["IN_REVIEW", "ADMIN_APPROVED", "SCHEDULED", "SCHEDULING", "PUBLISHED", "POSTED", "COMPLETED"];
    const mine = (p: Row) => [p.currentOwnerId, p.assigneeId, p.videographerId, p.editorId, p.ideationAssignedTo].includes(me.id);
    const shoot = (p: Row) => p.status === "SHOOTING" || (p.shootDate && !past.includes(p.status ?? ""));
    const editing = (p: Row) => ["PRODUCTION", "DESIGNING"].includes(p.status ?? "") || (p.needsRevision === "true" && p.editorId === me.id);
    const full = await list();
    const queue = await list("?queue=mine");
    expect(queue).toEqual(full.filter((p) => mine(p) || shoot(p) || editing(p)));
    const own = names(queue);
    const made = Object.keys(ids).filter((n) => extra.includes(ids[n]));
    expect(made.filter((n) => own.includes(n))).toEqual(made.filter((n) => n.startsWith("q")));
    expect(names(await list("?queue=mine", colleague))).not.toContain("qOwner");
  });

  it("new: queue works together with filters, fields and pages", async () => {
    const all = await list(`?queue=mine&clientId=${clientA}&fields=status`);
    const part = await list(`?queue=mine&clientId=${clientA}&fields=status&limit=2&offset=1`);
    expect(part).toEqual(all.slice(1, 3));
    expect(names(await list(`?queue=mine&clientId=${clientB}`))).toEqual(["later"]);
  });

  it("new: any other queue is refused", async () => {
    for (const query of ["?queue=all", "?queue=", "?queue=MINE", "?queue=mine&queue=mine"]) {
      const res = await get(query);
      expect([res.status, res.body.error.field], query).toEqual([400, "queue"]);
    }
  });
});

describe("the clients that have posts", () => {
  it("new: gives each client once, in the order of the list, and is not taken for a post id", async () => {
    const res = await get("/clients");
    expect(res.status).toBe(200);
    const seen = new Map<string, Row>();
    for (const { clientId, clientName, clientStatus, clientCategory } of await list()) {
      if (clientId && !seen.has(clientId)) seen.set(clientId, { clientId, clientName, clientStatus, clientCategory });
    }
    expect(res.body).toEqual([...seen.values()]);
    const made = [clientA, clientB, clientC, clientEmpty, clientDeleted];
    expect(res.body.map((c: Row) => c.clientId).filter((id: string) => made.includes(id))).toEqual([clientA, clientB, clientC]);
    expect(Object.keys(res.body[0])).toEqual(["clientId", "clientName", "clientStatus", "clientCategory"]);
    expect((await request(app).get("/api/content/clients").set(bearer(me.token))).body).toEqual(res.body);
  });

  it("new: clients whose first posts share a date come in the order of the list", async () => {
    const later = await client("Paging Z");
    const newer = await client("Paging Y");
    try {
      await post("tieOld", { clientId: newer, scheduledAt: "2090-05-01", createdAt: at(30) });
      await post("tieNew", { clientId: later, scheduledAt: "2090-05-01", createdAt: at(31) });
      const order = (await get("/clients")).body.map((c: Row) => c.clientId).filter((id: string) => [later, newer].includes(id));
      expect(order).toEqual([later, newer]);
    } finally {
      await db.delete(clientsTable).where(inArray(clientsTable.id, [later, newer]));
    }
  });

  it("new: reads the posts in one query and needs the content permission", async () => {
    const queries = watchQueries();
    await get("/clients");
    expect(queries().filter((q) => q.includes('"content_posts"'))).toHaveLength(1);
    expect((await get("/clients", outsider)).status).toBe(403);
  });
});
